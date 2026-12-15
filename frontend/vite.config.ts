// 新界面的构建：页面和打包好的界面代码写进 ../public（app.html、distribute.html、ui-assets/），Go 照旧从 public 发。
// base 用 './'：Go 发整页时会写 <base href>（根上 '/'，经 work.fbif.com/layout/ 是 '/layout/'），界面代码按它解析。
// 排版内核（public/js/*.js）不打包：界面运行时按同一个版本号从 js/ 原样加载（src/lib/kernel.ts），
// 和排版接口（render-service）读的是同一份文件。
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { kernelGraphPlugin } from './scripts/kernel-graph.mjs';
import { ADMIN_KERNEL, AUTH_KERNEL, EDITOR_KERNEL } from './src/lib/kernel-roots';
import { GO_PATHS, UI_ASSETS_DIR, UI_PAGES, isAppRoute } from './src/lib/ui-routes';

const here = import.meta.dirname;
// 开机要取的内核模块图，构建时算好交给页面（src/lib/kernel.ts preloadKernel）。
const kernelGraph = kernelGraphPlugin({ jsDir: resolve(here, '../public/js'), versionFile: resolve(here, '../public/version.json'), editor: EDITOR_KERNEL, admin: ADMIN_KERNEL, auth: AUTH_KERNEL });
const outDir = resolve(here, '../public');
const goServer = process.env.LAYOUT_API || 'http://127.0.0.1:19191';

// 本机开发：页面不经 Go，补一个 <base href="/">，内核里的相对地址（css/…、js/…）才对得上。
function devBaseHref(): Plugin {
  return {
    name: 'dev-base-href',
    apply: 'serve',
    transformIndexHtml: (html) => html.replace(/<head>/i, '<head><base href="/">'),
  };
}

// 本机开发：编辑器、后台的地址都发 app.html（生产由 Go 的路由发，哪些地址见 src/lib/ui-routes.ts）。
function devSpaRoutes(): Plugin {
  return {
    name: 'dev-spa-routes',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (isAppRoute((req.url || '').split('?')[0])) req.url = '/app.html';
        next();
      });
    },
  };
}

// 构建前清掉上一次构建写进 public/ 的界面产物（各页 html 和 ui-assets/）；
// public/ 里别的都是排版内核和素材，不能整个清空（emptyOutDir 关着）。
function cleanUiOutput(): Plugin {
  return {
    name: 'clean-ui-output',
    apply: 'build',
    buildStart() {
      for (const name of [UI_ASSETS_DIR, ...UI_PAGES.map((page) => `${page}.html`)]) rmSync(resolve(outDir, name), { recursive: true, force: true });
    },
  };
}

// 本机开发时把 GO_PATHS 交给本机 Go，并带上开发账号（生产里由入口写这个头）。
const devUser = process.env.LAYOUT_DEV_USER;

export default defineConfig({
  base: './',
  plugins: [react(), kernelGraph, devBaseHref(), devSpaRoutes(), cleanUiOutput()],
  resolve: {
    alias: {
      'lark-design': resolve(here, 'src/lark-design/index.ts'),
    },
  },
  publicDir: false,
  server: {
    port: Number(process.env.UI_PORT || 5288),
    strictPort: true,
    proxy: Object.fromEntries(
      GO_PATHS.map((p) => [
        p,
        {
          target: goServer,
          changeOrigin: false,
          headers: devUser ? { 'X-FBIF-User': devUser } : undefined,
        },
      ]),
    ),
  },
  build: {
    outDir,
    emptyOutDir: false,
    assetsDir: UI_ASSETS_DIR,
    target: 'es2022',
    rollupOptions: {
      input: Object.fromEntries(UI_PAGES.map((page) => [page, resolve(here, `${page}.html`)])),
    },
  },
});
