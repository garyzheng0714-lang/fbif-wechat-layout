// 编辑页、后台开机要取的内核模块（相对 public/js）。
// 两处读它：editor/kernel.ts、admin/kernel.ts 按它取；构建时 vite.config.ts 从它顺着 import 算出整张模块图，页面一打开就一次全取（lib/kernel.ts preloadKernel）。
// 编辑页的顺序别动：editor/kernel.ts 按位置取 rule-presets.js、rule-packs/url.js。

export const EDITOR_KERNEL = [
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
  'editor-session.js',
] as const

export const ADMIN_KERNEL = [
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
] as const

/** 开机登录用的那个模块，哪一页都先取它。 */
export const AUTH_KERNEL = 'auth-session.js'

/** 编辑页预览要挂的内核样式表（相对 public）：公众号正文主题和微信文章外观，FoodTalks 再加网站文章页的外观。开机和程序一起预取。 */
export const editorStyles = (channel: 'mp' | 'ft') => ['css/wx-theme.css', 'css/wx-preview.css', ...(channel === 'ft' ? ['css/ft-preview.css'] : [])]
