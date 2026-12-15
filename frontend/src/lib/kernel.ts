// 排版内核（public/js 下的解析、渲染、复制、规则）不进打包：网页运行时按 <base href> 去取，带构建号防缓存。
// 引擎再按同一个构建号取它依赖的模块，所以同一个模块在页面里只有一份，新界面和引擎看到的是同一个对象。
// 各页怎么取内核、用到哪些导出见 kernel-bridge.ts。
import kernelGraph from 'virtual:kernel-graph'
import { editorStyles } from './kernel-roots'
import type { Route } from './route'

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

// 页面挂在哪段路径下：和内核 site-base.js readBase 同一个认法。取内核得先知道它，所以这边自己读一份（tests/kernel-preload.test.ts 对着考）。
export function readBase(doc: Pick<Document, 'querySelector'>): string {
  const href = doc.querySelector('base[href]')?.getAttribute('href') || ''
  return href.startsWith('/') && href.endsWith('/') ? href : '/'
}

export const BASE = readBase(document)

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

// 部署打包时写进页面的构建号（scripts/kernel-graph.mjs 照 version.json 写）：有就直接用，开机不用先去问一次 version.json。
const deployedBuild = document.querySelector<HTMLMetaElement>('meta[name="fbif-build"]')?.content

export function buildInfo(): Promise<BuildInfo> {
  buildPromise ??= (deployedBuild ? Promise.resolve<VersionInfo>({ build: deployedBuild, commit: deployedBuild }) : loadVersionInfo()).then(info => {
    const rawBuildId = String(info.build || info.commit || Date.now())
    const isDev = rawBuildId === 'dev'
    return { info, rawBuildId, isDev, buildId: isDev ? `dev-${Date.now()}` : rawBuildId }
  })
  return buildPromise
}

/** 内核文件的地址（path 相对 public）：带构建号的取法都从这里拼，预取的和真正取的才一字不差。 */
const kernelURL = (path: string, buildId: string | null) =>
  new URL(buildId == null ? path : `${path}?v=${encodeURIComponent(buildId)}`, document.baseURI).href

/** 取一个内核模块：path 相对 public/js，例如 engine.js、rule-packs/registry.js。 */
export async function kernel<T>(path: string): Promise<T> {
  const { buildId } = await buildInfo()
  return (await import(/* @vite-ignore */ kernelURL(`js/${path}`, buildId))) as T
}

/**
 * 页面一打开就把这一页开机要用的内核模块一次全取上（构建时算好的整张图，见 scripts/kernel-graph.mjs），编辑页连预览的样式表一起。
 * 只取不跑：后面 kernel()、kernelStyle() 和模块之间的 import 用到同一个地址时直接拿现成的，不再一层层排队等。
 */
export async function preloadKernel(route: Route): Promise<void> {
  const { buildId } = await buildInfo()
  const preload = (rel: string, href: string, as?: string) => {
    if (document.head.querySelector(`link[rel="${rel}"][href="${CSS.escape(href)}"]`)) return
    const link = document.createElement('link')
    link.rel = rel
    link.href = href
    if (as) link.setAttribute('as', as)
    document.head.append(link)
  }
  for (const { path, versioned } of kernelGraph[route.page]) preload('modulepreload', kernelURL(`js/${path}`, versioned ? buildId : null))
  if (route.page === 'editor') for (const path of editorStyles(route.channel)) preload('preload', kernelURL(path, buildId), 'style')
}

/** 挂上内核的样式表（path 相对 public，例如 css/wx-theme.css），同一张只挂一次；等它加载完再画预览。 */
export async function kernelStyle(path: string): Promise<void> {
  const { buildId } = await buildInfo()
  const href = kernelURL(path, buildId)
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
