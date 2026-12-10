// 排版内核（public/js 下的解析、渲染、复制、规则）不进打包：网页运行时按 <base href> 去取，带构建号防缓存。
// 引擎再按同一个构建号取它依赖的模块，所以同一个模块在页面里只有一份，新界面和引擎看到的是同一个对象。
// 内核的类型在 kernel-types.ts，照着 public/js 里的导出手写。

export interface VersionInfo {
  build?: string
  commit?: string
  [key: string]: unknown
}

export interface BuildInfo {
  info: VersionInfo
  /** 部署写进 version.json 的构建号；本机没写是 dev。 */
  rawBuildId: string
  /** 拼进内核地址的构建号；本机每次打开都换一个，改了内核刷新就生效。 */
  buildId: string
  isDev: boolean
}

export const BASE = (() => {
  const href = document.querySelector('base[href]')?.getAttribute('href') || ''
  return href.startsWith('/') && href.endsWith('/') ? href : '/'
})()

/** 站内地址：path 不以 / 开头（api/auth/me），根上是 /api/auth/me，挂在 /layout/ 下是 /layout/api/auth/me。 */
export function sitePath(path: string): string {
  return BASE + path.replace(/^\/+/, '')
}

export async function loadVersionInfo(): Promise<VersionInfo> {
  try {
    const response = await fetch(sitePath(`version.json?ts=${Date.now()}`), { cache: 'no-store' })
    if (response.ok) return (await response.json()) as VersionInfo
  } catch {
    // 拿不到版本号也能用，下面按运行时现编一个
  }
  return { build: `runtime-${Date.now()}` }
}

let buildPromise: Promise<BuildInfo> | null = null

export function buildInfo(): Promise<BuildInfo> {
  buildPromise ??= loadVersionInfo().then(info => {
    const rawBuildId = String(info.build || info.commit || Date.now())
    const isDev = rawBuildId === 'dev'
    return { info, rawBuildId, isDev, buildId: isDev ? `dev-${Date.now()}` : rawBuildId }
  })
  return buildPromise
}

/** 取一个内核模块：path 相对 public/js，例如 engine.js、rule-packs/registry.js。 */
export async function kernel<T>(path: string): Promise<T> {
  const { buildId } = await buildInfo()
  const url = new URL(`js/${path}?v=${encodeURIComponent(buildId)}`, document.baseURI).href
  return (await import(/* @vite-ignore */ url)) as T
}

/** 挂上内核的样式表（path 相对 public，例如 css/wx-theme.css），同一张只挂一次；等它加载完再画预览。 */
export async function kernelStyle(path: string): Promise<void> {
  const { buildId } = await buildInfo()
  const href = new URL(`${path}?v=${encodeURIComponent(buildId)}`, document.baseURI).href
  if (document.querySelector(`link[data-kernel-style="${path}"]`)) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  link.dataset.kernelStyle = path
  const loaded = new Promise<void>(resolve => {
    // 样式表取不到也不挡编辑器打开：预览少了样式，复制照旧按内核自己取的那份内联。
    link.onload = link.onerror = () => resolve()
  })
  document.head.append(link)
  return loaded
}
