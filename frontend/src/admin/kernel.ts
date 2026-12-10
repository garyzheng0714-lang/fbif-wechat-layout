import { useEffect, useState } from 'react'
import { kernel } from '../lib/kernel'

// 规则后台用到的内核纯逻辑（规则归一、存法、素材引用、区块注册表、页脚拼装……）都在 public/js，
// 这里一次取齐、补上类型，页面只管界面。网络请求走 lib/api，不走内核里的那几个请求函数。

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Json = any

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

export interface RulePack {
  id: string
  templateId: string
  defaultPresetId?: string
  accountName: string
  avatarUrl?: string
  channel: 'mp' | 'ft'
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
  normalizeRuleConfig(raw: Json): Json
  normalizeRuleBehaviorForRule(raw: Json, identity: Json): Json
  buildRuleConfigDocument(config: Json, meta: { name: string; description: string }): Json
  validateRuleConfig(config: Json): string[]
  uniqueClientRuleID(name: string, doc: RulesDoc): string
  uniqueClientRuleName(name: string, doc: RulesDoc): string
  compatibleRulePresets(presets: RulePreset[], ruleFamily?: string): RulePreset[]
  migrationBaselinePresets(presets: RulePreset[], ruleFamily?: string): RulePreset[]
  presetForAccount(doc: RulesDoc, accountID: string): RulePreset | null
  accountBindingRevision(doc: RulesDoc, accountID: string): number
  baselinePresetForNewRule(doc: RulesDoc, selected: RulePreset | null): RulePreset | null
  serverRuleConfigDocument(configDoc: Json): Json
  preserveUneditableRuleConfig(configDoc: Json, originalConfig: Json): Json
  adminDirtyCount(state: Json): number
  defaultFooterData(): Json
  footerFromPreset(preset: RulePreset | null): Json
  defaultAssetLibraryData(): Json
  assetLibraryFromPreset(preset: RulePreset | null): Json
  bottomBlocksFromPreset(preset: RulePreset | null): Json
  articleFooterDefaultsSeedForAccount(accountID: string): Json
  articleFooterDefaultsFromPreset(preset: RulePreset | null): Json
  normalizeArticleFooterDefaultsData(raw: Json): Json
  listRulePacks(): RulePack[]
  RULE_PACKS: Record<string, RulePack>
  getBlockType(type: string): BlockTypeDef | null
  blockTypesForChannel(channel: 'mp' | 'ft'): BlockTypeDef[]
  defaultFieldsForType(type: string): Json
  resolveAssetThumb(value: string, assetLibrary: Json, scope?: string): string
  normalizeMoreArticleDefaultCard(raw: Json): Json
  moveMoreArticleDefaultCard(cards: Json[], index: number, delta: number): Json[]
  isValidMoreArticleUrl(value: string): boolean
  fetchMoreArticleMetaCached(url: string): Promise<{ title?: string; cover_url?: string; imgurl?: string; image_urls?: string[] }>
  uploadAssetFile(file: File): Promise<string>
  uploadAssetIntoLibrary(input: { file: File; scope: string; uploadFn: (file: File) => Promise<string> }): Promise<Json>
  buildAssetReferenceIndex(presets: RulePreset[], assets: Json[]): Record<string, AssetRef[]>
  isSafeFooterURL(value: string): boolean
  validateFooterHTMLLines(lines: string[]): string
  FOOTER_SEGMENTS_DEFAULT: Record<string, { html_lines: string[] }>
  FOOTER_SEGMENT_ORDER_DEFAULT: string[]
  FOOTER_PRESETS_DEFAULT: Json[]
  buildFooterHtml(enabledSegments: Json, library: Json, assetLibrary: Json, scope?: string): string
  siteURL(ref: string): string
}

const MODULES = [
  'rule-document.js',
  'rule-presets.js',
  'admin-rule-state.js',
  'admin-rule-payload.js',
  'admin-dirty-state.js',
  'admin-footer-data.js',
  'admin-asset-data.js',
  'admin-block-data.js',
  'admin-article-footer-defaults.js',
  'rule-packs/registry.js',
  'blocks/block-registry.gen.js',
  'blocks/asset-picker.js',
  'blocks/asset-upload.js',
  'more-articles-config.js',
  'more-articles-meta.js',
  'uploader.js',
  'asset-library-rule-editor.js',
  'footer-html-policy.js',
  'footer-segments-defaults.js',
  'rule-behavior-foodtalks.js',
  'site-base.js',
]

let loading: Promise<AdminKernel> | null = null

export function loadAdminKernel(): Promise<AdminKernel> {
  loading ??= Promise.all(MODULES.map(path => kernel<Record<string, unknown>>(path))).then(
    mods => Object.assign({}, ...mods) as AdminKernel,
    error => {
      loading = null
      throw error
    },
  )
  return loading
}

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
