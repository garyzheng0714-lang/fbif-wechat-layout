import { kernel } from './kernel'

// 界面和排版内核（public/js）之间的桥：编辑页、后台按同一个办法取内核模块，页面全局只在这里登记类型。
// 各页用到的内核导出写在 editor/kernel.ts、admin/kernel.ts 的接口里，tests/kernel-bridge.test.ts 拿真模块逐个对过。

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = any

/** 账号包（内核 rule-packs/registry.js，Go 的 account_catalog.go 生成）。 */
export interface RulePack {
  id: string
  channel: 'mp' | 'ft'
  templateId: string
  accountName: string
  defaultPresetId?: string
  previewAccountName?: string
  behaviorAccountName?: string
  avatarUrl?: string
  parentAccountId?: string
  variantLabel?: string
  location?: string
}

export type KernelModule = Record<string, unknown>

/**
 * 一页的内核取法：paths 里的模块一次取齐，按名字交给 assemble（mods['rule-presets.js']），不按位置；
 * 取失败不记住这次失败，下次调用重新取。
 */
export function kernelLoader<P extends string, T>(paths: readonly P[], assemble: (mods: Record<P, KernelModule>) => T): () => Promise<T> {
  let loading: Promise<T> | null = null
  return () => {
    loading ??= Promise.all(paths.map(path => kernel<KernelModule>(path)))
      .then(list => assemble(Object.fromEntries(paths.map((path, i) => [path, list[i]])) as Record<P, KernelModule>))
      .catch(error => {
        loading = null
        throw error
      })
    return loading
  }
}

/** 各模块的导出摊成一个对象（页面里写 k.foo）；两个模块导出同一个名字由 tests/kernel-bridge.test.ts 拦住。 */
export function flatExports(mods: Record<string, KernelModule>): Record<string, unknown> {
  return Object.assign({}, ...Object.values(mods))
}

/** 内核读的页面全局（引擎、模板、规则模块读它们，名字是和 public/js 的约定，不能改），只由编辑器控制层写。 */
export interface KernelGlobals {
  _activeRulePack?: RulePack
  /** 规则原样 { config, preset, behavior }（rule-presets.js applyActiveRuleConfig 写）。 */
  _activeConfig?: Json
  _skipUpload?: boolean
  _footerVisibilityOverride?: Json
  _articleArtifactOverride?: Json
  _articleFooterProfileOverride?: string
  _articleMeta?: Json
  _activeRuleReady?: boolean
  _activeRuleReadyPromise?: Promise<unknown>
  _currentArticleUrl?: string
  __APP_BUILD_INFO?: Json
  JSZip?: unknown
}

export const kernelGlobals = window as unknown as KernelGlobals
