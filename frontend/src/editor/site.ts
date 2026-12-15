import { assetIdOf, assetRef, type AssetOption } from '../lib/assets'
import { segmentLabel } from '../lib/footer-segments'
import type { Json } from '../lib/kernel-bridge'
import { isObj } from '../lib/json'
import type { EditorKernel, EngineApi, RulePack } from './kernel'

// FoodTalks 编辑器自己的那部分：文章信息（只给预览头用）、原创/转载、导入后收起、页脚拖尾。
// 拖尾的本篇手改只经 site-footer-state.js 存（红线 20）：规则没就绪、页脚库没到时不往本机写；换图写进 fields、留着 {{asset#id}}。

export const SITE_AUTHOR_MAX = 20
export const SITE_SUMMARY_MAX = 200
export const SITE_TAG_MAX = 24
export const SITE_TAGS_MAX = 12
/** 没填标签时预览里摆的样子。 */
export const SITE_DEFAULT_TAGS = ['标签1', '标签2', '标签3']
/** 素材库里的图按 FoodTalks 网站这一组取（两个 FoodTalks 账号的模板都按它取）。 */
const ASSET_SCOPE = 'ft-default'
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
  /** 规则就绪、页脚库到了才能改（红线 20）。 */
  editable: boolean
  enabled: boolean
  /** 提示声明固定在最前，不参加拖动。 */
  tip: SiteSegmentView | null
  segments: SiteSegmentView[]
  assets: AssetOption[]
}

export interface SiteView {
  meta: SiteMeta
  strategy: SiteStrategy
  /** 导入了什么：链接、文件还是正文，配一行字。 */
  imported: { kind: 'link' | 'file' | 'text'; text: string } | null
  /** 导入区收成一行。 */
  collapsed: boolean
  footer: SiteFooterView | null
}

interface PanelEdit {
  enabled: boolean
  segments: Record<string, number | boolean>
  order: string[]
  fields: Record<string, Json>
}

interface Panel {
  enabled: boolean
  segments: Record<string, number | boolean>
  order: string[]
  presets: { id: string; name?: string; segments?: Record<string, number | boolean> }[]
  override: Json
  footerLib: Json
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

/** 这次导入带来的标题、作者（作者依次看文章信息、解析结果、正文里的「作者：」）。 */
export function siteMetaFromSession(session: Json): { title: string; author: string } {
  const result = session?.result || {}
  const fromText = () => inputTextSamples(session?.input).map(authorFromText).find(Boolean) || ''
  return {
    title: String(session?.title || session?.input?.title || result.title || '').trim(),
    author: String(session?.articleMeta?.author || result.articleMeta?.author || result.authorName || fromText() || '').trim(),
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
  sync: (rerender: boolean) => void
  onChange: (view: SiteView) => void
}

export type SiteEditor = ReturnType<typeof createSiteEditor>

export function createSiteEditor(deps: SiteDeps) {
  const { k } = deps
  const defaultAuthor = () => deps.pack().previewAccountName || deps.pack().accountName || ''

  let meta: SiteMeta = { title: '', author: defaultAuthor(), summary: '', tags: [...SITE_DEFAULT_TAGS] }
  const dirty = { title: false, author: false, summary: false, tags: false }
  let metaPayload: unknown = null
  let strategy: SiteStrategy = 'original'
  let imported: SiteView['imported'] = null
  let collapsed = false
  let pendingSummary = ''

  // 拖尾本篇手改：换图存本机（fields），换 BD 名片只在这一篇的内存里。
  let fields: Record<string, Json> = {}
  let bdCardAssetID = ''
  let lastArticlePayload: unknown = null
  /** 要清掉本篇换图，但规则还没就绪、不能写本机：就绪了再清。 */
  let clearPending = false
  let panel: Panel | null = null

  // ---- 规则里的页脚 ----

  const modules = (): Json => k.ruleModulesOf(deps.activeConfig()) || {}
  const footerLib = (): Json => (isObj(modules().fbif_footer) ? modules().fbif_footer : {})
  const assetLib = (): Json => (isObj(modules().asset_library) ? modules().asset_library : {})
  const assets = (): Json[] => (Array.isArray(assetLib().assets) ? assetLib().assets : [])
  const hasFooterLib = () => Object.keys(footerLib()).length > 0
  const editable = () => deps.ruleReady() && hasFooterLib()
  const inScope = (asset: Json) => {
    const scope = String(asset?.scope || 'global').trim() || 'global'
    return scope === 'global' || scope === ASSET_SCOPE
  }
  const assetOption = (asset: Json): AssetOption => ({ id: String(asset.id), label: String(asset.label || asset.id), thumb: k.siteURL(asset.url) })

  function defaultLines(key: string): string[] {
    const bottom = modules().bottom_blocks
    if (isObj(bottom)) {
      const block = k.pickActivePreset(bottom)?.blocks?.[key]
      if (block?.type === 'rich_html' && Array.isArray(block.fields?.html_lines)) return block.fields.html_lines.slice()
    }
    return linesOf(footerLib().segments?.[key])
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
      if (!asset?.url) return false
      const tags = Array.isArray(asset.tags) ? asset.tags.map((tag: unknown) => String(tag || '').trim()) : []
      return BD_CARD_ID.test(String(asset.id || '').trim()) || tags.some((tag: string) => /^BD\s*名片$/i.test(tag))
    })
  }

  const defaultBdCardAssetID = () => assetIdOf(linesOf(footerLib().segments?.bd_card).join('\n').match(/\{\{asset#[a-z0-9_-]+\}\}/i)?.[0])

  // 本篇手改套进页脚库（换图、换 BD 名片）；没手改原样返回。
  function applyArticleOverrides(lib: Json): Json {
    if ((!bdCardAssetID && !Object.keys(fields).length) || !isObj(lib)) return lib
    const segments = isObj(lib.segments) ? lib.segments : null
    const next: Record<string, Json> = { ...(segments || {}) }
    let changed = false
    const entry = segments?.bd_card
    const bdLines = Array.isArray(entry) ? entry : isObj(entry) && Array.isArray(entry.html_lines) ? entry.html_lines : null
    if (bdCardAssetID && bdLines) {
      const lines = bdLines.map((line: string) => String(line || '').replace(/\{\{asset#[a-z0-9_-]+\}\}/i, assetRef(bdCardAssetID)))
      next.bd_card = Array.isArray(entry) ? lines : { ...entry, html_lines: lines }
      changed = true
    }
    for (const key of Object.keys(fields)) {
      const html = fields[key]?.html_lines
      if (!Array.isArray(html)) continue
      next[key] = Array.isArray(segments?.[key]) ? html.slice() : { ...(segments?.[key] || {}), html_lines: html.slice() }
      changed = true
    }
    return changed ? { ...lib, segments: next } : lib
  }

  // 只在规则就绪、页脚库到了时写本机（红线 20）。
  function savePanel(next: PanelEdit) {
    if (!editable()) return false
    const { enabled, segments, order } = next
    k.saveFooterPanelState({ storage: deps.storage, accountId: deps.pack().id, footerLib: footerLib(), enabled, segments, order, fields: next.fields })
    return true
  }

  function readPanel(): Panel {
    const state: Panel = k.readFooterPanelState({ storage: deps.storage, accountId: deps.pack().id, footerLib: footerLib() })
    if (clearPending && savePanel({ ...state, fields: {} })) clearPending = false
    fields = clearPending ? {} : fieldsFromOverride(state.override)
    panel = state
    return state
  }

  // ---- 页面状态 ----

  function segmentView(key: string, p: Panel): SiteSegmentView {
    const view: SiteSegmentView = { key, label: segmentLabel(key), checked: !!p.segments[key], image: null, bdCard: null }
    if (key === 'bd_card') {
      const options = bdCardAssets(p.order)
      if (bdCardAssetID && !options.some(asset => asset.id === bdCardAssetID)) bdCardAssetID = ''
      if (options.length) {
        const shown = options.find(asset => asset.id === bdCardAssetID) || assets().find(asset => asset?.id === defaultBdCardAssetID())
        view.bdCard = { value: assetRef(bdCardAssetID), thumb: shown?.url ? k.siteURL(shown.url) : '', options: options.map(assetOption) }
      }
      return view
    }
    const fallback = tokenIn(defaultLines(key))
    if (!fallback) return view
    const token = tokenIn(Array.isArray(fields[key]?.html_lines) ? fields[key].html_lines : []) || fallback
    const asset = assetForToken(token)
    view.image = {
      value: asset ? assetRef(String(asset.id)) : token,
      thumb: k.resolveAssetThumb(token, assetLib(), ASSET_SCOPE),
      overridden: Array.isArray(fields[key]?.html_lines),
    }
    return view
  }

  function footerView(): SiteFooterView | null {
    // 规则到了、这个账号就是没有页脚库：不给拖尾面板。
    if (deps.ruleReady() && !hasFooterLib()) return null
    const p = panel ?? readPanel()
    const rows = p.order.map(key => segmentView(key, p))
    return {
      editable: editable(),
      enabled: p.enabled,
      tip: rows.find(row => row.key === 'tip') ?? null,
      segments: rows.filter(row => row.key !== 'tip'),
      assets: assets().filter(asset => asset?.url && inScope(asset)).map(assetOption),
    }
  }

  function view(): SiteView {
    return { meta: { ...meta, tags: [...meta.tags] }, strategy, imported, collapsed, footer: footerView() }
  }

  const publish = () => deps.onChange(view())

  function resetMeta(next: SiteStrategy) {
    metaPayload = null
    dirty.title = dirty.author = dirty.summary = dirty.tags = false
    meta = { title: '', author: defaultAuthor(), summary: '', tags: [...SITE_DEFAULT_TAGS] }
    strategy = next
  }

  function clearOverrides(rerender: boolean, resetPayload = true) {
    if (resetPayload) lastArticlePayload = null
    const hadFields = Object.keys(fields).length > 0
    if (!bdCardAssetID && !hadFields) return false
    bdCardAssetID = ''
    if (hadFields) {
      if (!savePanel({ ...readPanel(), fields: {} })) clearPending = true
      fields = {}
      panel = null
    }
    if (rerender) deps.sync(true)
    return true
  }

  // 拖尾改一下：存本机、重排预览（规则没就绪时面板是灰的，点不到这里）。
  function changePanel(mutate: (p: PanelEdit) => void) {
    if (!editable()) return
    const current = readPanel()
    const next: PanelEdit = { enabled: current.enabled, segments: { ...current.segments }, order: [...current.order], fields: { ...fields } }
    mutate(next)
    savePanel(next)
    // 本篇换图记在手上：换一篇时靠它判断要不要清，不等重排回来再读。
    fields = next.fields
    panel = null
    deps.sync(true)
  }

  return {
    view,
    /** 拼进引擎的渲染配置（engine-config.js siteEngineConfig），顺手刷新面板。prev 是上一份排版配置。 */
    engineConfig({ flat, behavior, prev }: { flat: Json; behavior: Json; prev: Json }): Json {
      const footerState = readPanel()
      const config = k.siteEngineConfig({
        flat,
        prevModules: prev?.modules || {},
        behavior,
        modules: modules(),
        footerState,
        segmentFields: fields,
        applyArticleOverrides,
      })
      publish()
      return config
    },
    /** 规则就绪了：补上之前不能写的清除，面板解锁。 */
    rulesReady() {
      readPanel()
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
      clearOverrides(false)
      resetMeta(detail?.isRepost ? 'repost' : 'original')
      imported = {
        kind: detail?.isRepost ? 'link' : detail?.source === 'file' ? 'file' : 'text',
        text: detail?.file || detail?.title || (detail?.isRepost ? deps.currentUrl() : '') || '已导入正文',
      }
      collapsed = true
      if (detail?.isRepost && pendingSummary) meta.summary = pendingSummary
      pendingSummary = ''
      publish()
    },
    sessionActivated(session: Json) {
      const input = session?.input
      if (!input) return
      strategy = input.isRepost ? 'repost' : 'original'
      // 换了一篇：本篇换图、BD 名片清掉重来。
      const payload = input.payload || input.title || null
      if (payload && payload !== lastArticlePayload) {
        lastArticlePayload = payload
        clearOverrides(true, false)
      }
      const isNew = !!payload && payload !== metaPayload
      if (isNew) metaPayload = payload
      imported = {
        kind: input.isRepost ? 'link' : input.kind === 'docx' || input.kind === 'md' ? 'file' : 'text',
        text: input.displayName || input.title || deps.currentUrl() || '已导入内容',
      }
      collapsed = true
      const found = siteMetaFromSession(session)
      if (!dirty.title && found.title) meta.title = found.title
      if (!dirty.author && found.author) meta.author = found.author
      if ((input.kind === 'docx' || input.kind === 'md') && !dirty.summary && isNew) {
        meta.summary = input.kind === 'docx' && typeof session.result?.summary === 'string' ? session.result.summary.trim() : ''
      }
      publish()
    },
    /** 随草稿存的这一份：手填的文章信息、导入了什么、本篇 BD 名片（去后台转一圈、刷新回来原样在）。 */
    draftState(): Json {
      return { meta: { ...meta, tags: [...meta.tags] }, dirty: { ...dirty }, imported, collapsed, bdCardAssetID, metaFromThisArticle: metaPayload !== null }
    },
    restored(snapshot: Json) {
      const closure = snapshot?.closure_state || {}
      const input = closure.article_session?.input || closure.last_render_input || null
      strategy = (input && input.isRepost != null ? !!input.isRepost : !!closure.is_repost) ? 'repost' : 'original'
      const saved = snapshot?.host_state?.site
      if (isObj(saved) && isObj(saved.meta)) {
        meta = {
          title: String(saved.meta.title ?? ''),
          author: String(saved.meta.author ?? defaultAuthor()),
          summary: String(saved.meta.summary ?? ''),
          tags: Array.isArray(saved.meta.tags) ? normalizeSiteTags(saved.meta.tags) : [...SITE_DEFAULT_TAGS],
        }
        if (isObj(saved.dirty)) for (const key of Object.keys(dirty) as (keyof typeof dirty)[]) dirty[key] = saved.dirty[key] === true
        if (isObj(saved.imported) && ['link', 'text', 'file'].includes(saved.imported.kind)) imported = { kind: saved.imported.kind, text: String(saved.imported.text ?? '') }
        collapsed = saved.collapsed === true
        bdCardAssetID = typeof saved.bdCardAssetID === 'string' ? saved.bdCardAssetID : ''
        // 同一篇按当前规则重排时不当新稿：手填的摘要、本篇换图都留着。
        const payload = input?.payload || input?.title || null
        if (payload) {
          lastArticlePayload = payload
          if (saved.metaFromThisArticle) metaPayload = payload
        }
      }
      publish()
    },
    /** 链接导入：原文链接、原创还是转载（抓到明说原创才算原创）。 */
    articleUrl(url: string, info: Json) {
      imported = { kind: 'link', text: url }
      collapsed = true
      strategy = info?.isRepost === false ? 'original' : 'repost'
      publish()
    },
    /** 链接导入的正文：开头短导语拿去当摘要，并从正文里拿掉。 */
    articleBlocks(blocks: Json) {
      pendingSummary = k.extractSiteSummary(blocks, { consume: true }) || ''
    },
    beforeImportText() {
      resetMeta('original')
      publish()
    },
    importCleared() {
      imported = null
      collapsed = false
      publish()
    },
    expandImport() {
      collapsed = false
      publish()
    },

    // ---- 文章信息 ----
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
      if (next === strategy) return
      strategy = next
      void deps.engine()?.setArticleRepost(next === 'repost')
      publish()
    },
    shareUrl: () => deps.currentUrl() || location.href,

    // ---- 拖尾 ----
    setFooterEnabled(checked: boolean) {
      changePanel(p => {
        p.enabled = checked
        // 打开时一段都没开：按规则默认预设开
        if (checked && !p.order.some(key => p.segments[key])) p.segments = { ...(k.activeFooterPreset(footerLib())?.segments || {}) }
      })
    },
    setSegment(key: string, checked: boolean) {
      changePanel(p => {
        p.segments[key] = checked ? 1 : 0
      })
    },
    /** 本篇换图：等于规则默认的就不记。 */
    setImage(key: string, ref: string) {
      const id = assetIdOf(ref)
      const base = defaultLines(key)
      if (!id || !base.length) return
      const lines = replaceFirstAssetToken(base, ref)
      const isDefault = id === String(assetForToken(tokenIn(base))?.id || '') || lines.join('\n') === base.join('\n')
      changePanel(p => {
        if (isDefault) delete p.fields[key]
        else p.fields[key] = { ...(p.fields[key] || {}), html_lines: lines }
        p.enabled = true
        p.segments[key] = 1
      })
    },
    resetImage(key: string) {
      changePanel(p => {
        delete p.fields[key]
      })
    },
    setBdCard(ref: string) {
      if (!editable()) return
      bdCardAssetID = assetIdOf(ref)
      changePanel(p => {
        if (!bdCardAssetID) return
        p.enabled = true
        p.segments.bd_card = 1
      })
    },
    /** 拖动排序：提示声明固定在最前。 */
    moveSegment(key: string, to: number) {
      changePanel(p => {
        const rest = p.order.filter(item => item !== 'tip' && item !== key)
        rest.splice(Math.max(0, Math.min(to, rest.length)), 0, key)
        p.order = [...(p.order.includes('tip') ? ['tip'] : []), ...rest]
      })
    },
  }
}
