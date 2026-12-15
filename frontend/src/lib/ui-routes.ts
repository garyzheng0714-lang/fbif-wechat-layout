// 新界面构建哪几页、本机开发服务器怎么分地址；vite.config.ts 用，tests/dev-routes.test.ts 拿它和 Go 对
// （Go 发哪些整页见 api/site_base.go htmlPages，编辑器和后台的地址见 api/static_files.go registerChannelRoutes）。

/** 每页一个 <名>.html，构建进 public/，打包的界面代码放 public/ui-assets/。 */
export const UI_PAGES = ['app', 'distribute'] as const
export const UI_ASSETS_DIR = 'ui-assets'

/** 本机开发：编辑器、后台的地址都发 app.html。 */
export const isAppRoute = (path: string) => path === '/' || /^\/(mp|ft|admin)(\/|$)/.test(path) || path === '/app' || path === '/site.html'

/** 本机开发时交给本机 Go 的地址（它照旧发排版内核、素材和接口）。 */
export const GO_PATHS = ['/api', '/js', '/css', '/assets', '/fonts', '/footer.html', '/version.json', '/fbif-avatar.webp', '/fbif-logo.png', '/foodtalks-logo.svg', '/wechat-logo.svg', '/oauth', '/mcp', '/auth', '/.well-known', '/preview', '/internal']
