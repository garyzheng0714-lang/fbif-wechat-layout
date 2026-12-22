// 排版内核（public/js）开机要取的整张模块图：构建时从入口模块顺着 import 一路找下去，页面一打开就按这张单子一次全取（src/lib/kernel.ts preloadKernel）。
// 不预取的话，浏览器要拿到一个模块才知道下一个要取什么，内核里 engine.js 和模板开头又是一个接一个 await import，
// 线上每取一个都要过一遍登录入口，排成二十来趟，左栏转好几秒圈（2026-12-10 上线当天用户撞上）。
//
// 地址分两种，要和浏览器真正去取的一字不差，预取才算数：
// - 入口和 `import('./x.js' + assetQuery)` 取的带构建号（?v=…），versioned: true；
// - 静态 import 取的不带构建号（相对地址把问号后面丢了），versioned: false。
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import { init, parse } from 'es-module-lexer';

const VERSIONED_DYNAMIC = /^\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\+\s*assetQuery\s*$/;

/**
 * @param {string} jsDir public/js 的绝对路径
 * @param {string[]} roots 入口模块（相对 jsDir），按带构建号取
 * @returns {Promise<{ path: string, versioned: boolean }[]>} 按路径排好，同一个文件两种取法都会用到就列两条
 */
export async function kernelGraph(jsDir, roots) {
  await init;
  const seen = new Map();
  const queue = roots.map((path) => ({ path: normalize(path), versioned: true }));
  while (queue.length) {
    const item = queue.shift();
    const key = `${item.path}|${item.versioned}`;
    if (seen.has(key)) continue;
    const file = join(jsDir, item.path);
    if (!existsSync(file)) throw new Error(`内核模块不存在：js/${item.path}`);
    seen.set(key, item);
    const source = readFileSync(file, 'utf8');
    const [imports] = parse(source, item.path);
    for (const im of imports) {
      let spec = im.n;
      let versioned = false;
      if (im.d > -1) {
        // 动态 import：只认 `'./x.js' + assetQuery` 这种开机就取的写法；别的是用到才取，不预取。
        // 实际浏览器里的 assetQuery 继承自当前模块的 URL 查询串，因此沿用 item.versioned。
        const match = VERSIONED_DYNAMIC.exec(source.slice(im.s, im.e));
        if (!match) continue;
        spec = match[2];
        versioned = item.versioned;
      }
      if (!spec || !spec.startsWith('.')) continue;
      const path = relative(jsDir, join(jsDir, dirname(item.path), spec));
      queue.push({ path, versioned });
    }
  }
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path) || Number(a.versioned) - Number(b.versioned));
}

/** 检查同一路径是否同时以带版本号和不带版本号两种身份出现（会导致浏览器重复下载和双份模块实例）。 */
export function findDuplicateKernelModules(graph) {
  const modes = new Map();
  for (const item of graph) {
    let set = modes.get(item.path);
    if (!set) {
      set = new Set();
      modes.set(item.path, set);
    }
    set.add(item.versioned);
  }
  return [...modes.entries()]
    .filter(([, set]) => set.size > 1)
    .map(([path]) => path)
    .sort();
}

const VIRTUAL_ID = 'virtual:kernel-graph';

/** 部署写的 version.json 里的构建号；本机和测试是 dev，不算。 */
export function deployedBuild(versionFile) {
  try {
    const build = String(JSON.parse(readFileSync(versionFile, 'utf8')).build || '');
    return build && build !== 'dev' ? build : '';
  } catch {
    return '';
  }
}

/**
 * 给页面一个 `virtual:kernel-graph` 模块：编辑页连各账号模板（templates/*.js，构建时现找）一起，后台另一组；两组都带登录模块。
 * 部署打包时 version.json 已经写好（.github/workflows/deploy.yml），就把构建号写进页面 <meta name="fbif-build">，
 * 页面开机直接按它取内核，不用先去问一次 version.json。
 * @param {{ jsDir: string, versionFile: string, editor: readonly string[], admin: readonly string[], auth: string }} roots
 */
export function kernelGraphPlugin({ jsDir, versionFile, editor, admin, auth }) {
  const resolved = `\0${VIRTUAL_ID}`;
  return {
    name: 'kernel-graph',
    resolveId: (id) => (id === VIRTUAL_ID ? resolved : null),
    async load(id) {
      if (id !== resolved) return null;
      const templates = readdirSync(join(jsDir, 'templates'))
        .filter((name) => name.endsWith('.js'))
        .map((name) => `templates/${name}`);
      const graph = {
        editor: await kernelGraph(jsDir, [auth, ...editor, ...templates]),
        admin: await kernelGraph(jsDir, [auth, ...admin]),
      };
      for (const [name, entries] of Object.entries(graph)) {
        const dups = findDuplicateKernelModules(entries);
        if (dups.length) {
          throw new Error(`内核模块图（${name}）存在重复模块身份（请统一改为 + assetQuery 动态加载）：${dups.join(', ')}`);
        }
      }
      return `export default ${JSON.stringify(graph)};`;
    },
    transformIndexHtml() {
      const build = deployedBuild(versionFile);
      return build ? [{ tag: 'meta', attrs: { name: 'fbif-build', content: build }, injectTo: 'head-prepend' }] : [];
    },
  };
}
