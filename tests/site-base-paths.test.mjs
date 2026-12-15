// 界面挂在 work.fbif.com/layout/ 下（nginx 去掉 /layout 再转给 Go），老域名在根上，同一份 public/ 两处都要能用。
// 页面里的地址一律相对 Go 按请求写的 <base href>（api/site_base.go），代码拼站内地址用 BASE（public/js/site-base.js）。
// 这里守两件事：public/ 里不再写以 / 开头的站内地址；BASE 是 /layout/ 时各处拼出来的地址都带上它。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');

test('静态首页通过两种跳转方式和无脚本链接进入同一前缀下的公众号编辑器', () => {
  const html = readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  assert.match(html, /<meta\s+http-equiv=['"]refresh['"][^>]*content=['"]0;\s*url=mp\/fbif['"]/i);
  assert.match(html, /location\.replace\(['"]mp\/fbif['"]\)/);
  assert.match(html, /<noscript>\s*<a href=['"]mp\/fbif['"]/);
});

// 有意留着的：规则素材的默认数据是 Go 默认规则的镜像，按站点根写（/assets/…），放进页面时经 siteURL 换成带 BASE 的。
// rule-defaults.gen.js 由 Go 生成（go run ./api -emit-rule-defaults），系列素材的默认数据在这里。
const ALLOWED = {
  'public/js/asset-library-defaults.js': ['assets'],
  'public/js/rule-defaults.gen.js': ['assets'],
};

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(?:html|js|mjs|css)$/.test(entry.name) ? [full] : [];
  });
}

function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('public/ 不写以 / 开头的站内地址（根上和 /layout/ 下都要能用）', () => {
  // 站内地址的第一段：public 下的文件和目录，加上 Go 的路由。
  const roots = [...new Set([
    ...readdirSync(publicDir),
    'api', 'auth', 'mp', 'ft', 'app', 'oauth', '.well-known', 'preview', 'mcp', 'internal',
  ])];
  const pattern = new RegExp(String.raw`(?:['"\x60]|url\(\s*['"]?)\/(${roots.map(escapeRe).join('|')})(?=[\/?#'"\x60)\s]|$)`, 'g');
  const found = [];
  for (const file of walk(publicDir)) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    const allowed = ALLOWED[rel] || [];
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      for (const match of line.matchAll(pattern)) {
        if (!allowed.includes(match[1])) found.push(`${rel}:${index + 1}: ${line.trim().slice(0, 140)}`);
      }
    });
  }
  assert.deepEqual(found, [], '改成相对地址（HTML 标签、import(\'./js/…\')、CSS url(相对 CSS 文件)）或 BASE + \'…\'');
});

test('没有 <base> 时按在根上算（不经 Go 的静态页、Node 里的排版服务）', () => {
  const run = (setup) => execFileSync(process.execPath, ['--input-type=module', '-e', `${setup}
    const m = await import(${JSON.stringify(path.join(publicDir, 'js/site-base.js'))});
    process.stdout.write(JSON.stringify([m.BASE, m.siteURL('/assets/a.png'), m.sitePath('/api/doc-cache/x')]));`], { encoding: 'utf8' }).trim();
  assert.equal(run(''), JSON.stringify(['/', '/assets/a.png', '/api/doc-cache/x']));
  for (const bad of ['https://evil.example/', 'layout/', '/layout', '']) {
    const setup = `globalThis.document = { querySelector: () => ({ getAttribute: () => ${JSON.stringify(bad)} }) };`;
    assert.equal(JSON.parse(run(setup))[0], '/', `<base href="${bad}"> 不认，按根算`);
  }
});

// 下面模拟 Go 给 /layout/ 发的页面：<base href="/layout/">，页面在 https://work.test/layout/mp/fbif。
globalThis.document = { querySelector: (selector) => (selector === 'base[href]' ? { getAttribute: () => '/layout/' } : null) };
globalThis.location = { origin: 'https://work.test', pathname: '/layout/mp/fbif', search: '?v=1&x=2', hash: '#h' };
const { BASE, siteURL, sitePath } = await import('../public/js/site-base.js');
const { parsePath, buildPath } = await import('../public/js/rule-packs/url.js');
const { loginURL, feishuGrantURL } = await import('../public/js/auth-session.js');

test('挂在 /layout/ 下：BASE、站内地址换算', () => {
  assert.equal(BASE, '/layout/');
  assert.equal(siteURL('/assets/fbif/a.png'), '/layout/assets/fbif/a.png');
  assert.equal(siteURL(siteURL('/api/doc-cache/x/a.png')), '/layout/api/doc-cache/x/a.png', '换几次都一样');
  for (const keep of ['https://cdn.example/a.png', '//cdn.example/a.png', 'data:image/png;base64,x', 'blob:x', '', 'fbif-avatar.webp']) {
    assert.equal(siteURL(keep), keep);
  }
  assert.equal(sitePath('/layout/api/image-proxy?url=x'), '/api/image-proxy?url=x');
  assert.equal(sitePath('https://work.test/layout/assets/a.png'), '/assets/a.png');
  for (const other of ['/assets/a.png', 'https://work.test/assets/a.png', 'https://evil.example/layout/assets/a.png', '//work.test/layout/assets/a.png', 'assets/a.png', 'data:image/png;base64,x', 'blob:x', '']) {
    assert.equal(sitePath(other), '', `${other} 不算本站 /layout/ 下的地址`);
  }
});

test('挂在 /layout/ 下：编辑器路由和登录地址带上 /layout/', () => {
  assert.deepEqual(parsePath('/layout/mp/fbif'), { channel: 'mp', packId: 'fbif' });
  assert.deepEqual(parsePath('/layout/ft'), { channel: 'ft', packId: null });
  assert.equal(parsePath('/mp/fbif'), null, '不在 BASE 下的不认');
  assert.equal(buildPath('ft', 'ft-default'), '/layout/ft/ft-default');

  const windowRef = { location: globalThis.location, navigator: { userAgent: 'Chrome' } };
  assert.equal(loginURL(windowRef), '/layout/auth/login?next=' + encodeURIComponent('/layout/mp/fbif?x=2#h'));
  assert.equal(loginURL({ ...windowRef, navigator: { userAgent: 'Lark' } }).split('?')[0], '/layout/auth/feishu/fbif/login');
  assert.equal(feishuGrantURL(windowRef).split('?')[0], '/layout/auth/feishu-grant');
});
