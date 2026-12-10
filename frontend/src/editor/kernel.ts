import { kernel } from '../lib/kernel'

// 编辑器用到的排版内核（public/js）：导入、排版、复制、规则、草稿、飞书导入、校对都在内核，
// 这里一次取齐、补上类型，控制层（controller.ts）把它们接到页面状态上。

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any

export type Channel = 'mp' | 'ft'

export interface RulePack {
  id: string
  channel: Channel
  templateId: string
  accountName: string
  previewAccountName?: string
  behaviorAccountName?: string
  avatarUrl?: string
  location?: string
}

export interface AccountGroup {
  channel: Channel
  label: string
  items: { id: string; name: string; avatarUrl: string; active: boolean }[]
}

export interface ProgressState {
  visible: boolean
  percent: number
  /** 飞书导入还没拿到任何分母时是 false；引擎自己报的进度都有数，不写这项。 */
  known?: boolean
  text: string
  complete: boolean
}

export type CopyTone = 'idle' | 'success' | 'warning' | 'danger' | 'pending'

/** 引擎改的那部分界面状态（engine.js initialChromeState）。 */
export interface ChromeState {
  view: 'empty' | 'article'
  bodyOnly: boolean
  title: string
  date: string
  status: string
  error: string
  processing: boolean
  progress: ProgressState
  file: { name: string; size: number; ext: string } | null
  retry: { visible: boolean; busy: boolean }
  copy: { tone: CopyTone; label: string; missing: number; at: number }
  copying: boolean
  input: { text: string; links: ImportLink[] }
  footerEnabled: boolean
  formats: string[]
  templateId: string
}

export interface ImportLink {
  text: string
  href: string
}

export interface EngineHost {
  contentArea: HTMLElement
  previewScroll: HTMLElement
  get(): ChromeState
  set(patch: Partial<ChromeState>): void
}

export interface PreviewSync {
  status: string
  error?: string
}

export interface EngineApi {
  handleText(text: string, opts?: { source?: string; links?: ImportLink[] }): Promise<boolean> | boolean
  handleBlocks(blocks: Json, opts?: Json): Promise<boolean>
  handleFile(file: File, opts?: Json): Promise<boolean>
  uploadFiles(files: File[]): Promise<boolean>
  rerender(opts?: Json): Promise<boolean>
  rerenderWithStatus(opts?: Json): Promise<PreviewSync>
  switchTemplate(template: Json, opts?: { rerender?: boolean }): Promise<unknown>
  setFooterVisibilityOverride(override: Json): Promise<unknown> | unknown
  setArticleArtifactOverride(override: Json): unknown
  setArticleFooterProfileOverride(value: Json): unknown
  setArticleStrategy(strategy: string, opts?: Json): unknown
  setArticleRepost(isRepost: boolean): unknown
  setTextFixes(fixes: Json): unknown
  updateThemePreview(config: Json): void
  getArticleSession(): Json
  invalidatePendingWork(): void
  updateFooter(html: string | null): unknown
  updateMoreArticles(cards?: Json): Promise<boolean>
  getArticleImageSrcs(): string[]
  copyContent(): Promise<unknown>
  copyHTMLSource(): Promise<unknown>
  retryUpload(): Promise<unknown>
  clearArticle(): void
  hasUnsavedWork(): boolean
  captureSnapshot(): Json
  restoreSnapshot(snapshot: Json): boolean
  destroy(): void
}

export interface Template {
  id: string
  formats: string[]
  keepsLink?: (href: string) => boolean
}

export interface FeishuDocument {
  title: string
  url?: string
  owner_name?: string
  modified_label?: string
  doc_type?: string
}

export type FeishuPanel =
  | { kind: 'message'; title: string; detail: string; tone: string }
  | { kind: 'results'; query: string; documents: FeishuDocument[]; activeIndex: number }
  | { kind: 'login'; title: string; detail: string; linkText: string; href: string }

export interface FeishuState {
  capable: boolean
  panel: FeishuPanel | null
  selection: { title: string; status: string } | null
}

export interface FeishuImport {
  state(): FeishuState
  input(value: string): void
  openSearch(currentValue: string): string | null
  keydown(key: string): boolean
  highlight(index: number): void
  choose(index: number): void
  close(): void
  cancelSelection(currentValue: string): void
  importValue(value: string): boolean
  invalidate(): void
  destroy(): void
}

export interface ProgressSnapshot {
  percent: number
  /** 有没有一步报过真实分母；没有时不显示百分比（红线 2：不确定态藏百分比）。 */
  determinate: boolean
  status: string
  visible: boolean
  cancelled: boolean
  committed: boolean
}

export interface CheckFix {
  wrong: string
  correct: string
  evidence: string
  spot: { start: number; end: number } | null
  done: boolean
  fixable: boolean
}

export interface CheckIssue {
  reason: string
  evidence: string
  block: boolean
}

export interface CheckState {
  status: 'checking' | 'verifying' | 'done' | 'failed'
  error: string
  busy: boolean
  fixes: CheckFix[]
  issues: CheckIssue[]
  notes: CheckIssue[]
  openCount: number
}

export interface ArticleCheck {
  state(): CheckState | null
  retry(): void
  fixAll(): void
  fix(index: number): void
  undo(index: number): void
  show(kind: 'fixes' | 'issues' | 'notes', index: number): void
  setNotesOpen(open: boolean): void
  destroy(): void
}

export interface FooterPanelRow {
  kind: 'artifact' | 'block'
  id: string
  label: string
  checked: boolean
  /** 和规则默认不一样（本篇例外）。 */
  exception: boolean
  moreArticles?: boolean
}

/** 左栏「底部区域」此刻该显示的全部内容（blocks/footer-panel.js footerPanelView）。 */
export interface FooterPanelView {
  visible: boolean
  footer: { enabled: boolean } | null
  rules: { value: string; options: { value: string; label: string; hint: string }[] } | null
  rows: FooterPanelRow[]
  offNote: boolean
  images: { id: string; label: string; fields: { key: string; value: string; default: string; thumb: string }[] }[]
  assets: { id: string; label: string; thumb: string }[]
  _ctx: Json
}

export interface Crop {
  x: number
  y: number
  scale: number
}

export interface MoreArticleCardView {
  key: string
  index: number
  url: string
  status: { text: string; tone: 'loading' | 'success' | 'error' } | null
  thumb: { kind: 'loading' | 'empty' | 'image' | 'none' | 'failed'; url: string }
  canCrop: boolean
}

export interface MoreArticlesEditor {
  subscribe(fn: () => void): () => void
  view(): MoreArticleCardView[]
  reload(): void
  add(): void
  remove(key: string): void
  move(key: string, toIndex: number): void
  reset(): void
  setUrl(key: string, value: string): void
  fetchNow(key: string, opts?: { quiet?: boolean }): unknown
  coverSources(key: string): Promise<{ src: string; thumb: string }[] | null>
  applyCoverUrl(key: string, url: string): unknown
  applyCoverFile(key: string, file: File): unknown
  cropTarget(key: string): { src: string; title: string; crop: Crop } | null
  setCrop(key: string, crop: Crop): void
  destroy(): void
}

export interface TitleOverlay {
  lines: string[]
  fontSize: number
  lineHeight: number
  x: number
  y: number
  maxWidth: number
  fontFamily: string
  fontWeight: number | string
  fill: string
  overlayAlpha: number
}

export interface EditorKernel {
  // engine.js
  initApp(template: Template, host: EngineHost): EngineApi
  initialChromeState(): ChromeState
  setActiveConfig(config: Json): void
  getActiveConfig(): Json
  // engine-config.js
  mpEngineConfig(args: { flat: Json; behavior: Json }): Json
  siteEngineConfig(args: Json): Json
  ruleModulesOf(activeConfig: Json): Json
  // rule-presets.js（整个模块交给 active-rule.js）
  loadLocalRuleConfig(accountID: string): Json
  saveLocalRuleConfig(config: Json, accountID: string): void
  applyActiveRuleConfig(config: Json, preset: Json): void
  engineFlatConfig(channel: Channel, config: Json, identity: Json): Json
  // rule-packs
  getRulePack(id?: string): RulePack
  getRulePackByPath(pathname: string): RulePack
  listRulePacks(): RulePack[]
  parsePath(pathname: string): { channel: Channel; packId: string } | null
  buildPath(channel: Channel, packId: string): string
  // rule-preview-sync.js / rule-readiness.js / active-rule.js
  requestRulePreviewSync(engine: EngineApi, rerender: boolean): PreviewSync | Promise<PreviewSync>
  rulePreviewCommitted(result: PreviewSync | null | undefined): boolean
  setRuleReadinessState(state: string): string
  ruleStatusMessage(state: string, error?: string): string
  createActiveRule(args: {
    getPack: () => RulePack
    ruleModule: Json
    refreshRuleConsumers: (opts: { rerender?: boolean }) => unknown
    fallbackTransform?: (config: Json, preset: Json) => Json
    afterHydrate?: ((pack: RulePack) => unknown) | null
    initialSource?: string
  }): {
    hydrate(accountID?: string, opts?: { rerender?: boolean }): Promise<{ source: string; error?: string; stale: boolean; previewSync?: PreviewSync }>
    cacheServerRuleFallback(config: Json, preset: Json, accountID?: string): void
    localActiveRulePreset(accountID: string): Json
    getSource(): string
    setSource(source: string): void
  }
  // carrier.js
  createCarrier(args: { storage: Storage; onChange: (opts: { stale: () => boolean }) => Promise<boolean>; onValue: (value: string) => void }): {
    readonly value: string
    templateFor(accountTemplateId: string): string
    select(next: string): Promise<string>
  }
  CARRIER_OPTIONS: { value: string; label: string }[]
  // editor-shell.js
  DEFAULT_ACCOUNT_STORAGE_KEY: string
  resolveInitialRulePackID(args: Json): string
  foreignChannelEditorPath(pack: RulePack, pageChannel: Channel, urlModule: Json): string
  createUrlImportHandler(args: Json): ((value: string) => Promise<unknown>) & { invalidate(): void }
  clipboardImport(data: DataTransfer): { text: string; links: ImportLink[] }
  valueAfterPaste(current: string, start: number, end: number, pasted: string): string
  linksAfterPaste(next: string, pasted: string, previous: ImportLink[], pastedLinks: ImportLink[]): ImportLink[]
  submitImportValue(value: string, args: Json): boolean
  pasteTargetsForChannel(channel: Channel): { label: string; url: string }[]
  // account-menu.js
  buildAccountGroups(packs: RulePack[], activeId: string): AccountGroup[]
  /** 公众号渠道账号头像用的微信绿标（1024 见方的 path）。 */
  WECHAT_MP_PATH: string
  // session-restore.js
  connectSessionRestore(args: { capture: () => Json; restore: (snap: Json) => boolean; rerender: (opts: Json) => unknown; onNotice: (notice: { mismatches: string[] } | null) => void }): void
  restoreCurrentChannel(): Promise<boolean>
  bindChannelSwitcher(): void
  clearCurrentChannel(): boolean
  captureChannel(channel: Channel): unknown
  restorePending(useCurrentRules: boolean): Promise<boolean>
  // version-refresh.js
  createVersionRefreshController(args: Json): { checkNow(): Promise<string>; start(): unknown; stop(): void }
  stripBuildVersionFromLocation(): void
  // feishu-doc-import.js
  createFeishuDocumentImport(args: Json): FeishuImport
  createFeishuImportProgressTracker(args: { onChange: (snap: ProgressSnapshot) => void }): Json
  // article-check.js
  createArticleCheck(args: Json): ArticleCheck
  // agent-handoff.js
  runAgentHandoff(args: Json): Promise<string>
  // import-links.js
  linkSegments(text: string, links: ImportLink[], keepsLink?: (href: string) => boolean): { text: string; href?: string }[]
  // auth-session.js
  authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  // blocks/footer-panel.js
  loadBlockOverride(accountId: string): Json
  saveBlockOverride(accountId: string, override: Json): void
  migrateBlockOverride(module: Json, override: Json): Json
  footerPanelView(args: Json): FooterPanelView
  withFooterEnabled(view: FooterPanelView, checked: boolean): Json
  withBlockEnabled(view: FooterPanelView, id: string, checked: boolean): Json
  withArtifactEnabled(view: FooterPanelView, id: string, checked: boolean): Json
  withImageField(override: Json, blockId: string, key: string, value: string, isDefault: boolean): Json
  // FoodTalks 拖尾：site-footer-state.js、blocks/block-merge.js、blocks/asset-picker.js、site-base.js、editor-shell.js
  readFooterPanelState(args: { storage: Storage; accountId: string; footerLib: Json }): Json
  saveFooterPanelState(args: { storage: Storage; accountId: string; footerLib: Json; enabled: boolean; segments: Json; order: string[]; fields: Json }): void
  activeFooterPreset(footerLib: Json): Json
  pickActivePreset(module: Json, presetId?: string): Json
  resolveAssetThumb(value: string, assetLibrary: Json, scope?: string): string
  siteURL(ref: string): string
  extractSiteSummary(blocks: Json, opts?: { consume?: boolean; maxLen?: number }): string
  foodTalksFetchErrorMessage(error: Json): string
  // more-articles-editor.js
  createMoreArticlesEditor(args: { pushPreview: (cards: Json) => unknown; getArticleImageSrcs: () => string[] }): MoreArticlesEditor
  cropTitleOverlay(title: string, stageWidth: number): TitleOverlay
  /** rule-presets.js 整个模块，交给 active-rule.js。 */
  ruleModule: Json
  urlModule: Json
  importTemplate(id: string): Promise<Template>
}

const MODULES = [
  'engine.js',
  'engine-config.js',
  'rule-presets.js',
  'rule-packs/registry.js',
  'rule-packs/url.js',
  'rule-preview-sync.js',
  'rule-readiness.js',
  'active-rule.js',
  'carrier.js',
  'editor-shell.js',
  'account-menu.js',
  'session-restore.js',
  'version-refresh.js',
  'feishu-doc-import.js',
  'article-check.js',
  'agent-handoff.js',
  'import-links.js',
  'auth-session.js',
  'blocks/footer-panel.js',
  'more-articles-editor.js',
  'site-footer-state.js',
  'blocks/block-merge.js',
  'blocks/asset-picker.js',
  'site-base.js',
] as const

let loading: Promise<EditorKernel> | null = null

export function loadEditorKernel(): Promise<EditorKernel> {
  loading ??= Promise.all(MODULES.map(path => kernel<Record<string, unknown>>(path))).then(mods => {
    const [, , ruleModule, , urlModule] = mods
    return Object.assign({}, ...mods, {
      ruleModule,
      urlModule,
      importTemplate: async (id: string) => (await kernel<{ default: Template }>(`templates/${id}.js`)).default,
    }) as EditorKernel
  })
  return loading
}
