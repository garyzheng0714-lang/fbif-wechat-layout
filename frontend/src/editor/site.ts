import { ASSET_ID_TOKEN, assetIdOf, assetRef, type AssetOption } from '../lib/assets'
import type { Json } from '../lib/kernel-bridge'
import { isObj } from '../lib/json'
import type { EditorKernel, EngineApi, RulePack } from './kernel'

// FoodTalks 编辑器自己的那部分：文章信息（只给预览头用）、原创/转载、导入后收起、底部拖尾多方案。
// 拖尾的本篇手改严格隔离在当前文章会话（articleFooterStates，随草稿保存），换篇清空，不跨篇串稿（红线 20）。
// 规则未就绪、bottom_blocks 没到时不改本机存储；换图只对 frontend_editable === true 开放，留着 {{asset#id}}。

export const SITE_AUTHOR_MAX = 20
export const SITE_SUMMARY_MAX = 200
export const SITE_TAG_MAX = 24
export const SITE_TAGS_MAX = 12
/** 没填标签时预览里摆的样子。 */
export const SITE_DEFAULT_TAGS = ['标签1', '标签2', '标签3']
const ASSET_TOKEN = /\{\{asset(?:#|:)[a-z0-9_-]+\}\}/i
const BD_CARD_ID = /^ftss_bd_[a-z0-9_-]+$/i

export type SiteStrategy = 'original' | 'repost'

/** 链接抓不到时说人话：抓取服务给的原因本身是中文提示就照用，带技术细节的换成一句通用的。 */
export function foodTalksFetchErrorMessage(error: Json): string {
  const raw = String((error && error.message) || '')
  return /失败|重试|为空|限流/.test(raw) && !/HTTP|exec|PATH|undefined|\$/.test(raw) ? raw : '文章抓取失败，请稍后重试'
}

export interface SiteMeta {
  title: string
  author: string
  summary: string
  tags: string[]
}

export interface SiteFooterPresetOption {
  id: string
  name: string
}

export interface SiteMissingAsset {
  blockId: string
  blockLabel: string
  assetId: string
}

export interface SiteSegmentView {
  key: string
  label: string
  checked: boolean
  /** 这段带图：本篇换图（值是 {{asset#id}}）。 */
  image: { value: string; thumb: string; overridden: boolean } | null
  /** BD 名片：从素材库里的名片挑，空是按规则默认。 */
  bdCard: { value: string; thumb: string; options: AssetOption[] } | null
}

export interface SiteFooterView {
  /** 规则就绪、bottom_blocks 到了才能改（红线 20）。 */
  editable: boolean
  enabled: boolean
  /** 当前实际生效的拖尾方案 ID。 */
  presetId: string
  /** 本篇手动指定的拖尾方案 ID；'' 表示自动匹配。 */
  presetOverride: string
  /** 自动匹配命中的方案（用于下拉「自动（xxx）」）。 */
  autoPreset: SiteFooterPresetOption | null
  /** 当前账号规则中的全部拖尾方案。 */
  presets: SiteFooterPresetOption[]
  /** 提示声明固定在最前，不参加拖动。 */
  tip: SiteSegmentView | null
  segments: SiteSegmentView[]
  assets: AssetOption[]
  /** 本篇启用区块中解析不到的图片素材。 */
  missingAssets: SiteMissingAsset[]
}

export interface SiteView {
  meta: SiteMeta
  strategy: SiteStrategy
  /** 导入了什么：链接、文件还是正文，配一行字。 */
  imported: { kind: 'link' | 'file' | 'text'; text: string } | null
  /** 导入区收成一行。 */
  collapsed: boolean
  /** 当前稿件是否在预览区做过正文原地轻编辑（随草稿持久，刷新/重开后复制与切渠道仍保留改动）。 */
  bodyEdited?: boolean
  footer: SiteFooterView | null
}

interface PanelEdit {
  enabled: boolean
  segments: Record<string, number | boolean>
  order: string[]
  fields: Record<string, Json>
}

interface Panel {
  bottomBlocks: Json
  preset: Json
  presetId: string
  presets: Json[]
  enabled: boolean
  segments: Record<string, number | boolean>
  order: string[]
  override: Json
  signature: string
  defaultShowTip?: boolean
}

/** 标签整理：去空白、去空、最多 12 个。 */
export function normalizeSiteTags(tags: string[]): string[] {
  return tags
    .map(tag => String(tag ?? '').trim().slice(0, SITE_TAG_MAX))
    .filter(Boolean)
    .slice(0, SITE_TAGS_MAX)
}

/** 正文开头「作者：X」一行里的作者。 */
export function authorFromText(text: string): string {
  const compact = String(text || '').replace(/\s+/g, ' ').trim()
  return compact.match(/(?:本文作者|作者|Author)\s*[：:]\s*([^,，。；;\n]+)/i)?.[1].trim() ?? ''
}

function runsText(runs: Json[]): string {
  return (runs || []).map(run => String(run?.text || run?.value || '')).join('')
}

function inputTextSamples(input: Json): string[] {
  const payload = input?.payload
  if (!payload) return []
  if (typeof payload === 'string') return payload.split(/\r?\n/).slice(0, 30)
  const list = Array.isArray(payload.paragraphs) ? payload.paragraphs : Array.isArray(payload.blocks) ? payload.blocks : []
  return list.map((item: Json) => (typeof item?.text === 'string' ? item.text : runsText(item?.runs || [])))
}

function explicitSessionAuthor(session: Json): { present: boolean; author: string } {
  const result = session?.result
  if (isObj(result?.articleMeta) && typeof result.articleMeta.author === 'string') {
    return { present: true, author: result.articleMeta.author.trim() }
  }
  if (isObj(session?.articleMeta) && typeof session.articleMeta.author === 'string') {
    return { present: true, author: session.articleMeta.author.trim() }
  }
  return { present: false, author: '' }
}

/** 这次导入带来的标题、作者（常规转载若排版内核已显式给出 articleMeta.author，含空串，直接采信不再回退宣传语 byline）。 */
export function siteMetaFromSession(session: Json): { title: string; author: string } {
  const result = session?.result || {}
  const explicit = explicitSessionAuthor(session)
  const fromText = () => inputTextSamples(session?.input).map(authorFromText).find(Boolean) || ''
  const byline = session?.input?.payload && typeof session.input.payload === 'object' ? String(session.input.payload.byline || '').trim() : ''
  return {
    title: String(session?.title || session?.input?.title || result.title || '').trim(),
    author: explicit.present ? explicit.author : String(result.authorName || fromText() || byline || '').trim(),
  }
}

/** 把几行页脚 HTML 里第一处素材引用换成 ref。 */
export function replaceFirstAssetToken(lines: string[], ref: string): string[] {
  let replaced = false
  return lines.map(line =>
    String(line ?? '').replace(ASSET_TOKEN, token => {
      if (replaced) return token
      replaced = true
      return ref
    }),
  )
}

/**
 * 拖动非间距块排序：提示声明固定在最前，每个紧跟某块后面的 spacer 跟着那块一起移动，
 * 避免把间距块全都赶到列表末尾。
 */
export function reorderVisibleWithSpacers(order: string[], isSpacer: (id: string) => boolean, key: string, to: number): string[] {
  const hasTip = order.includes('tip')
  const body = order.filter(id => id !== 'tip')
  const leadingSpacers: string[] = []
  const units: string[][] = []
  for (const id of body) {
    if (isSpacer(id)) {
      if (units.length === 0) leadingSpacers.push(id)
      else units[units.length - 1].push(id)
    } else {
      units.push([id])
    }
  }
  const from = units.findIndex(unit => unit[0] === key)
  if (from < 0) return order.slice()
  const [moved] = units.splice(from, 1)
  const clamped = Math.max(0, Math.min(to, units.length))
  units.splice(clamped, 0, moved)
  return [...(hasTip ? ['tip'] : []), ...leadingSpacers, ...units.flat()]
}

function linesOf(entry: Json): string[] {
  if (Array.isArray(entry)) return entry.slice()
  return isObj(entry) && Array.isArray(entry.html_lines) ? entry.html_lines.slice() : []
}

function fieldsFromOverride(override: Json): Record<string, Json> {
  const out: Record<string, Json> = {}
  const blocks = isObj(override?.overrides) ? override.overrides : {}
  for (const id of Object.keys(blocks)) {
    const fields = blocks[id]?.fields
    if (isObj(fields) && Object.keys(fields).length) out[id] = { ...fields }
  }
  return out
}

function blockOf(preset: Json, key: string): Json {
  return isObj(preset?.blocks?.[key]) ? preset.blocks[key] : null
}

function isImageBlock(block: Json): boolean {
  return block?.type === 'titled_image' || block?.type === 'image'
}

// 正文轻编辑重排会重建 payload。同稿拖尾按稿号识别，旧输入无稿号时沿用原判断。
function footerArticleKey(articleId: number, payload: unknown) {
  return articleId > 0 ? articleId : payload
}

function footerStateKey(accountId: string, presetId: string): string {
  return `ft.footer.bottom_blocks.v2::${String(accountId || 'default')}::${String(presetId || 'default')}`
}

export interface SiteDeps {
  k: EditorKernel
  pack: () => RulePack
  engine: () => EngineApi | null
  /** 当前规则（window._activeConfig）。 */
  activeConfig: () => Json
  /** 规则取回来了（成功或失败都算，红线 20 的就绪门）。 */
  ruleReady: () => boolean
  /** 链接导入的那篇的原文链接。 */
  currentUrl: () => string
  storage: Storage
  /** 把标题写进引擎的页面状态（存草稿带上）。 */
  setChromeTitle: (title: string) => void
  /** 规则拼进引擎、要不要重排。 */
  sync: (rerender: boolean, opts?: { preserveEditedBody?: boolean }) => void
  onChange: (view: SiteView) => void
}

export type SiteEditor = ReturnType<typeof createSiteEditor>

export function createSiteEditor(deps: SiteDeps) {
  const { k } = deps
  const defaultAuthor = () => deps.pack().previewAccountName || deps.pack().accountName || ''

  let meta: SiteMeta = { title: '', author: defaultAuthor(), summary: '', tags: [] }
  const dirty = { title: false, author: false, summary: false, tags: false, strategy: false }
  let metaPayload: unknown = null
  let strategy: SiteStrategy = 'original'
  let provenanceDecided = false
  let sourceName = ''
  let presetOverride = ''
  let imported: SiteView['imported'] = null
  let collapsed = false
  // 等待导入时，正文仍可修改或撤销，编辑标记随当前预览保存，不随导入表单回滚。
  let bodyEdited = false
  let pendingPreviewId: number | null = null // null 表示未等待导入，0 表示原预览没有稿号
  let pendingSummary = ''

  // 本篇拖尾覆盖：完全收进当前文章会话（随草稿保存），换篇清空，绝不跨篇串稿。
  let articleFooterStates: Record<string, Json> = {}
  let fields: Record<string, Json> = {}
  let bdCardAssetID = ''
  let lastFooterArticleKey: unknown = null
  /** 空白页导入前若已手调方案或拖尾开关，首次 sessionActivated 保留这批预调，不误清空。 */
  let pendingPreImport = false
  let panel: Panel | null = null
  let rollbackBeforeInput: {
    meta: SiteMeta
    dirty: typeof dirty
    metaPayload: unknown
    strategy: SiteStrategy
    provenanceDecided: boolean
    sourceName: string
    presetOverride: string
    imported: SiteView['imported']
    collapsed: boolean
    articleFooterStates: Record<string, Json>
    fields: Record<string, Json>
    bdCardAssetID: string
    lastFooterArticleKey: unknown
    pendingPreImport: boolean
  } | null = null
  const legacyCleanedAccounts = new Set<string>()

  // ---- 规则里的底部拖尾（bottom_blocks v2） ----

  const modules = (): Json => k.ruleModulesOf(deps.activeConfig()) || {}
  const bottomBlocks = (): Json => (isObj(modules().bottom_blocks) ? modules().bottom_blocks : null)
  const assetLib = (): Json => (isObj(modules().asset_library) ? modules().asset_library : {})
  const assets = (): Json[] => k.normalizeAssets(assetLib())
  const hasBottomBlocks = () => k.isBottomBlocksReady(bottomBlocks())
  const editable = () => deps.ruleReady() && hasBottomBlocks()
  const inScope = (asset: Json) => k.assetAllowedInScope(asset, k.SITE_FOOTER_ASSET_SCOPE)
  const assetOption = (asset: Json): AssetOption => ({ id: String(asset.id), label: String(asset.label || asset.id), thumb: k.siteURL(asset.url) })
  const effectiveBottomBlocks = (): Json => (hasBottomBlocks() ? bottomBlocks() : k.SITE_BOTTOM_BLOCKS_DEFAULT)
  const presetList = (): Json[] => k.footerPresetList(bottomBlocks(), k.SITE_BOTTOM_BLOCKS_DEFAULT)
  const autoMatchedPreset = (): Json =>
    k.resolveSitePreset(effectiveBottomBlocks(), { presetId: '', sourceName, isRepost: strategy === 'repost' })
  const resolvedPresetOverride = (): string => {
    if (!presetOverride) return ''
    return presetList().some(p => String(p?.id || '') === presetOverride) ? presetOverride : ''
  }
  const effectivePresetId = (): string => resolvedPresetOverride() || String(autoMatchedPreset()?.id || '')
  const isReplacingArticle = () => imported !== null || lastFooterArticleKey !== null

  // 规则就绪后一次性清掉历史上留在 localStorage 里的跨篇旧缓存（红线 20：就绪前绝不碰 storage）。
  function cleanupLegacyStorageIfReady() {
    if (!editable()) return
    const accountId = deps.pack().id
    if (legacyCleanedAccounts.has(accountId)) return
    legacyCleanedAccounts.add(accountId)
    k.clearFooterPanelStates({
      storage: deps.storage,
      accountId,
      bottomBlocks: bottomBlocks(),
      fallbackBottomBlocks: k.SITE_BOTTOM_BLOCKS_DEFAULT,
    })
  }

  function defaultLines(preset: Json, key: string): string[] {
    const block = blockOf(preset, key)
    return block?.type === 'rich_html' ? linesOf(block.fields) : []
  }

  const tokenIn = (lines: string[]) => lines.join('\n').match(ASSET_TOKEN)?.[0] ?? ''

  // {{asset#id}} 或 {{asset:用途}} 指的那张素材。
  function assetForToken(token: string): Json {
    const match = /^\{\{asset(?::([a-z0-9_-]+)|#([a-z0-9_-]+))\}\}$/i.exec(token)
    if (!match) return null
    const [, usage, id] = match
    return assets().find(asset => inScope(asset) && (id ? String(asset?.id || '') === id : String(asset?.usage || '') === usage)) || null
  }

  function bdCardAssets(order: string[]): Json[] {
    if (!order.includes('bd_card')) return []
    return assets().filter(asset => {
      if (!asset?.url || !inScope(asset)) return false
      const tags = Array.isArray(asset.tags) ? asset.tags.map((tag: unknown) => String(tag || '').trim()) : []
      return BD_CARD_ID.test(String(asset.id || '').trim()) || tags.some((tag: string) => /^BD\s*名片$/i.test(tag))
    })
  }

  function defaultBdCardAssetID(preset: Json): string {
    const block = blockOf(preset, 'bd_card')
    if (!block) return ''
    if (isImageBlock(block)) return assetIdOf(block.fields?.image)
    return assetIdOf(linesOf(block.fields).join('\n').match(ASSET_ID_TOKEN)?.[0])
  }

  function segmentFieldsForEngine(preset: Json): Record<string, Json> {
    const out: Record<string, Json> = {}
    for (const key of Object.keys(fields)) {
      const block = blockOf(preset, key)
      if (block?.frontend_editable === true && isObj(fields[key]) && Object.keys(fields[key]).length) {
        out[key] = { ...fields[key] }
      }
    }
    if (bdCardAssetID) {
      const bdBlock = blockOf(preset, 'bd_card')
      if (bdBlock && bdBlock.frontend_editable === true) {
        if (isImageBlock(bdBlock)) {
          out.bd_card = { ...(out.bd_card || {}), image: assetRef(bdCardAssetID) }
        } else {
          const bdLines = linesOf(bdBlock.fields)
          if (bdLines.length) {
            out.bd_card = {
              ...(out.bd_card || {}),
              html_lines: bdLines.map(line => String(line || '').replace(ASSET_ID_TOKEN, assetRef(bdCardAssetID))),
            }
          }
        }
      }
    }
    return out
  }

  function hasExplicitFooterState(presetId: string): boolean {
    if (resolvedPresetOverride()) return true
    if (bdCardAssetID) return true
    const key = footerStateKey(deps.pack().id, presetId)
    return Object.prototype.hasOwnProperty.call(articleFooterStates, key)
  }

  // 只在规则就绪、bottom_blocks 到了时记录本篇改动（红线 20）。
  function savePanel(next: PanelEdit): boolean {
    if (!editable()) return false
    const nextStates = k.saveArticleFooterState({
      states: articleFooterStates,
      accountId: deps.pack().id,
      bottomBlocks: bottomBlocks() ?? {},
      presetId: effectivePresetId(),
      sourceName,
      isRepost: strategy === 'repost',
      enabled: next.enabled,
      segments: next.segments,
      order: next.order,
      fields: next.fields,
      fallbackBottomBlocks: k.SITE_BOTTOM_BLOCKS_DEFAULT,
    })
    if (!nextStates) return false
    articleFooterStates = nextStates
    return true
  }

  function readPanel(): Panel {
    // articleFooterStates 是纯内存文章会话状态（不碰 localStorage）：规则水合/重拉期间
    // refreshRuleConsumers 会早于 rulesReady 触发 engineConfig，这里必须保留本篇手改，
    // 否则草稿恢复、从后台返回或切回版式时预览会悄悄退回默认拖尾（P0-4）。
    const state: Panel = k.readArticleFooterState({
      states: hasBottomBlocks() ? articleFooterStates : {},
      accountId: deps.pack().id,
      bottomBlocks: bottomBlocks() ?? {},
      presetId: effectivePresetId(),
      sourceName,
      isRepost: strategy === 'repost',
      fallbackBottomBlocks: k.SITE_BOTTOM_BLOCKS_DEFAULT,
    })
    fields = fieldsFromOverride(state.override)
    panel = state
    return state
  }

  function restoreArticleFooterState(saved: NonNullable<typeof rollbackBeforeInput>) {
    presetOverride = saved.presetOverride
    articleFooterStates = { ...saved.articleFooterStates }
    fields = { ...saved.fields }
    bdCardAssetID = saved.bdCardAssetID
    lastFooterArticleKey = saved.lastFooterArticleKey
    pendingPreImport = saved.pendingPreImport
    panel = null
  }

  function resetArticleFooterState(keepPresetOverride: boolean) {
    const hadAny = Object.keys(articleFooterStates).length > 0 || Object.keys(fields).length > 0 || !!bdCardAssetID
    articleFooterStates = {}
    fields = {}
    bdCardAssetID = ''
    if (!keepPresetOverride) presetOverride = ''
    panel = null
    return hadAny
  }

  // ---- 页面状态 ----

  function blockLabel(preset: Json, key: string): string {
    if (key === 'tip') return k.segmentLabel('tip')
    const block = blockOf(preset, key)
    return k.blockDisplayLabel(block, k.getBlockType(block?.type), assetLib(), k.SITE_FOOTER_ASSET_SCOPE, key) || k.segmentLabel(key)
  }

  function segmentView(key: string, p: Panel): SiteSegmentView {
    const block = key === 'tip' ? null : blockOf(p.preset, key)
    const label = blockLabel(p.preset, key)
    const view: SiteSegmentView = { key, label, checked: !!p.segments[key], image: null, bdCard: null }
    if (key === 'tip' || !block) return view
    // 严格遵守后台「编辑器里能给这块换图」权限：未显式 frontend_editable === true 一律锁定。
    if (block.frontend_editable !== true) return view
    if (key === 'bd_card') {
      const options = bdCardAssets(p.order)
      if (bdCardAssetID && !options.some(asset => asset.id === bdCardAssetID)) bdCardAssetID = ''
      if (options.length) {
        const shown = options.find(asset => asset.id === bdCardAssetID) || assets().find(asset => asset?.id === defaultBdCardAssetID(p.preset))
        view.bdCard = { value: assetRef(bdCardAssetID), thumb: shown?.url ? k.siteURL(shown.url) : '', options: options.map(assetOption) }
      }
      return view
    }
    if (isImageBlock(block)) {
      const fallback = String(block.fields?.image || '').trim()
      const overridden = typeof fields[key]?.image === 'string' && fields[key].image.trim() !== ''
      const token = overridden ? String(fields[key].image).trim() : fallback
      const asset = token ? assetForToken(token) : null
      view.image = {
        value: asset ? assetRef(String(asset.id)) : token,
        thumb: token ? k.resolveAssetThumb(token, assetLib(), k.SITE_FOOTER_ASSET_SCOPE) : '',
        overridden,
      }
      return view
    }
    if (block.type === 'rich_html') {
      const fallback = tokenIn(defaultLines(p.preset, key))
      if (!fallback) return view
      const overridden = Array.isArray(fields[key]?.html_lines)
      const token = tokenIn(overridden ? fields[key].html_lines : []) || fallback
      const asset = assetForToken(token)
      view.image = {
        value: asset ? assetRef(String(asset.id)) : token,
        thumb: k.resolveAssetThumb(token, assetLib(), k.SITE_FOOTER_ASSET_SCOPE),
        overridden,
      }
    }
    return view
  }

  function missingAssetsForPanel(p: Panel): SiteMissingAsset[] {
    if (!editable() || !p.enabled) return []
    const segFields = segmentFieldsForEngine(p.preset)
    const overrides: Record<string, Json> = {}
    for (const key of p.order) {
      if (key === 'tip') continue
      const entry: Json = { enabled: !!p.segments[key] }
      if (segFields[key]) entry.fields = segFields[key]
      overrides[key] = entry
    }
    const found = k.findMissingBottomBlockAssets(
      p.bottomBlocks,
      { enabled: p.enabled, order: p.order.filter(key => key !== 'tip'), overrides },
      assetLib(),
      k.SITE_FOOTER_ASSET_SCOPE,
      { presetId: p.presetId, sourceName, isRepost: strategy === 'repost' },
    )
    return found.map(item => ({
      blockId: item.blockId,
      blockLabel: blockLabel(p.preset, item.blockId),
      assetId: item.assetId,
    }))
  }

  function footerView(): SiteFooterView | null {
    // 规则到了、这个账号没有 bottom_blocks 方案：不给拖尾面板。
    if (deps.ruleReady() && !hasBottomBlocks()) return null
    const p = panel ?? readPanel()
    const auto = autoMatchedPreset()
    const visibleKeys = p.order.filter(key => key === 'tip' || blockOf(p.preset, key)?.type !== 'spacer')
    const rows = visibleKeys.map(key => segmentView(key, p))
    const presets: SiteFooterPresetOption[] = (Array.isArray(p.presets) ? p.presets : []).map(item => ({
      id: String(item.id || ''),
      name: String(item.name || item.id || ''),
    }))
    return {
      editable: editable(),
      enabled: p.enabled,
      presetId: p.presetId,
      presetOverride: resolvedPresetOverride(),
      autoPreset: auto?.id ? { id: String(auto.id), name: String(auto.name || auto.id) } : null,
      presets,
      tip: rows.find(row => row.key === 'tip') ?? null,
      segments: rows.filter(row => row.key !== 'tip'),
      assets: assets().filter(asset => asset?.url && inScope(asset)).map(assetOption),
      missingAssets: missingAssetsForPanel(p),
    }
  }

  function view(): SiteView {
    return { meta: { ...meta, tags: [...meta.tags] }, strategy, imported, collapsed, bodyEdited, footer: footerView() }
  }

  const publish = () => deps.onChange(view())

  function resetMeta(next: SiteStrategy) {
    metaPayload = null
    dirty.title = dirty.author = dirty.summary = dirty.tags = dirty.strategy = false
    meta = { title: '', author: defaultAuthor(), summary: '', tags: [] }
    strategy = next
    provenanceDecided = false
  }

  // 拖尾改一下：记进本篇会话状态、重排预览（规则没就绪时面板是灰的，点不到这里）。
  function changePanel(mutate: (p: PanelEdit, current: Panel) => void) {
    if (!editable()) return
    const current = readPanel()
    const next: PanelEdit = { enabled: current.enabled, segments: { ...current.segments }, order: [...current.order], fields: { ...fields } }
    mutate(next, current)
    if (!savePanel(next)) return
    fields = next.fields
    panel = null
    if (bodyEdited) deps.sync(true, { preserveEditedBody: true })
    else deps.sync(true)
  }

  return {
    view,
    /** 拼进引擎的渲染配置（engine-config.js siteEngineConfig），顺手刷新面板。prev 是上一份排版配置。 */
    engineConfig({ flat, behavior, prev }: { flat: Json; behavior: Json; prev: Json }): Json {
      const footerState = readPanel()
      const explicit = hasExplicitFooterState(footerState.presetId)
      const config = k.siteEngineConfig({
        flat,
        prevModules: prev?.modules || {},
        behavior,
        modules: modules(),
        footerState: explicit ? footerState : null,
        segmentFields: explicit ? segmentFieldsForEngine(footerState.preset) : {},
      })
      publish()
      return config
    },
    /** 规则就绪了：清理旧跨篇缓存、面板解锁，若有本篇定制同步重建 engineConfig 防止与预览分裂（P0-4）。 */
    rulesReady() {
      cleanupLegacyStorageIfReady()
      panel = null
      const current = readPanel()
      if (hasExplicitFooterState(current.presetId)) {
        if (bodyEdited) deps.sync(true, { preserveEditedBody: true })
        else deps.sync(true)
      }
      publish()
    },
    /** 引擎要改标题：人手改过就留人改的。 */
    hostTitle(title: string): string {
      if (dirty.title) return meta.title
      if (meta.title !== title) {
        meta = { ...meta, title }
        publish()
      }
      return title
    },

    // ---- 导入 ----
    inputStarted(detail: Json) {
      // 自动转载页切常规资讯/什么是系列版式：保留当前已填的文章信息、策略与折叠状态，只刷新拖尾配置。
      if (detail?.origin === 'reprint-variant-switch') {
        pendingPreviewId = null
        panel = null
        deps.sync(false)
        publish()
        return
      }
      pendingPreviewId = Number(deps.engine()?.getArticleSession?.()?.articleId || 0)
      // 空白页导入前如果已经手选了拖尾方案或开关（例如传 Word 前先选了项目推文），保留这次手选；
      // 已有文章后再换新稿，则彻底清空上一篇的方案手选和全部本篇覆盖，防止串稿。
      const replacing = isReplacingArticle()
      if (replacing || bodyEdited || meta.title) {
        rollbackBeforeInput = {
          meta: { ...meta, tags: [...meta.tags] },
          dirty: { ...dirty },
          metaPayload,
          strategy,
          provenanceDecided,
          sourceName,
          presetOverride,
          imported: imported ? { ...imported } : null,
          collapsed,
          articleFooterStates: { ...articleFooterStates },
          fields: { ...fields },
          bdCardAssetID,
          lastFooterArticleKey,
          pendingPreImport,
        }
      } else {
        rollbackBeforeInput = null
      }
      if (replacing) {
        pendingPreImport = false
        lastFooterArticleKey = null
        resetArticleFooterState(false)
      } else {
        pendingPreImport = true
        panel = null
      }
      const hasProvenance = isObj(detail?.provenance) && typeof detail.provenance.original === 'boolean'
      const nextStrategy: SiteStrategy = hasProvenance
        ? detail.provenance.original
          ? 'original'
          : 'repost'
        : detail?.isRepost
          ? 'repost'
          : 'original'
      resetMeta(nextStrategy)
      provenanceDecided = hasProvenance
      sourceName = String(detail?.sourceName || '').trim()
      imported = {
        kind: detail?.isRepost ? 'link' : detail?.source === 'file' ? 'file' : 'text',
        text: detail?.file || detail?.title || (detail?.isRepost ? deps.currentUrl() : '') || '已导入正文',
      }
      collapsed = true
      if (detail?.isRepost && pendingSummary) meta.summary = pendingSummary
      pendingSummary = ''
      // 同步刷新 engineConfig，保证首次渲染正文前拿到最新的本篇方案手选或自动匹配配置。
      deps.sync(false)
      publish()
    },
    inputFailed() {
      pendingPreviewId = null
      if (!rollbackBeforeInput) return
      const saved = rollbackBeforeInput
      rollbackBeforeInput = null
      meta = { ...saved.meta, tags: [...saved.meta.tags] }
      dirty.title = saved.dirty.title
      dirty.author = saved.dirty.author
      dirty.summary = saved.dirty.summary
      dirty.tags = saved.dirty.tags
      dirty.strategy = saved.dirty.strategy
      metaPayload = saved.metaPayload
      strategy = saved.strategy
      provenanceDecided = saved.provenanceDecided
      sourceName = saved.sourceName
      imported = saved.imported ? { ...saved.imported } : null
      collapsed = saved.collapsed
      restoreArticleFooterState(saved)
      deps.setChromeTitle(meta.title)
      deps.sync(false)
      publish()
    },
    sessionActivated(session: Json) {
      const input = session?.input
      if (!input) return
      // 切版可取消在途导入并重新激活原稿，同号重排即使换了 payload 也要保留手改。
      const nextId = Number(session.articleId || input.articleId || 0)
      const previous = nextId > 0 && nextId === pendingPreviewId ? rollbackBeforeInput : null
      if (pendingPreviewId !== null && (!pendingPreviewId || pendingPreviewId !== nextId)) bodyEdited = false
      pendingPreviewId = null
      rollbackBeforeInput = null
      const payload = input.payload || input.title || null
      const isNew = !!payload && payload !== metaPayload
      const key = footerArticleKey(nextId, payload)
      let synced = false
      if (previous && previous.lastFooterArticleKey === nextId) {
        // 切版取消导入时没有 inputFailed。只还原原稿拖尾，再按目标账号的方案和开关重排。
        restoreArticleFooterState(previous)
        if (hasBottomBlocks() && hasExplicitFooterState(effectivePresetId())) {
          deps.sync(true, { preserveEditedBody: bodyEdited })
          synced = true
        }
      } else if (key && key !== lastFooterArticleKey) {
        const hadPrev = lastFooterArticleKey !== null
        const preservePreImport = !hadPrev && pendingPreImport
        pendingPreImport = false
        lastFooterArticleKey = key
        // 已有文章后换新稿：清空上一篇全部本篇覆盖；空白页导入前预调的方案与开关在首次激活时保留。
        if (!preservePreImport) {
          const cleared = resetArticleFooterState(!hadPrev)
          if (cleared) {
            deps.sync(true)
            synced = true
          }
        }
      }
      const resultHasSiteRepost = typeof session?.result?.siteIsRepost === 'boolean'
      if (isNew) {
        metaPayload = payload
        const payloadSource = isObj(input.payload) ? String(input.payload.source_name || '').trim() : ''
        const hasProv = isObj(input.payload?.provenance) && typeof input.payload.provenance.original === 'boolean'
        const nextStrategy: SiteStrategy = resultHasSiteRepost
          ? session.result.siteIsRepost
            ? 'repost'
            : 'original'
          : hasProv
            ? input.payload.provenance.original
              ? 'original'
              : 'repost'
            : input.isRepost
              ? 'repost'
              : 'original'
        const sourceChanged = !!payloadSource && payloadSource !== sourceName
        const strategyChanged = nextStrategy !== strategy
        if (payloadSource) sourceName = payloadSource
        strategy = nextStrategy
        provenanceDecided = hasProv || resultHasSiteRepost
        if (sourceChanged || strategyChanged) {
          panel = null
          // 若是初次自动排版（无手改），result 已是最终结论，只需刷新面板视图，无需二次重排。
          if (!synced && hasExplicitFooterState(effectivePresetId())) deps.sync(true)
        }
      } else if (resultHasSiteRepost) {
        const nextStrategy: SiteStrategy = session.result.siteIsRepost ? 'repost' : 'original'
        if (nextStrategy !== strategy) {
          strategy = nextStrategy
          panel = null
        }
      } else if (!payload) {
        strategy = input.isRepost ? 'repost' : 'original'
      }
      imported = {
        kind: input.isRepost ? 'link' : input.kind === 'docx' || input.kind === 'md' ? 'file' : 'text',
        text: input.displayName || input.title || deps.currentUrl() || '已导入内容',
      }
      collapsed = true
      const found = siteMetaFromSession(session)
      const explicitAuthor = explicitSessionAuthor(session)
      if (!dirty.title && found.title) meta.title = found.title
      if (!dirty.author) {
        if (explicitAuthor.present && strategy === 'repost') {
          meta.author = explicitAuthor.author.slice(0, SITE_AUTHOR_MAX)
        } else if (found.author) {
          meta.author = found.author.slice(0, SITE_AUTHOR_MAX)
        }
      }
      if ((input.kind === 'docx' || input.kind === 'md') && !dirty.summary && isNew) {
        meta.summary = input.kind === 'docx' && typeof session.result?.summary === 'string' ? session.result.summary.trim() : ''
      }
      panel = null
      publish()
    },
    /** 随草稿存的这一份：文章信息、文章属性、来源号、手动方案与各方案下本篇拖尾覆盖（刷新/切版式/去后台原样在）。 */
    draftState(): Json {
      return {
        meta: { ...meta, tags: [...meta.tags] },
        dirty: { ...dirty },
        strategy,
        provenanceDecided,
        imported,
        collapsed,
        bodyEdited,
        bdCardAssetID,
        sourceName,
        presetOverride,
        articleFooterStates: { ...articleFooterStates },
        metaFromThisArticle: metaPayload !== null,
      }
    },
    restored(snapshot: Json) {
      pendingPreviewId = null
      rollbackBeforeInput = null
      const closure = snapshot?.closure_state || {}
      const input = closure.article_session?.input || closure.last_render_input || null
      const saved = snapshot?.host_state?.site
      const fallbackStrategy: SiteStrategy = (input && input.isRepost != null ? !!input.isRepost : !!closure.is_repost) ? 'repost' : 'original'
      if (isObj(saved) && isObj(saved.meta)) {
        strategy = saved.strategy === 'original' || saved.strategy === 'repost' ? saved.strategy : fallbackStrategy
        provenanceDecided = saved.provenanceDecided === true
        meta = {
          title: String(saved.meta.title ?? ''),
          author: String(saved.meta.author ?? defaultAuthor()),
          summary: String(saved.meta.summary ?? ''),
          tags: Array.isArray(saved.meta.tags)
            ? normalizeSiteTags(saved.meta.tags.filter((t: unknown) => !SITE_DEFAULT_TAGS.includes(String(t ?? '').trim())))
            : [],
        }
        if (isObj(saved.dirty)) for (const key of Object.keys(dirty) as (keyof typeof dirty)[]) dirty[key] = saved.dirty[key] === true
        if (isObj(saved.imported) && ['link', 'text', 'file'].includes(saved.imported.kind)) imported = { kind: saved.imported.kind, text: String(saved.imported.text ?? '') }
        collapsed = saved.collapsed === true
        bodyEdited = saved.bodyEdited === true
        bdCardAssetID = typeof saved.bdCardAssetID === 'string' ? saved.bdCardAssetID : ''
        sourceName = typeof saved.sourceName === 'string' ? saved.sourceName : isObj(input?.payload) ? String(input.payload.source_name || '').trim() : ''
        presetOverride = typeof saved.presetOverride === 'string' ? saved.presetOverride : ''
        articleFooterStates = isObj(saved.articleFooterStates) ? { ...saved.articleFooterStates } : {}
        panel = null
        // 同一篇按当前规则重排时不当新稿：手填的摘要、本篇换图都留着。
        const payload = input?.payload || input?.title || null
        const articleId = Number(closure.article_session?.articleId || input?.articleId || 0)
        lastFooterArticleKey = footerArticleKey(articleId, payload)
        if (payload && saved.metaFromThisArticle) metaPayload = payload
      } else {
        strategy = fallbackStrategy
        provenanceDecided = false
        bodyEdited = false
        sourceName = isObj(input?.payload) ? String(input.payload.source_name || '').trim() : ''
        presetOverride = ''
        articleFooterStates = {}
        bdCardAssetID = ''
        panel = null
      }
      // 恢复草稿后立即重建 engineConfig，确保按当前规则重排时用回恢复的方案与本篇手改。
      deps.sync(false)
      publish()
    },
    /** 链接导入：原文链接、来源号、原创还是转载（已按 provenance 判定过时不回退）。 */
    articleUrl(url: string, info: Json) {
      imported = { kind: 'link', text: url }
      collapsed = true
      if (!provenanceDecided) strategy = info?.isRepost === false ? 'original' : 'repost'
      const nextSource = String(info?.sourceName || '').trim()
      if (nextSource && nextSource !== sourceName) {
        sourceName = nextSource
        panel = null
        deps.sync(true)
      }
      publish()
    },
    /** 链接导入的正文：开头短导语拿去当摘要，并从正文里拿掉。 */
    articleBlocks(blocks: Json) {
      pendingSummary = k.extractSiteSummary(blocks, { consume: true }) || ''
    },
    beforeImportText() {
      const replacing = isReplacingArticle()
      if (replacing) {
        lastFooterArticleKey = null
        resetArticleFooterState(false)
      }
      sourceName = ''
      panel = null
      resetMeta('original')
      publish()
    },
    importCleared() {
      pendingPreviewId = null
      rollbackBeforeInput = null
      pendingPreImport = false
      lastFooterArticleKey = null
      resetArticleFooterState(false)
      sourceName = ''
      provenanceDecided = false
      imported = null
      collapsed = false
      bodyEdited = false
      publish()
    },
    setBodyEdited(edited: boolean) {
      const next = !!edited
      if (bodyEdited === next) return
      bodyEdited = next
      publish()
    },
    expandImport() {
      collapsed = false
      publish()
    },

    // ---- 文章信息 ----
    isDirty(field: 'title' | 'author' | 'summary' | 'tags' | 'strategy') {
      return dirty[field]
    },
    /** 导出跨渠道切换需要带走的 FoodTalks 顶部元信息（跳过假占位标签，避免切回时覆盖真实作者与标签）。 */
    exportTransferMeta() {
      const realTags = normalizeSiteTags(meta.tags.filter(t => !SITE_DEFAULT_TAGS.includes(t)))
      const customAuthor = meta.author.trim() && meta.author.trim() !== defaultAuthor().trim()
      return {
        title: meta.title,
        author: meta.author,
        summary: meta.summary,
        tags: realTags,
        dirty: {
          title: dirty.title || !!meta.title.trim(),
          author: dirty.author || !!customAuthor,
          summary: dirty.summary || !!meta.summary.trim(),
          tags: dirty.tags || realTags.length > 0,
        },
      }
    },
    /** 跨渠道切回 FoodTalks 时恢复原稿顶部元信息（作者、标签、摘要、标题）。 */
    restoreTransferredMeta(saved: {
      title: string
      author: string
      summary: string
      tags: string[]
      dirty: { title: boolean; author: boolean; summary: boolean; tags: boolean }
    }) {
      const realTags = normalizeSiteTags((saved.tags || []).filter(t => !SITE_DEFAULT_TAGS.includes(t)))
      meta = {
        title: saved.title || meta.title,
        author: saved.author ? saved.author.slice(0, SITE_AUTHOR_MAX) : meta.author,
        summary: saved.summary ? saved.summary.slice(0, SITE_SUMMARY_MAX) : meta.summary,
        tags: realTags,
      }
      if (saved.dirty.title && saved.title) dirty.title = true
      if (saved.dirty.author && saved.author) dirty.author = true
      if (saved.dirty.summary && saved.summary) dirty.summary = true
      if (saved.dirty.tags && realTags.length > 0) dirty.tags = true
      if (saved.title) deps.setChromeTitle(saved.title)
      publish()
    },
    /** AI 预填或来源摘要回填：只补用户尚未手动修改过的字段，不置脏标；纯剪贴板正文不改写原创/转载策略。 */
    applyPrefill(patch: { summary?: string; tags?: string[]; strategy?: SiteStrategy }) {
      let changed = false
      let strategyChanged = false
      if (patch.summary && !dirty.summary && !meta.summary.trim()) {
        meta = { ...meta, summary: patch.summary.slice(0, SITE_SUMMARY_MAX) }
        changed = true
      }
      if (Array.isArray(patch.tags) && patch.tags.length > 0 && !dirty.tags) {
        meta = { ...meta, tags: normalizeSiteTags(patch.tags) }
        changed = true
      }
      const isClipboardBodyOnly = !!deps.engine()?.getArticleSession?.()?.bodyOnly
      if (patch.strategy && !dirty.strategy && !bodyEdited && !isClipboardBodyOnly && patch.strategy !== strategy) {
        strategy = patch.strategy
        provenanceDecided = false
        panel = null
        strategyChanged = true
        changed = true
      }
      if (strategyChanged) {
        deps.sync(false)
        void deps.engine()?.setArticleRepost(strategy === 'repost')
      }
      if (changed) publish()
    },
    setTitle(title: string) {
      dirty.title = true
      meta = { ...meta, title }
      deps.setChromeTitle(title)
      publish()
    },
    setAuthor(author: string) {
      dirty.author = true
      meta = { ...meta, author: author.slice(0, SITE_AUTHOR_MAX) }
      publish()
    },
    setSummary(summary: string) {
      dirty.summary = true
      meta = { ...meta, summary: summary.slice(0, SITE_SUMMARY_MAX) }
      publish()
    },
    setTags(tags: string[]) {
      dirty.tags = true
      meta = { ...meta, tags: normalizeSiteTags(tags) }
      publish()
    },
    setStrategy(next: SiteStrategy) {
      dirty.strategy = true
      if (next === strategy) return
      strategy = next
      provenanceDecided = false
      panel = null
      deps.sync(false)
      void deps.engine()?.setArticleRepost(next === 'repost')
      publish()
    },
    /** 本篇手动指定拖尾方案；空串切回自动匹配。 */
    setPreset(presetId: string) {
      if (!editable()) return
      const next = String(presetId || '').trim()
      if (next === presetOverride) return
      presetOverride = next
      panel = null
      if (bodyEdited) deps.sync(true, { preserveEditedBody: true })
      else deps.sync(true)
      publish()
    },
    shareUrl: () => deps.currentUrl() || location.href,

    // ---- 拖尾 ----
    setFooterEnabled(checked: boolean) {
      changePanel((p, current) => {
        p.enabled = checked
        // 打开时一段都没开：按当前生效方案默认显隐开
        if (checked && !p.order.some(key => p.segments[key])) {
          const nextSegments: Record<string, boolean> = { tip: k.presetDefaultShowTip(current.preset, strategy === 'repost') }
          for (const key of p.order) {
            if (key === 'tip') continue
            nextSegments[key] = blockOf(current.preset, key)?.enabled !== false
          }
          p.segments = nextSegments
        }
      })
    },
    setSegment(key: string, checked: boolean) {
      changePanel(p => {
        p.segments[key] = checked
      })
    },
    /** 本篇换图：支持 titled_image / image 与 rich_html；仅允许 frontend_editable === true 的块；等于规则默认就不记。 */
    setImage(key: string, ref: string) {
      const id = assetIdOf(ref)
      if (!id) return
      changePanel((p, current) => {
        const block = blockOf(current.preset, key)
        if (!block || block.frontend_editable !== true) return
        if (isImageBlock(block)) {
          const fallback = String(block.fields?.image || '').trim()
          const defaultId = assetIdOf(fallback) || String(assetForToken(fallback)?.id || '')
          const isDefault = id === defaultId || ref === fallback
          if (isDefault) delete p.fields[key]
          else p.fields[key] = { ...(p.fields[key] || {}), image: ref }
          p.enabled = true
          p.segments[key] = true
          return
        }
        const base = defaultLines(current.preset, key)
        if (!base.length) return
        const lines = replaceFirstAssetToken(base, ref)
        const isDefault = id === String(assetForToken(tokenIn(base))?.id || '') || lines.join('\n') === base.join('\n')
        if (isDefault) delete p.fields[key]
        else p.fields[key] = { ...(p.fields[key] || {}), html_lines: lines }
        p.enabled = true
        p.segments[key] = true
      })
    },
    resetImage(key: string) {
      changePanel(p => {
        delete p.fields[key]
      })
    },
    setBdCard(ref: string) {
      if (!editable()) return
      const current = readPanel()
      if (blockOf(current.preset, 'bd_card')?.frontend_editable !== true) return
      bdCardAssetID = assetIdOf(ref)
      changePanel(p => {
        if (!bdCardAssetID) return
        p.enabled = true
        p.segments.bd_card = true
      })
    },
    /** 拖动排序：提示声明固定在最前，间距块跟着所属模块走。 */
    moveSegment(key: string, to: number) {
      changePanel((p, current) => {
        p.order = reorderVisibleWithSpacers(p.order, item => blockOf(current.preset, item)?.type === 'spacer', key, to)
      })
    },
  }
}
