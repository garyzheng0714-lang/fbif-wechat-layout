import { clone, isObj } from '../lib/json'
import type { AdminKernel, Json, RulePreset } from './kernel'

// 规则后台的纯数据：规则编号和名字去重、账号用哪条、按规则族筛、存之前怎么拼、几处没存。
// 服务端回的 rule_family 是绑定兼容性的真值。规则归一、默认页脚和素材这些内核数据经 k 取（admin/kernel.ts）。

type DefaultsKernel = Pick<AdminKernel, 'FOOTER_SEGMENTS_DEFAULT' | 'FOOTER_SEGMENT_ORDER_DEFAULT' | 'FOOTER_PRESETS_DEFAULT' | 'ASSET_LIBRARY_DEFAULT'>

// ---- 规则编号、名字 ----

function clientRuleID(name: string): string {
  const id = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return id && id !== 'default' ? id : 'rule-' + Date.now()
}

function ruleListFromDoc(doc: Json): Json[] {
  if (doc && Array.isArray(doc.presets)) return doc.presets
  if (doc && Array.isArray(doc.rules)) return doc.rules
  if (doc && doc.rules && typeof doc.rules === 'object') return Object.values(doc.rules)
  return []
}

export function uniqueClientRuleID(name: string, doc: Json): string {
  const base = clientRuleID(name)
  const used = new Set(ruleListFromDoc(doc).map(rule => rule && rule.id).filter(Boolean))
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(base + '-' + suffix)) suffix++
  return base + '-' + suffix
}

// ID 会自动去重，显示名却曾原样沿用：复制「FBIF默认规则」后下拉里并排两条一模一样
// 的名字，只能靠「· 正在使用」后缀猜哪条是哪条。名称按同样的语义去重。
export function uniqueClientRuleName(name: string, doc: Json): string {
  const raw = String(name || '').trim() || '新规则'
  const used = new Set(ruleListFromDoc(doc).map(rule => String((rule && rule.name) || '').trim()).filter(Boolean))
  if (!used.has(raw)) return raw
  // 复制一份「X 副本」时先还原出「X」再递增，否则会叠成「X 副本 副本」。
  const base = raw.replace(/\s*副本(?:\s+\d+)?$/, '').trim() || raw
  const copy = base + ' 副本'
  if (!used.has(copy)) return copy
  let suffix = 2
  while (used.has(copy + ' ' + suffix)) suffix++
  return copy + ' ' + suffix
}

// ---- 账号用哪条、按规则族筛 ----

export function migrationBaselinePresets(presets: RulePreset[], ruleFamily?: string): RulePreset[] {
  const target = String(ruleFamily || '').trim()
  return (Array.isArray(presets) ? presets : []).filter(
    preset =>
      preset &&
      !preset.migration_required &&
      preset.id &&
      preset.id === preset.baseline_id &&
      (!target || String(preset.rule_family || '') === target),
  )
}

export function compatibleRulePresets(presets: RulePreset[], ruleFamily?: string): RulePreset[] {
  const target = String(ruleFamily || '').trim()
  return (Array.isArray(presets) ? presets : []).filter(
    preset => preset && (preset.migration_required || !target || String(preset.rule_family || '') === target),
  )
}

function accountBinding(doc: Json, accountID: string): Json {
  return (doc && Array.isArray(doc.accounts) ? doc.accounts : []).find((account: Json) => account && account.id === accountID)
}

export function presetForAccount(doc: Json, accountID: string): RulePreset | null {
  const binding = accountBinding(doc, accountID)
  const activeID = binding && (binding.active_id || binding.activeID)
  if (!activeID) return null
  return (doc && Array.isArray(doc.presets) ? doc.presets : []).find((preset: Json) => preset && preset.id === activeID) || null
}

export function accountBindingRevision(doc: Json, accountID: string): number {
  const revision = Number(accountBinding(doc, accountID)?.active_revision)
  return Number.isInteger(revision) && revision >= 0 ? revision : 0
}

export function baselinePresetForNewRule(doc: Json, selected: RulePreset | null): RulePreset | null {
  const baselineID = selected && selected.baseline_id
  if (!baselineID) return null
  return (doc && Array.isArray(doc.presets) ? doc.presets : []).find((preset: Json) => preset && preset.id === baselineID) || null
}

// ---- 存之前怎么拼 ----

/** 名称、说明只属于规则本身的输入框，不进发给服务端的配置。 */
export function serverRuleConfigDocument(configDoc: Json): Json {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { name, description, ...serverConfig } = configDoc || {}
  return serverConfig
}

// 可视化表单只覆盖公共字段；账号专属顶层字段/结构化模块必须原样往返。
export function preserveUneditableRuleConfig(configDoc: Json, originalConfig: Json): Json {
  const out = clone(configDoc || {})
  const original = originalConfig && typeof originalConfig === 'object' ? originalConfig : {}
  for (const [key, value] of Object.entries(original)) {
    if (key === 'modules') continue
    if (!(key in out)) out[key] = clone(value)
  }
  const originalModules = original.modules && typeof original.modules === 'object' ? original.modules : {}
  out.modules = out.modules && typeof out.modules === 'object' ? out.modules : {}
  for (const [key, value] of Object.entries(originalModules)) {
    if (!(key in out.modules)) out.modules[key] = clone(value)
  }
  return out
}

// ---- 规则里的模块：页脚、素材库、底部区块、作者默认方案 ----

const moduleOf = (preset: RulePreset | null | undefined, key: string): Json => preset?.config?.modules?.[key]

export function defaultFooterData(k: DefaultsKernel): Json {
  return {
    enabled: false,
    active_preset_id: 'fbif-original',
    segment_order: [...k.FOOTER_SEGMENT_ORDER_DEFAULT],
    segments: Object.fromEntries(Object.entries(k.FOOTER_SEGMENTS_DEFAULT).map(([key, v]) => [key, { html_lines: [...v.html_lines] }])),
    presets: k.FOOTER_PRESETS_DEFAULT.map(p => ({ ...p, segments: { ...p.segments } })),
  }
}

export function footerFromPreset(k: DefaultsKernel, preset: RulePreset | null): Json {
  const raw = moduleOf(preset, 'fbif_footer')
  return raw ? clone(raw) : defaultFooterData(k)
}

export function defaultAssetLibraryData(k: DefaultsKernel): Json {
  return clone(k.ASSET_LIBRARY_DEFAULT)
}

export function assetLibraryFromPreset(k: DefaultsKernel, preset: RulePreset | null): Json {
  const raw = moduleOf(preset, 'asset_library')
  return raw && typeof raw === 'object' ? clone(raw) : defaultAssetLibraryData(k)
}

/** 规则里没有底部区块模块时给空模块，编辑器不用判空。 */
export const EMPTY_BOTTOM_BLOCKS = { schema_version: 2, enabled: false, presets: [] }

export function bottomBlocksFromPreset(preset: RulePreset | null): Json {
  const raw = moduleOf(preset, 'bottom_blocks')
  return raw && typeof raw === 'object' ? clone(raw) : clone(EMPTY_BOTTOM_BLOCKS)
}

export function defaultArticleFooterDefaultsData(): Json {
  return {
    schema_version: 1,
    enabled: true,
    author_aliases: { mote: ['mote', '莫特'] },
    profiles: [
      {
        id: 'mote_author',
        name: 'Mote 作者默认',
        match: { author_alias_group: 'mote' },
        block_visibility: { byline: false, more_articles: true },
        artifact_visibility: { mote_ref_author_card: false },
        subheading_size: '16',
      },
    ],
  }
}

function disabledArticleFooterDefaultsData(): Json {
  return { schema_version: 1, enabled: false, author_aliases: {}, profiles: [] }
}

/** 新建规则时的作者默认方案：只有 FBIF 默认启用 Mote 方案，别的账号不继承。 */
export function articleFooterDefaultsSeedForAccount(accountID: string): Json {
  const id = String(accountID || '')
    .trim()
    .toLowerCase()
  return id === 'fbif' ? defaultArticleFooterDefaultsData() : disabledArticleFooterDefaultsData()
}

export function articleFooterDefaultsFromPreset(preset: RulePreset | null): Json {
  const raw = moduleOf(preset, 'article_footer_defaults')
  return isObj(raw) ? clone(raw) : disabledArticleFooterDefaultsData()
}

export function normalizeArticleFooterDefaultsData(raw: Json): Json {
  const input = isObj(raw) ? raw : {}
  const base = input.enabled === false ? disabledArticleFooterDefaultsData() : defaultArticleFooterDefaultsData()
  const out = { ...base, ...clone(input) }
  out.schema_version = 1
  out.enabled = out.enabled !== false
  if (!isObj(out.author_aliases)) out.author_aliases = {}
  if (!Array.isArray(out.profiles)) out.profiles = []
  return out
}

// ---- 正在改的一条规则 ----

export function isSiteAccount(k: Pick<AdminKernel, 'RULE_PACKS'>, accountID: string) {
  return k.RULE_PACKS[accountID]?.templateId === 'foodtalks-site'
}

/** 后台正在改的一条规则：表单上的每样东西。 */
export interface Working {
  name: string
  description: string
  config: Json
  behavior: Json
  assets: Json
  bottomBlocks: Json
  articleFooterDefaults: Json
  footer: Json
}

/** 一条规则摊成表单上的样子；也是「没改过」的基准（dirtyCount 拿它比）。 */
export function workingFrom(k: AdminKernel, preset: RulePreset | null, accountID: string): Working {
  return {
    name: preset?.name || '未命名规则',
    description: preset?.description || '',
    config: k.normalizeRuleConfig(preset?.config ?? {}),
    behavior: k.normalizeRuleBehaviorForRule(preset?.behavior ?? {}, { ...(preset ?? {}), rule_account_id: accountID }),
    assets: assetLibraryFromPreset(k, preset),
    bottomBlocks: bottomBlocksFromPreset(preset),
    articleFooterDefaults: articleFooterDefaultsFromPreset(preset),
    footer: footerFromPreset(k, preset),
  }
}

const sameJSON = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** 几处没存：没存过的新规则算一处，表单上每样和规则原样（workingFrom）不一样各算一处；页脚只有 FoodTalks 网站账号才算。 */
export function dirtyCount(
  k: DefaultsKernel,
  working: Partial<Working>,
  base: Working,
  { isDraft, siteAccount }: { isDraft: boolean; siteAccount: boolean },
): number {
  let n = isDraft ? 1 : 0
  if ((working.name || '') !== base.name) n++
  if ((working.description || '') !== base.description) n++
  if (!sameJSON(working.config, base.config)) n++
  if (!sameJSON(working.behavior, base.behavior)) n++
  if (!sameJSON(working.assets || defaultAssetLibraryData(k), base.assets)) n++
  if (!sameJSON(working.bottomBlocks || EMPTY_BOTTOM_BLOCKS, base.bottomBlocks)) n++
  if (!sameJSON(working.articleFooterDefaults ?? base.articleFooterDefaults, base.articleFooterDefaults)) n++
  if (siteAccount && !sameJSON(working.footer || defaultFooterData(k), base.footer)) n++
  return n
}
