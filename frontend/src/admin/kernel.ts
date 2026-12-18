import { useEffect, useState } from 'react'
import { flatExports, kernelLoader, type Json, type RulePack } from '../lib/kernel-bridge'
import { ADMIN_KERNEL } from '../lib/kernel-roots'

// 规则后台用到的内核（规则归一、素材引用、区块注册表、页脚拼装、取更多文章信息、传图……）都在 public/js，
// 这里一次取齐、补上类型，页面只管界面。后台自己的接口走 lib/api；内核里取更多文章信息、传图也走登录的 authFetch。

export type { Json, RulePack }

export interface RuleField {
  key: string
  label: string
  type: 'number' | 'color' | 'boolean' | 'text'
  min?: number
  max?: number
  step?: number
  default: string | boolean
}

export interface RuleGroup {
  id: string
  label: string
  fields: RuleField[]
}

export interface RulePreset {
  id: string
  name: string
  description?: string
  version?: number
  channel?: string
  rule_family?: string
  baseline_id?: string
  migration_required?: boolean
  migration_note?: string
  config?: Json
  behavior?: Json
  updated_at?: string
}

export interface RulesDoc {
  active_id?: string
  presets: RulePreset[]
  accounts: { id: string; name?: string; active_id?: string; active_revision?: number }[]
  updated_at?: string
}

export interface BlockFieldDef {
  key: string
  label: string
  type: 'longText' | 'rich_text' | 'html_lines' | 'number' | 'color' | 'switch' | 'select' | 'image' | 'text'
  default: Json
  tooltip?: string
  min?: number
  max?: number
  options?: { value: string; label: string }[]
}

export interface BlockTypeDef {
  type: string
  kind: 'text' | 'image' | 'recommendations' | 'spacer'
  label: string
  channels: string[]
  fields: BlockFieldDef[]
}

export interface AssetRef {
  presetId: string
  presetName: string
  path: string
}

export interface AdminKernel {
  RULE_SCHEMA: RuleGroup[]
  previewRepostWords(text: string, behavior: Json): string[]
  normalizeRuleConfig(raw: Json): Json
  normalizeRuleBehaviorForRule(raw: Json, identity: Json): Json
  buildRuleConfigDocument(config: Json, meta: { name: string; description: string }): Json
  validateRuleConfig(config: Json): string[]
  listRulePacks(): RulePack[]
  RULE_PACKS: Record<string, RulePack>
  getBlockType(type: string): BlockTypeDef | null
  blockTypesForChannel(channel: 'mp' | 'ft'): BlockTypeDef[]
  defaultFieldsForType(type: string): Json
  resolveAssetThumb(value: string, assetLibrary: Json, scope?: string): string
  assetAllowedInScope(asset: Json, scope: string): boolean
  normalizeAssets(assetLibrary: Json): Json[]
  /** 区块叫什么，和编辑页底部区域同一个叫法（blocks/footer-panel.js）。 */
  blockDisplayLabel(block: Json, type: BlockTypeDef | null, assetLibrary: Json, scope: string, blockID?: string): string
  segmentLabel(key: string): string
  normalizeMoreArticleDefaultCard(raw: Json): Json
  moveMoreArticleDefaultCard(cards: Json[], index: number, delta: number): Json[]
  isValidMoreArticleUrl(value: string): boolean
  fetchMoreArticleMetaCached(url: string): Promise<{ title?: string; cover_url?: string; imgurl?: string; image_urls?: string[] }>
  uploadAssetFile(file: File): Promise<string>
  uploadAssetIntoLibrary(input: { file: File; scope: string; uploadFn: (file: File) => Promise<string> }): Promise<Json>
  buildAssetReferenceIndex(presets: RulePreset[], assets: Json[]): Record<string, AssetRef[]>
  isSafeFooterURL(value: string): boolean
  validateFooterHTMLLines(lines: string[]): string
  SITE_BOTTOM_BLOCKS_DEFAULT: Json
  ASSET_LIBRARY_DEFAULT: Json
  /** FoodTalks 页脚里的图按这一组素材取（footer-segments-defaults.js）。 */
  SITE_FOOTER_ASSET_SCOPE: string
  pickActivePreset(mod: Json, presetId?: string): Json
  normalizeSourceName(name: string): string
  presetDefaultShowTip(preset: Json, isRepost?: boolean): boolean
  findMissingBottomBlockAssets(
    bottomBlocks: Json,
    override: Json,
    assetLibrary: Json,
    scope: string,
    opts?: { presetId?: string; sourceName?: string; isRepost?: boolean },
  ): { presetId?: string; blockId: string; assetId: string }[]
  renderBottomBlocksHtml(module: Json, override: Json, renderers: Json, ctx?: Json): string
  renderSiteTipPreviewHtml(config: Json, opts?: { isRepost?: boolean; sourceName?: string; title?: string }): string
  siteBlockRenderers(assetLibrary: Json, scope?: string, opts?: Json): Json
  siteURL(ref: string): string
}

export const loadAdminKernel = kernelLoader(ADMIN_KERNEL, mods => flatExports(mods) as unknown as AdminKernel)

/** 内核取到前是 null；取不到给出错原因。 */
export function useAdminKernel(): { k: AdminKernel | null; error: string } {
  const [state, setState] = useState<{ k: AdminKernel | null; error: string }>({ k: null, error: '' })
  useEffect(() => {
    let live = true
    loadAdminKernel().then(
      k => live && setState({ k, error: '' }),
      (error: Error) => live && setState({ k: null, error: error.message || '排版内核没加载上' }),
    )
    return () => {
      live = false
    }
  }, [])
  return state
}
