import { kernel } from '../lib/kernel'
import { flatExports, kernelLoader, type Json, type RulePack } from '../lib/kernel-bridge'
import { EDITOR_KERNEL } from '../lib/kernel-roots'

// 编辑器用到的排版内核（public/js）：导入、排版、复制、规则、草稿、飞书导入、校对都在内核，
// 这里一次取齐、补上类型，控制层（controller.ts）把它们接到页面状态上。

export type { RulePack }

export type Channel = 'mp' | 'ft'

export interface ProgressState {
  visible: boolean
  percent: number
  /** 飞书导入还没拿到任何分母时是 false；引擎自己报的进度都有数，不写这项。 */
  known?: boolean
  text: string
  complete: boolean
}

export type CopyTone = 'idle' | 'success' | 'warning' | 'danger' | 'pending'

/** 引擎改的那部分界面状态（editor-session.js initialChromeState）。 */
export interface ChromeState {
  view: 'empty' | 'article'
  bodyOnly: boolean
  title: string
  date: string
  status: string
  layoutNotice?: string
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
  /** 当前排版配置（engine-config.js 拼的），编辑器每次排版建 RenderContext 时取。 */
  engineConfig(): Json
  /** 同篇重排开始时取当前正文。手动稿没有编辑时返回 null，沿用原始输入。 */
  readSiteBody?(articleId: number): { blocks: Json[]; reprint: boolean; textFixes?: Json[] } | null
}

export interface PreviewSync {
  status: string
  error?: string
}

export interface EditedCopyResult {
  ok: boolean
  blocked?: boolean
  reason?: string
  message?: string
}

export interface EngineApi {
  handleText(text: string, opts?: { source?: string; links?: ImportLink[] }): Promise<boolean> | boolean
  handleBlocks(blocks: Json, opts?: Json): Promise<boolean>
  handleFile(file: File, opts?: Json): Promise<boolean>
  importArticleInput(input: Json, opts?: Json): Promise<boolean>
  uploadFiles(files: File[]): Promise<boolean>
  rerender(opts?: Json): Promise<boolean>
  rerenderWithStatus(opts?: Json): Promise<PreviewSync>
  switchTemplate(template: Json, opts?: { rerender?: boolean }): Promise<unknown>
  setFooterVisibilityOverride(override: Json): Promise<unknown> | unknown
  setArticleArtifactOverride(override: Json): unknown
  setArticleFooterProfileOverride(value: Json): unknown
  setArticleStrategy(strategy: string, opts?: Json): unknown
  setArticleRepost(isRepost: boolean): unknown
  setTextFixes(fixes: Json, options?: { bodyEdited: boolean }): unknown
  /** 局部撤销返回快照或 null。全撤交由引擎重新排版时，布尔值表示是否已接手。 */
  captureManualUndo?(): ((html: string, finish?: (restore: () => void) => void) => string | null | boolean) | undefined
  updateThemePreview(config: Json): void
  getArticleSession(): Json
  getLastRenderInput(): Json
  invalidatePendingWork(): void
  updateFooter(html: string | null): unknown
  updateMoreArticles(cards?: Json): Promise<boolean>
  getArticleImageSrcs(): string[]
  copyContent(): Promise<unknown>
  copyEditedContent?(source: string | HTMLElement, options?: { reprint?: boolean }): Promise<EditedCopyResult>
  syncSiteProofHistory?(action: 'edit' | 'undo'): boolean
  syncFailedImageMarks?(): void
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
  // editor-session.js
  locateTextFix(text: string, needle: string): { start: number; end: number } | null
  fixHtmlLines(lines: string[], fixes: Pick<CheckFix, 'wrong' | 'correct' | 'evidence'>[]): { lines: string[]; applied: boolean[] }
  initApp(template: Template, host: EngineHost): EngineApi
  initialChromeState(): ChromeState
  // engine-config.js
  mpEngineConfig(args: { flat: Json; behavior: Json }): Json
  siteEngineConfig(args: Json): Json
  ruleModulesOf(activeConfig: Json): Json
  // rule-presets.js（整个模块交给 active-rule.js）
  loadLocalRuleConfig(accountID: string): Json
  saveLocalRuleConfig(config: Json, accountID: string): void
  applyActiveRuleConfig(config: Json, preset: Json): void
  engineFlatConfig(channel: Channel, config: Json, identity: Json): Json
  // rule-packs/registry.js、rule-packs/url.js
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
  createUrlImportHandler(args: Json): ((value: string) => Promise<unknown>) & { invalidate(): void }
  submitImportValue(value: string, args: Json): boolean
  extractSiteSummary(blocks: Json, opts?: { consume?: boolean; maxLen?: number }): string
  // clipboard-links.js
  extractClipboardLinks(html: string): ImportLink[]
  extractClipboardListItems(html: string): Json
  withListMarkers(text: string, items: Json): string
  // clipboard.js
  /** 复制一段纯文字：先在点击里同步选中复制，不成再用剪贴板接口并限时（部分 WebView 会一直挂着）。 */
  copyText(text: string): Promise<boolean>
  // events.js
  EDITOR_EVENTS: EditorEvents
  // session-restore.js
  connectSessionRestore(args: { capture: () => Json; restore: (snap: Json) => boolean; rerender: (opts: Json) => unknown; onNotice: (notice: { mismatches: string[] } | null) => void }): void
  restoreCurrentChannel(): Promise<boolean>
  bindChannelSwitcher(): void
  clearCurrentChannel(): boolean
  captureChannel(channel: Channel): unknown
  restorePending(useCurrentRules: boolean): Promise<boolean>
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
  // blocks/footer-panel.js、blocks/block-registry.gen.js
  loadBlockOverride(accountId: string): Json
  saveBlockOverride(accountId: string, override: Json): void
  migrateBlockOverride(module: Json, override: Json): Json
  blockDisplayLabel(block: Json, type: Json, assetLibrary: Json, scope: string, blockID?: string): string
  getBlockType(type: string): Json
  footerPanelView(args: Json): FooterPanelView
  withFooterEnabled(view: FooterPanelView, checked: boolean): Json
  withBlockEnabled(view: FooterPanelView, id: string, checked: boolean): Json
  withArtifactEnabled(view: FooterPanelView, id: string, checked: boolean): Json
  withImageField(override: Json, blockId: string, key: string, value: string, isDefault: boolean): Json
  // FoodTalks 拖尾：site-footer-state.js、blocks/block-merge.js、blocks/asset-picker.js、site-base.js
  isBottomBlocksReady(bottomBlocks: Json): boolean
  footerPresetList(bottomBlocks?: Json, fallback?: Json): Json[]
  readArticleFooterState(args: {
    states?: Record<string, Json>
    accountId?: string
    bottomBlocks?: Json
    presetId?: string
    sourceName?: string
    isRepost?: boolean
    fallbackBottomBlocks?: Json
  }): Json
  saveArticleFooterState(args: {
    states?: Record<string, Json>
    accountId?: string
    bottomBlocks?: Json
    presetId?: string
    sourceName?: string
    isRepost?: boolean
    enabled: boolean
    segments: Json
    order: string[]
    fields?: Json
    fallbackBottomBlocks?: Json
  }): Record<string, Json> | null
  clearFooterPanelStates(args: { storage?: Storage | null; accountId?: string; bottomBlocks?: Json; fallbackBottomBlocks?: Json }): void
  pickActivePreset(module: Json, presetId?: string): Json
  resolveSitePreset(mod: Json, opts?: { presetId?: string; sourceName?: string; isRepost?: boolean }): Json
  presetDefaultShowTip(preset: Json, isRepost?: boolean): boolean
  normalizeSourceName(name: string): string
  sanitizeSiteOverride(preset: Json, override: Json): Json
  resolveAssetThumb(value: string, assetLibrary: Json, scope?: string): string
  // asset-library.js、footer-segments-defaults.js
  assetAllowedInScope(asset: Json, scope: string): boolean
  normalizeAssets(assetLibrary: Json): Json[]
  findMissingBottomBlockAssets(
    bottomBlocks: Json,
    override: Json,
    assetLibrary: Json,
    scope: string,
    opts?: { presetId?: string; sourceName?: string; isRepost?: boolean },
  ): { presetId?: string; blockId: string; assetId: string }[]
  segmentLabel(key: string): string
  SITE_BOTTOM_BLOCKS_DEFAULT: Json
  SITE_FOOTER_ASSET_SCOPE: string
  siteURL(ref: string): string
  stripBuildVersionSearch(search: string): { changed: boolean; search: string }
  // more-articles-editor.js
  createMoreArticlesEditor(args: { pushPreview: (cards: Json) => unknown; getArticleImageSrcs: () => string[] }): MoreArticlesEditor
  cropTitleOverlay(title: string, stageWidth: number): TitleOverlay
  /** rule-presets.js 整个模块，交给 active-rule.js。 */
  ruleModule: Json
  importTemplate(id: string): Promise<Template>
}

/** 内核派发的编辑页事件名（public/js/events.js）。 */
export interface EditorEvents {
  inputStarted: string
  inputFailed: string
  sessionActivated: string
  previewed: string
  textReady: string
  restored: string
  cleared: string
  rulesReady: string
  moreArticlesReset: string
}

/** 不是哪个内核模块的导出、是取齐时拼上的（kernel-bridge 测试按名字跳过它们）。 */
export const EDITOR_ASSEMBLED = ['ruleModule', 'importTemplate'] as const

export const loadEditorKernel = kernelLoader(
  EDITOR_KERNEL,
  mods =>
    ({
      ...flatExports(mods),
      ruleModule: mods['rule-presets.js'],
      importTemplate: async (id: string) => (await kernel<{ default: Template }>(`templates/${id}.js`)).default,
    }) as EditorKernel,
)
