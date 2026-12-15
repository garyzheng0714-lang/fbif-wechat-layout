import { kernelGlobals as win, type Json } from '../lib/kernel-bridge'
import type { ArticleCheck, CheckState, EditorKernel, EngineApi, EngineHost, FooterPanelView, MoreArticlesEditor, RulePack } from './kernel'

// 公众号编辑器自己的那部分：载体（文章 | 贴图，红线 48）、「AI 校对」（红线 49）、更多文章卡片、
// 左栏「底部区域」（本篇例外：显隐、作者规则、换图；结构归规则后台，红线 22）。FoodTalks 的在 site.ts。

export interface MpView {
  /** 载体（article | sticker）。 */
  carrier: string | null
  carrierOptions: { value: string; label: string }[]
  check: CheckState | null
  /** 左栏「底部区域」：有文章、规则里有底部区块才有。 */
  bottom: FooterPanelView | null
}

/** 服务端规则落本机缓存时存结构化原样（FoodTalks 存扁平参数，active-rule.js 默认）。 */
export const mpRuleFallback = (config: Json, preset: Json) => preset?.raw_config || preset?.config || config

export interface MpDeps {
  k: EditorKernel
  pack: () => RulePack
  engine: () => EngineApi | null
  host: () => EngineHost
  storage: Storage
  /** 载体换了：按新载体重装当前账号的模板。 */
  reloadTemplate: (stale: () => boolean) => Promise<boolean>
  onChange: (view: MpView) => void
}

export type MpEditor = ReturnType<typeof createMpEditor>

export function createMpEditor(deps: MpDeps) {
  const { k } = deps
  let carrier: ReturnType<EditorKernel['createCarrier']> | null = null
  let check: ArticleCheck | null = null
  let moreArticles: MoreArticlesEditor | null = null
  /** 预览里是一篇文章（不是只排正文、贴图）：这时左栏才有底部区域和更多文章。 */
  let articleShown = false
  let view: MpView = { carrier: null, carrierOptions: [], check: null, bottom: null }

  function publish(patch: Partial<MpView>) {
    view = { ...view, ...patch }
    deps.onChange(view)
  }

  // ---- 底部区域 ----

  function bottomModule(): Json {
    return win._activeConfig?.config?.modules?.bottom_blocks
  }

  // 图片覆盖按账号存本机；旧版留下的、现在前台不能改的覆盖读的时候剥掉（红线 22 以后台默认为准）。
  function blockOverride(module: Json): Json {
    const id = deps.pack().id
    const stored = k.loadBlockOverride(id)
    const migrated = k.migrateBlockOverride(module, stored)
    if (JSON.stringify(migrated) !== JSON.stringify(stored)) k.saveBlockOverride(id, migrated)
    return migrated
  }

  function refreshBottom() {
    const module = bottomModule()
    let next: FooterPanelView | null = null
    if (articleShown && module) {
      const modules = win._activeConfig?.config?.modules || {}
      const panel = k.footerPanelView({
        module,
        override: blockOverride(module),
        articleMeta: win._articleMeta || {},
        footerDefaults: modules.article_footer_defaults || null,
        visibilityOverride: win._footerVisibilityOverride,
        artifactOverride: win._articleArtifactOverride,
        profileOverride: win._articleFooterProfileOverride,
        assetLibrary: modules.asset_library || null,
        accountId: deps.pack().id,
      })
      next = panel.visible ? panel : null
    }
    if (JSON.stringify(next) !== JSON.stringify(view.bottom)) publish({ bottom: next })
  }

  function reloadMoreArticles() {
    if (articleShown) moreArticles?.reload()
  }

  function setArticleShown(shown: boolean) {
    articleShown = shown
    if (shown) moreArticles?.reload()
    refreshBottom()
  }

  function setVisibility(engine: EngineApi, next: Json) {
    Promise.resolve(engine.setFooterVisibilityOverride(next)).catch(error => console.warn('[footer] visibility update failed', error))
    engine.updateFooter(null)
    refreshBottom()
  }

  const bottom = {
    setFooterEnabled(checked: boolean) {
      const engine = deps.engine()
      if (!view.bottom || !engine) return
      setVisibility(engine, k.withFooterEnabled(view.bottom, checked))
    },
    setBlockEnabled(id: string, checked: boolean) {
      const engine = deps.engine()
      if (!view.bottom || !engine) return
      setVisibility(engine, k.withBlockEnabled(view.bottom, id, checked))
    },
    setArtifactEnabled(id: string, checked: boolean) {
      const engine = deps.engine()
      if (!view.bottom || !engine) return
      void engine.setArticleArtifactOverride(k.withArtifactEnabled(view.bottom, id, checked))
      refreshBottom()
    },
    /** 作者规则：'' 自动、'none' 通用默认、其余是某套作者规则。 */
    setProfile(value: string) {
      const engine = deps.engine()
      if (!engine) return
      void engine.setArticleFooterProfileOverride(value || undefined)
      refreshBottom()
    },
    /** 换图：写本篇覆盖（等于后台默认就删掉），重排预览。 */
    setImage(blockId: string, key: string, value: string, defaultValue: string) {
      const module = bottomModule()
      const engine = deps.engine()
      if (!module || !engine) return
      k.saveBlockOverride(deps.pack().id, k.withImageField(blockOverride(module), blockId, key, value, value === defaultValue))
      void engine.rerender()
      refreshBottom()
    },
  }

  return {
    /** 载体：本机记着上次选的，换了就按新载体重装模板。 */
    openCarrier() {
      carrier = k.createCarrier({
        storage: deps.storage,
        onChange: ({ stale }) => deps.reloadTemplate(stale),
        onValue: value => publish({ carrier: value }),
      })
      publish({ carrier: carrier.value, carrierOptions: k.CARRIER_OPTIONS })
    },
    /** 这个账号的模板实际装哪个（贴图载体固定装 sticker）。 */
    templateFor: (templateId: string) => (carrier ? carrier.templateFor(templateId) : templateId),
    selectCarrier: (value: string) => carrier?.select(value),
    engineConfig: (args: { flat: Json; behavior: Json }) => k.mpEngineConfig(args),
    // 「AI 校对」、更多文章卡片；每排一次（含改底部开关、换作者规则后的重排）都重算底部区域，只排正文、清空时收起。
    wire({ listen, cleanups, titleEl }: { listen: (name: string, fn: (event: Event) => void) => void; cleanups: (() => void)[]; titleEl: () => HTMLElement | null }) {
      check = k.createArticleCheck({
        getTitleEl: titleEl,
        getContentEl: () => deps.host().contentArea,
        getSession: () => deps.engine()?.getArticleSession(),
        setTextFixes: (fixes: Json) => deps.engine()?.setTextFixes(fixes),
        onChange: (state: CheckState | null) => publish({ check: state }),
      })
      cleanups.push(() => check?.destroy())
      moreArticles = k.createMoreArticlesEditor({
        pushPreview: cards => deps.engine()?.updateMoreArticles(cards),
        getArticleImageSrcs: () => deps.engine()?.getArticleImageSrcs() || [],
      })
      cleanups.push(() => moreArticles?.destroy())
      listen(k.EDITOR_EVENTS.previewed, () => setArticleShown(true))
      listen(k.EDITOR_EVENTS.restored, () => setArticleShown(true))
      listen(k.EDITOR_EVENTS.cleared, () => setArticleShown(false))
      listen(k.EDITOR_EVENTS.textReady, () => setArticleShown(false))
      listen(k.EDITOR_EVENTS.moreArticlesReset, reloadMoreArticles)
    },
    /** 预览里是文章就重读这个账号的卡片（换了账号、规则变了）。 */
    reloadMoreArticles,
    refreshBottom,
    bottom,
    check: {
      retry: () => check?.retry(),
      fixAll: () => check?.fixAll(),
      fix: (i: number) => check?.fix(i),
      undo: (i: number) => check?.undo(i),
      show: (kind: 'fixes' | 'issues' | 'notes', i: number) => check?.show(kind, i),
      setNotesOpen: (open: boolean) => check?.setNotesOpen(open),
    },
    moreArticles: () => moreArticles,
    /** 更多文章裁封面时叠在图上的标题（和预览里卡片标题同一个排法）。 */
    cropTitleOverlay: (title: string, stageWidth: number) => k.cropTitleOverlay(title, stageWidth),
  }
}
