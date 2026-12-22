import type { CurrentUser } from '../lib/auth'
import { BASE, buildInfo, kernelStyle, loadVersionInfo } from '../lib/kernel'
import { kernelGlobals as win, type Json } from '../lib/kernel-bridge'
import { editorStyles } from '../lib/kernel-roots'
import { navigate, setAccountParam } from '../lib/route'
import { onRulesChanged } from '../lib/rule-events'
import { createStore, type Store } from '../lib/store'
import { ACCOUNT_STORAGE_KEY, WECHAT_MP_PATH, accountVariantsFor, buildAccountGroups, foreignChannelEditorPath, resolveInitialRulePackID, type AccountGroup } from './accounts'
import {
  loadEditorKernel,
  type ArticleCheck,
  type Channel,
  type CheckState,
  type ChromeState,
  type EditorKernel,
  type EngineApi,
  type EngineHost,
  type FeishuImport,
  type FeishuState,
  type ImportLink,
  type PreviewSync,
  type ProgressSnapshot,
  type RulePack,
  type Template,
} from './kernel'
import { createMpEditor, mpRuleFallback, type MpEditor, type MpView } from './mp'
import { clipboardImport, linksAfterPaste, pasteTargetsForChannel, valueAfterPaste } from './paste'
import { createSiteEditor, foodTalksFetchErrorMessage, type SiteEditor, type SiteView } from './site'
import { createVersionRefreshController, stripBuildVersionFromLocation } from './version-refresh'

// 编辑器的控制层：把排版内核（导入、排版、复制、规则、草稿、飞书导入、校对）接到页面状态上。
// 启动顺序、账号切换的回滚、规则就绪门都守红线 25（先来后到），页面只照 store 画。

export interface RuleView {
  state: string
  message: string
}

export interface EditorState {
  phase: 'booting' | 'ready' | 'failed'
  bootError: string
  /** 账号回滚也失败了：页面锁住、正在回到原账号。 */
  fatal: string
  chrome: ChromeState | null
  account: RulePack | null
  accounts: AccountGroup[]
  /** 当前账号所在账号族的版式（如 FoodTalks 下的常规资讯、什么是系列）；单版式账号为空。 */
  variants: RulePack[]
  rule: RuleView
  feishu: FeishuState
  restore: { mismatches: string[] } | null
  /** 发了新版本、页面上有稿子：点了先存草稿再刷新。 */
  update: (() => void) | null
  urlBusy: boolean
  switching: boolean
  pasteTargets: { label: string; url: string }[]
  /** 当前排法留不留这条链接（贴图只留公众号文章链接），导入框里只把留下的画成链接。 */
  keepsLink: (href: string) => boolean
  /** 公众号编辑器的载体、AI 校对、底部区域；FoodTalks 编辑器没有。 */
  mp: MpView | null
  /** FoodTalks 编辑器的文章信息、原创/转载、导入收起、拖尾；公众号编辑器没有。 */
  site: SiteView | null
  /** FoodTalks 网站编辑器手动贴稿时的 AI 校对状态（有发稿权限时开启）。 */
  ftCheck: CheckState | null
  /** 当前激活稿件的稳定编号（仅新导入/草稿恢复时变化，重排或改标题不变）。 */
  articleId: number
}

export interface EditorRefs {
  contentArea: HTMLElement
  previewScroll: HTMLElement
}

interface Committed {
  pack: RulePack
  templateId: string
  activeConfig: Json
  skipUpload: boolean | undefined
  ruleSource: string | null
}

/** FoodTalks 文章页的日期写法：2026-12-10。 */
function siteDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function previewDate(now = new Date()) {
  const hh = String(now.getHours()).padStart(2, '0')
  const mm = String(now.getMinutes()).padStart(2, '0')
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${hh}:${mm}`
}

function isThenable<T>(value: unknown): value is PromiseLike<T> {
  return !!value && typeof (value as PromiseLike<T>).then === 'function'
}

export function initialEditorState(): EditorState {
  return {
    phase: 'booting',
    bootError: '',
    fatal: '',
    chrome: null,
    account: null,
    accounts: [],
    variants: [],
    rule: { state: 'unresolved', message: '' },
    feishu: { capable: false, panel: null, selection: null },
    restore: null,
    update: null,
    urlBusy: false,
    switching: false,
    pasteTargets: [],
    keepsLink: () => true,
    mp: null,
    site: null,
    ftCheck: null,
    articleId: 0,
  }
}

export type EditorController = ReturnType<typeof createEditorController>

let jsZipLoading: Promise<{ loadAsync: (...args: unknown[]) => Promise<unknown> }> | null = null

function loadJSZip(): Promise<{ loadAsync: (...args: unknown[]) => Promise<unknown> }> {
  jsZipLoading ??= import('jszip')
    .then(mod => {
      const resolved = ((mod as { default?: unknown }).default ?? mod) as { loadAsync: (...args: unknown[]) => Promise<unknown> }
      win.JSZip = resolved
      return resolved
    })
    .catch(err => {
      jsZipLoading = null
      throw err
    })
  return jsZipLoading
}

const lazyJSZipProxy = {
  loadAsync: (...args: unknown[]) => loadJSZip().then(zip => zip.loadAsync(...args)),
}

export function createEditorController({
  channel,
  user,
  toast,
}: {
  channel: Channel
  user: CurrentUser
  toast: (message: string, type?: 'error' | 'warning' | 'success') => void
}) {
  const store: Store<EditorState> = createStore<EditorState>(initialEditorState())

  let disposed = false
  let k!: EditorKernel
  let engine: EngineApi | null = null
  let host!: EngineHost
  let pack!: RulePack
  let currentTemplateId = ''
  let activeRule!: ReturnType<EditorKernel['createActiveRule']>
  let fetchArticle: ReturnType<EditorKernel['createUrlImportHandler']> | null = null
  let feishu: FeishuImport | null = null
  let version: ReturnType<typeof createVersionRefreshController> | null = null
  let mp: MpEditor | null = null
  let site: SiteEditor | null = null
  let ftCheck: ArticleCheck | null = null
  let lastRawPaste = ''
  const isPublishJobPage = () => channel === 'ft' && new URLSearchParams(location.search).has('publish_job')
  /** 当前排版配置：编辑器每次排版经 host.engineConfig() 取，建 RenderContext（render-context.js）。 */
  let engineConfig: Json = {}
  let hydrationSeq = 0
  let switchGeneration = 0
  let fatalLock = false
  let committed: Committed | null = null
  const cleanups: (() => void)[] = []

  const listen = (name: string, fn: (event: Event) => void) => {
    window.addEventListener(name, fn)
    cleanups.push(() => window.removeEventListener(name, fn))
  }

  // ---- 规则 ----

  function setRule(state: string, error = '') {
    k.setRuleReadinessState(state)
    store.set({ rule: { state, message: k.ruleStatusMessage(state, error) } })
  }

  function loadConfig(): Json {
    const active = win._activeConfig
    return k.engineFlatConfig(pack.channel, active?.config || k.loadLocalRuleConfig(pack.id), active?.preset || { account_id: pack.id })
  }

  function syncWorkflowControls() {
    const config = loadConfig()
    host.set({ footerEnabled: config.footer_enabled === true })
    win._skipUpload = config.skip_upload === true
  }

  function syncEngineConfig(rerender: boolean): PreviewSync | Promise<PreviewSync> {
    const behavior = win._activeConfig?.behavior || {}
    // FoodTalks 把页脚库、本篇拖尾手改一起拼进去（engine-config.js siteEngineConfig）。
    engineConfig = site ? site.engineConfig({ flat: loadConfig(), behavior, prev: engineConfig }) : mp!.engineConfig({ flat: loadConfig(), behavior })
    if (!engine) return { status: 'unavailable' }
    return k.requestRulePreviewSync(engine, rerender)
  }

  function snapshotCommitted(): Committed {
    return {
      pack,
      templateId: currentTemplateId,
      activeConfig: win._activeConfig,
      skipUpload: win._skipUpload,
      ruleSource: activeRule.getSource(),
    }
  }

  function refreshRuleConsumers({ rerender = false }: { rerender?: boolean } = {}) {
    syncWorkflowControls()
    const previewSync = syncEngineConfig(rerender)
    const finalize = (result: PreviewSync) => {
      engine?.updateThemePreview(loadConfig())
      engine?.updateFooter(null)
      mp?.reloadMoreArticles()
      engine?.updateMoreArticles().catch(() => {})
      mp?.refreshBottom()
      // 当前账号已是最后提交的那个：规则保存、重新取规则也同步回滚快照；切换中的目标账号不算。
      if (committed && committed.pack.id === pack.id) committed = snapshotCommitted()
      return result
    }
    return isThenable<PreviewSync>(previewSync) ? Promise.resolve(previewSync).then(finalize) : finalize(previewSync)
  }

  function trackHydration<T>(promise: Promise<T>, accountID = pack.id) {
    const seq = ++hydrationSeq
    win._activeRuleReady = false
    setRule('loading')
    const tracked = promise.then(
      value => {
        if (seq === hydrationSeq && accountID === pack.id && !disposed) {
          const loaded = value as { source?: string; error?: string } | undefined
          win._activeRuleReady = true
          const state = loaded?.source === 'server' ? 'resolved' : 'stale-cache'
          setRule(state, loaded?.error)
          window.dispatchEvent(new CustomEvent(k.EDITOR_EVENTS.rulesReady, { detail: { accountId: accountID, state } }))
        }
        return value
      },
      (error: Error) => {
        if (seq === hydrationSeq && accountID === pack.id && !disposed) {
          win._activeRuleReady = true
          setRule('failed', error?.message)
          window.dispatchEvent(new CustomEvent(k.EDITOR_EVENTS.rulesReady, { detail: { accountId: accountID, state: 'failed', failed: true } }))
        }
        throw error
      },
    )
    win._activeRuleReadyPromise = tracked.catch(() => null)
    return tracked
  }

  function hydrateCurrent() {
    const accountID = pack.id
    const generation = switchGeneration
    return trackHydration(activeRule.hydrate(accountID), accountID).then(() => {
      if (generation !== switchGeneration || pack.id !== accountID) return
      committed = snapshotCommitted()
    })
  }

  // ---- 模板 ----

  // templateId 是账号的模板；实际装哪个由载体定（贴图载体固定装 sticker）。
  async function loadTemplate(templateId: string, opts: { rerender?: boolean; stale?: () => boolean } = {}): Promise<boolean> {
    const effective = mp ? mp.templateFor(templateId) : templateId
    const template: Template = await k.importTemplate(effective)
    if (opts.stale?.() || disposed) return false
    // 加载期间载体又切了：按最新的载体重来，不把旧载体的模板写进引擎。
    if (mp && mp.templateFor(templateId) !== effective) return loadTemplate(templateId, opts)
    store.set({ keepsLink: href => !template.keepsLink || template.keepsLink(href) })
    syncEngineConfig(false)
    if (engine) {
      const switching = engine.switchTemplate(template, { rerender: opts.rerender === true })
      // switchTemplate 在第一个 await 前已把模板写进引擎：同步记下实际态，后面的切换看得见过期任务做过的模板变更。
      currentTemplateId = templateId
      await switching
    } else {
      engine = k.initApp(template, host)
      currentTemplateId = templateId
    }
    return !opts.stale?.()
  }

  // ---- 账号 ----

  function accountPath(target: RulePack) {
    return k.buildPath(target.channel, target.id).slice(BASE.length)
  }

  function commitAccountChrome(target: RulePack) {
    const packs = k.listRulePacks()
    store.set({ account: target, accounts: buildAccountGroups(packs, target.id), variants: accountVariantsFor(packs, target) })
    mp?.reloadMoreArticles()
    mp?.refreshBottom()
  }

  // 地址栏写成当前账号的编辑器地址（/mp/<账号>），去掉旧的 ?account=。
  function canonicalizeURL() {
    const url = new URL(location.href)
    url.pathname = BASE + accountPath(pack)
    setAccountParam(url, null)
    if (url.href !== location.href) history.replaceState(null, '', url)
  }

  function persistAccountSelection() {
    try {
      localStorage.setItem(ACCOUNT_STORAGE_KEY, pack.id)
    } catch {
      // 记不下来就下次按地址
    }
    canonicalizeURL()
  }

  async function switchAccount(accountID: string) {
    if (fatalLock) throw new Error('账号状态恢复失败，当前页面不可继续编辑，请刷新后重试')
    const nextPack = k.getRulePack(accountID)
    if (nextPack.id === pack.id) return
    const generation = ++switchGeneration
    fetchArticle?.invalidate()
    feishu?.invalidate()
    engine?.invalidatePendingWork()
    const rollback = committed ?? snapshotCommitted()
    if (nextPack.channel !== rollback.pack.channel) {
      // 换到另一个编辑器：先把这篇存成草稿（回来接着用；自动转载审改页不写手动草稿），再让在途的取规则因账号不匹配作废。
      if (!isPublishJobPage()) k.captureChannel(channel)
      pack = nextPack
      win._activeRulePack = nextPack
      try {
        localStorage.setItem(ACCOUNT_STORAGE_KEY, nextPack.id)
      } catch {
        // 记不下来就按地址
      }
      navigate(accountPath(nextPack))
      return
    }
    const stale = () => generation !== switchGeneration || pack.id !== nextPack.id
    // 取规则期间先让内核读到目标账号；地址、头像、菜单只在整条链路成功后才提交，任何一步失败都回滚。
    pack = nextPack
    win._activeRulePack = nextPack
    store.set({ switching: true })
    const switching = (async () => {
      if (nextPack.templateId !== currentTemplateId) {
        const applied = await loadTemplate(nextPack.templateId, { rerender: false, stale })
        if (!applied || stale()) return { accountID: nextPack.id, stale: true }
      }
      if (stale()) return { accountID: nextPack.id, stale: true }
      const adopted = await activeRule.hydrate(nextPack.id, { rerender: true })
      if (stale() || adopted.stale) return { ...adopted, stale: true }
      if (adopted.previewSync && !k.rulePreviewCommitted(adopted.previewSync)) {
        throw new Error('目标账号规则已加载，但当前文章预览未能提交；账号切换已回滚，请重试')
      }
      persistAccountSelection()
      commitAccountChrome(nextPack)
      committed = snapshotCommitted()
      return adopted
    })()
    try {
      return await trackHydration(switching, nextPack.id)
    } catch (error) {
      if (generation === switchGeneration) await rollbackAccount(rollback, generation, error as Error)
      throw error
    } finally {
      if (generation === switchGeneration) store.set({ switching: false })
    }
  }

  async function rollbackAccount(rollback: Committed, generation: number, cause: Error) {
    pack = rollback.pack
    win._activeRulePack = rollback.pack
    win._activeConfig = rollback.activeConfig
    win._skipUpload = rollback.skipUpload
    engine?.invalidatePendingWork()
    if (rollback.ruleSource != null) activeRule.setSource(rollback.ruleSource)
    // 无条件重装已提交的模板：上一个过期切换可能已改了引擎，却没来得及记下 currentTemplateId。
    const rollbackStale = () => generation !== switchGeneration || pack.id !== rollback.pack.id
    let templateError: Error | null = null
    try {
      const restored = await loadTemplate(rollback.templateId, { rerender: false, stale: rollbackStale })
      if (!restored && !rollbackStale()) templateError = new Error('原模板未能恢复')
    } catch (error) {
      templateError = error as Error
    }
    if (rollbackStale()) return
    if (templateError) {
      // 引擎里实际是哪个模板已说不清：再刷新规则只会造出「规则 A + 模板 B」的混合态。锁住页面，回到原账号重新打开。
      fatalLock = true
      store.set({ fatal: `${cause.message || '账号切换失败'}；原账号模板回滚失败，正在重新打开原账号` })
      location.href = BASE + accountPath(rollback.pack)
      throw new Error(`${cause.message || '账号切换失败'}；原账号模板回滚失败，已强制重新加载，当前页面不可继续编辑`)
    }
    let preview: PreviewSync = { status: 'not-requested' }
    try {
      preview = await Promise.resolve(refreshRuleConsumers({ rerender: true }))
    } catch (error) {
      preview = { status: 'failed', error: String((error as Error)?.message || error) }
    }
    commitAccountChrome(rollback.pack)
    if (!k.rulePreviewCommitted(preview)) {
      throw new Error(`${cause.message || '账号切换失败'}；原账号已回滚，但当前预览恢复失败，请重新导入文章`)
    }
    setRule(rollback.ruleSource === 'server' ? 'resolved' : 'stale-cache')
  }

  // ---- 导入 ----

  function setInput(text: string, links: ImportLink[]) {
    host.set({ input: { text, links } })
  }

  function importText(text: string, { links = [] }: { links?: ImportLink[] } = {}) {
    win._currentArticleUrl = ''
    site?.beforeImportText()
    void engine?.handleText(text, { source: 'clipboard', links })
  }

  function submit(value: string, links: ImportLink[] = []) {
    if (!engine || !fetchArticle) return false
    const text = value.trim()
    if (!text || text.startsWith('@')) return false
    lastRawPaste = text.slice(0, 65536)
    setInput(text, links)
    return k.submitImportValue(text, {
      tryImportValue: (v: string) => feishu?.importValue(v) === true,
      fetchArticle: (v: string) => fetchArticle?.(v),
      importText,
      links,
    })
  }

  function clearRenderedImport() {
    lastRawPaste = ''
    fetchArticle?.invalidate()
    k.clearCurrentChannel()
    engine?.clearArticle()
    site?.importCleared()
  }

  function onProgress(snapshot: ProgressSnapshot) {
    if (snapshot.cancelled) return
    host.set({ progress: { visible: true, percent: snapshot.percent, known: snapshot.determinate, text: snapshot.status, complete: snapshot.committed } })
  }

  // ---- 启动 ----

  async function start(refs: EditorRefs) {
    try {
      // JSZip 延后到首次解包 Word 时动态加载，不拖慢只贴链接/纯文字的首屏；同时保留 JSZip.loadAsync 接口兼容。
      if (!win.JSZip) win.JSZip = lazyJSZipProxy
      // 预览用的样式表都在内核这边，和复制读的是同一份（哪几张见 editorStyles）。
      const [loaded] = await Promise.all([loadEditorKernel(), ...editorStyles(channel).map(path => kernelStyle(path))])
      k = loaded
      const build = await buildInfo()
      if (disposed) return
      win.__APP_BUILD_INFO = { ...build.info, asset_version: build.buildId }
      stripBuildVersionFromLocation(k.stripBuildVersionSearch)

      host = {
        contentArea: refs.contentArea,
        previewScroll: refs.previewScroll,
        get: () => store.get().chrome!,
        set: patch => {
          // FoodTalks 标题人手改过就留人改的（引擎重排、换账号都不冲掉）。
          const next = site && typeof patch.title === 'string' ? { ...patch, title: site.hostTitle(patch.title) } : patch
          store.set(s => ({ chrome: { ...s.chrome!, ...next } }))
        },
        engineConfig: () => engineConfig,
      }
      store.set({
        chrome: { ...k.initialChromeState(), date: channel === 'ft' ? siteDate() : previewDate() },
        pasteTargets: pasteTargetsForChannel(channel),
      })
      setRule('unresolved')

      const initialID = resolveInitialRulePackID({ k, locationLike: location, storage: localStorage, useChannelDefaultPath: channel === 'ft' })
      pack = k.getRulePack(initialID)
      // 老地址 /site.html 带不出账号、本机记的又是公众号账号：用 FoodTalks 默认账号，不跳去公众号编辑器（红线 21）。
      if (channel === 'ft' && pack.channel !== 'ft') pack = k.getRulePackByPath(BASE + 'ft/')
      const ownPath = foreignChannelEditorPath(k, pack, channel)
      if (ownPath) {
        navigate(ownPath.slice(BASE.length), { replace: true })
        return
      }
      win._activeRulePack = pack
      canonicalizeURL()
      currentTemplateId = pack.templateId
      if (channel === 'ft') {
        site = createSiteEditor({
          k,
          pack: () => pack,
          engine: () => engine,
          activeConfig: () => win._activeConfig,
          ruleReady: () => win._activeRuleReady === true,
          currentUrl: () => win._currentArticleUrl || '',
          storage: localStorage,
          setChromeTitle: title => host.set({ title }),
          sync: rerender => void syncEngineConfig(rerender),
          onChange: view => store.set({ site: view }),
        })
      }
      if (channel === 'mp') {
        mp = createMpEditor({
          k,
          pack: () => pack,
          engine: () => engine,
          host: () => host,
          storage: localStorage,
          reloadTemplate: stale => loadTemplate(pack.templateId, { rerender: true, stale }),
          onChange: view => store.set({ mp: view }),
        })
      }

      activeRule = k.createActiveRule({
        getPack: () => pack,
        ruleModule: k.ruleModule,
        refreshRuleConsumers,
        ...(mp ? { fallbackTransform: mpRuleFallback } : {}),
        initialSource: 'local',
      })
      const initialPreset = activeRule.localActiveRulePreset(pack.id)
      k.applyActiveRuleConfig(initialPreset.config, initialPreset)
      commitAccountChrome(pack)
      mp?.openCarrier()

      committed = snapshotCommitted()
      await loadTemplate(currentTemplateId)
      if (disposed) return
      committed = snapshotCommitted()
      hydrateCurrent().catch(error => console.warn('[rules] active hydrate failed', error))

      wireImport()
      wireSession()
      wireVersion(build.rawBuildId, build.isDev)
      cleanups.push(onRulesChanged(() => {
        if (!disposed) hydrateCurrent().catch(error => console.warn('[rules] rehydrate failed', error))
      }))

      if (!isPublishJobPage()) {
        await k.restoreCurrentChannel()
        if (disposed) return
      }
      syncWorkflowControls()
      store.set({ phase: 'ready' })

      // 智能体排的那一篇（?agent=<编号>）：按智能体交来的同一份输入导入，和人自己粘贴、上传一样（红线 51）。
      if (!isPublishJobPage()) {
        void k.runAgentHandoff({
          submit: (value: string) => submit(value),
          importText,
          uploadFile: (file: File) => engine?.uploadFiles([file]),
          ensureArticle: () => mp?.selectCarrier('article'),
          showError: (message: string) => host.set({ error: message }),
        })
      }
    } catch (error) {
      if (disposed) return
      console.error('[editor] boot failed', error)
      store.set({ phase: 'failed', bootError: (error as Error)?.message || '编辑器没打开' })
    }
  }

  function wireImport() {
    fetchArticle = k.createUrlImportHandler({
      fetchImpl: k.authFetch,
      handleBlocks: (payload: Json, opts: Json) => engine?.handleBlocks(payload, opts),
      handleFile: (file: File, opts: Json) => engine?.handleFile(file, opts),
      getAccountID: () => pack.id,
      importText: (text: string) => importText(text),
      onArticleIntent: () => {
        feishu?.invalidate()
        engine?.invalidatePendingWork()
      },
      onArticleUrl: (url: string, info: Json) => {
        win._currentArticleUrl = url
        site?.articleUrl(url, info)
      },
      onBusy: (busy: boolean) => store.set({ urlBusy: busy }),
      onError: (message: string) => host.set({ error: message }),
      // FoodTalks：抓不到时说人话；链接导入的稿开头导语拿去当摘要。
      ...(site ? { errorMessage: foodTalksFetchErrorMessage, onBlocks: (blocks: Json) => site?.articleBlocks(blocks) } : {}),
    })
    listen(k.EDITOR_EVENTS.inputStarted, event => {
      if ((event as CustomEvent).detail?.origin === 'url-import') return
      fetchArticle?.invalidate()
    })
    const syncArticleId = (session?: Json) => {
      const id = Number(session?.articleId || engine?.getArticleSession()?.articleId || 0)
      if (id > 0 && store.get().articleId !== id) store.set({ articleId: id })
    }
    listen(k.EDITOR_EVENTS.sessionActivated, event => syncArticleId((event as CustomEvent).detail?.session))
    listen(k.EDITOR_EVENTS.restored, () => syncArticleId())
    listen(k.EDITOR_EVENTS.textReady, () => syncArticleId())
    listen(k.EDITOR_EVENTS.cleared, () => {
      if (store.get().articleId !== 0) store.set({ articleId: 0 })
    })
    if (site) wireSite(site)

    feishu = k.createFeishuDocumentImport({
      user,
      fetchImpl: k.authFetch,
      getAccountID: () => pack.id,
      handleFile: (file: File, opts: Json) => engine?.handleFile(file, opts),
      createProgressTracker: () => k.createFeishuImportProgressTracker({ onChange: onProgress }),
      onArticleIntent: () => {
        fetchArticle?.invalidate()
        engine?.invalidatePendingWork()
      },
      onImported: () => setInput('', []),
      onProgressHidden: () => host.set({ progress: { ...host.get().progress, visible: false, known: true } }),
      onChange: (state: FeishuState) => store.set({ feishu: state }),
    })
    store.set({ feishu: feishu.state() })
    cleanups.push(() => feishu?.destroy())
    mp?.wire({ listen, cleanups, titleEl: refsTitle })
    if (channel === 'ft' && user.capabilities.foodtalks_publish && !isPublishJobPage()) {
      ftCheck = k.createArticleCheck({
        getTitleEl: refsTitle,
        getContentEl: () => host.contentArea,
        getSession: () => engine?.getArticleSession(),
        setTextFixes: (fixes: Json) => engine?.setTextFixes(fixes),
        onChange: (next: CheckState | null) => store.set({ ftCheck: next }),
      })
      cleanups.push(() => ftCheck?.destroy())
    }
  }

  // FoodTalks：每篇新稿重置文章信息、原创/转载，清掉上一篇的拖尾换图；规则就绪了拖尾面板才能改。
  function wireSite(editor: SiteEditor) {
    listen(k.EDITOR_EVENTS.inputStarted, event => editor.inputStarted((event as CustomEvent).detail))
    listen(k.EDITOR_EVENTS.sessionActivated, event => editor.sessionActivated((event as CustomEvent).detail?.session))
    // 草稿放回来：整篇稿走 restored，只有正文的稿（粘贴的文字）走 text-ready，两种都带快照。
    const restored = (event: Event) => {
      const snapshot = (event as CustomEvent).detail?.snapshot
      if (snapshot) editor.restored(snapshot)
    }
    listen(k.EDITOR_EVENTS.restored, restored)
    listen(k.EDITOR_EVENTS.textReady, restored)
    listen(k.EDITOR_EVENTS.rulesReady, () => editor.rulesReady())
  }

  // 预览标题节点（校对要在标题里找错字）：页面画在内容区旁边，带 data-preview-title。
  function refsTitle(): HTMLElement | null {
    return host.previewScroll.querySelector('[data-preview-title]')
  }

  function wireSession() {
    k.connectSessionRestore({
      // FoodTalks 手填的文章信息不在引擎里，跟着草稿一起存（restored 里取回）；
      // 自动转载单（?publish_job=<id>）的内容由服务端持久化，绝不写入手动编辑器的本地草稿存储。
      capture: () => {
        if (isPublishJobPage()) return null
        const snapshot = engine!.captureSnapshot()
        return snapshot && site ? { ...snapshot, host_state: { site: site.draftState() } } : snapshot
      },
      restore: snapshot => engine!.restoreSnapshot(snapshot),
      rerender: opts => engine!.rerender(opts),
      onNotice: notice => store.set({ restore: notice }),
    })
    k.bindChannelSwitcher()
  }

  function wireVersion(currentBuildId: string, isDevBuild: boolean) {
    version = createVersionRefreshController({
      currentBuildId,
      isDevBuild,
      loadVersionInfo,
      hasUnsavedWork: () => !!engine?.hasUnsavedWork(),
      onUpdate: (refreshNow: () => void) => store.set({ update: refreshNow }),
      persistDraft: () => {
        if (!isPublishJobPage()) k.captureChannel(channel)
      },
    })
    version.start()
    cleanups.push(() => version?.stop())
  }

  function dispose() {
    if (disposed) return
    disposed = true
    // 离开编辑器（去后台、换到另一个编辑器）：账号还是本编辑器的，就把这篇存成草稿，回来接着用。
    if (engine && pack && pack.channel === channel && !isPublishJobPage()) k.captureChannel(channel)
    fetchArticle?.invalidate()
    cleanups.splice(0).forEach(fn => fn())
    engine?.destroy()
    engine = null
  }

  return {
    store,
    start,
    dispose,
    // 导入框
    /** 框里哪几段画成链接（与排版挂链接同一个认法，当前排法不留的画成普通字）。 */
    linkSegments: (text: string, links: ImportLink[]) => k.linkSegments(text, links, store.get().keepsLink),
    /** 公众号账号头像：微信绿标。 */
    wechatIconPath: () => WECHAT_MP_PATH,
    input(text: string) {
      const links = text.trim() ? host.get().input.links : []
      setInput(text, links)
      feishu?.input(text)
      if (!text.trim()) clearRenderedImport()
    },
    paste(current: string, start: number, end: number, data: DataTransfer): boolean {
      const pasted = clipboardImport(k, data)
      if (!pasted.text) return false
      const next = valueAfterPaste(current, start, end, pasted.text)
      const links = linksAfterPaste(next, pasted.text, host.get().input.links, pasted.links)
      setInput(next, links)
      feishu?.input(next)
      submit(next, links)
      return true
    },
    /** 页面别处粘贴（焦点不在输入框里）：整框换成这段并提交。 */
    pasteAnywhere(data: DataTransfer): boolean {
      const pasted = clipboardImport(k, data)
      const text = pasted.text.trim()
      if (!text || text.startsWith('@')) return false
      setInput(text, pasted.links)
      submit(text, pasted.links)
      return true
    },
    submit: () => submit(host.get().input.text, host.get().input.links),
    uploadFiles: (files: File[]) => void engine?.uploadFiles(files),
    /** 只收起导入框下面那张文件卡，预览不动。 */
    removeFile() {
      host.set({ file: null })
      site?.importCleared()
    },
    clear: clearRenderedImport,
    // 飞书云文档
    openFeishu() {
      const fill = feishu?.openSearch(host.get().input.text)
      if (fill != null) {
        setInput(fill, [])
        feishu?.input(fill)
      }
    },
    feishuKey: (key: string) => feishu?.keydown(key) === true,
    feishuHighlight: (index: number) => feishu?.highlight(index),
    feishuChoose: (index: number) => feishu?.choose(index),
    feishuClose: () => feishu?.close(),
    feishuCancel: () => feishu?.cancelSelection(host.get().input.text),
    // 账号
    switchAccount(id: string) {
      switchAccount(id).catch(error => toast((error as Error).message || '账号切换没成功，请再试一次'))
    },
    retryRules: () => hydrateCurrent().catch(error => console.warn('[rules] retry failed', error)),
    // 复制
    copy: () => void engine?.copyContent(),
    retryUpload: () => void engine?.retryUpload(),
    /** 公众号编辑器的载体、AI 校对、底部区域、更多文章；FoodTalks 编辑器是 null。 */
    mp: () => mp,
    /** FoodTalks 编辑器的文章信息、原创/转载、拖尾；公众号编辑器是 null。 */
    site: () => site,
    /** FoodTalks 编辑器的 AI 校对操作（手动贴链接且有发稿权限时可用）。 */
    ftCheckActions: () =>
      ftCheck
        ? {
            retry: () => ftCheck?.retry(),
            fixAll: () => ftCheck?.fixAll(),
            fix: (i: number) => ftCheck?.fix(i),
            undo: (i: number) => ftCheck?.undo(i),
            show: (kind: 'fixes' | 'issues' | 'notes', i: number) => ftCheck?.show(kind, i),
            setNotesOpen: (open: boolean) => ftCheck?.setNotesOpen(open),
          }
        : null,
    /** 读取当前导入会话（供 FoodTalks 发稿态读封面、摘要、来源等）。 */
    articleSession: () => engine?.getArticleSession() ?? null,
    /** 当前导入链接（无链接为空）。 */
    currentArticleUrl: () => String(win._currentArticleUrl || ''),
    /** 最近一次手动粘贴或提交的原始文本/链接（供 Shift Left 反馈自动附带复现上下文）。 */
    lastRawPaste: () => lastRawPaste,
    /** 载入自动转载定稿到预览区（不碰引擎草稿，直接展示可编辑的 FoodTalks 成稿）。 */
    openReprintView(title: string) {
      host.set({ view: 'article', bodyOnly: false, title, error: '', status: '' })
    },
    /** 复制任意指定 HTML 或实时正文容器为富文本（含原地轻编辑改动与自动转载定稿）；传节点时直接读纯文字，不再重建整篇 DOM。 */
    async copyRichHtml(source: string | HTMLElement): Promise<boolean> {
      const html = typeof source === 'string' ? source : source.innerHTML
      try {
        if (navigator.clipboard && typeof ClipboardItem !== 'undefined') {
          let plain = ''
          if (typeof source === 'string') {
            const tmp = document.createElement('div')
            tmp.innerHTML = html
            plain = tmp.innerText || tmp.textContent || ''
          } else {
            plain = source.innerText || source.textContent || ''
          }
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/html': new Blob([html], { type: 'text/html' }),
              'text/plain': new Blob([plain], { type: 'text/plain' }),
            }),
          ])
          return true
        }
      } catch {
        // 降级到 copyText
      }
      return k.copyText(html)
    },
    /** 复制一段纯文字（FoodTalks 预览的分享链接），和复制 HTML 源码同一个办法。 */
    copyText: (text: string) => k.copyText(text),
    // 草稿
    restorePending: (useCurrentRules: boolean) => void k.restorePending(useCurrentRules),
    dismissRestore: () => store.set({ restore: null }),
  }
}
