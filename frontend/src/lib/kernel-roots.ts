// 编辑页、后台开机要取的内核模块（相对 public/js）。
// 两处读它：editor/kernel.ts、admin/kernel.ts 按它取；构建时 vite.config.ts 从它顺着 import 算出整张模块图，页面一打开就一次全取（lib/kernel.ts preloadKernel）。

export const EDITOR_KERNEL = [
  'engine-config.js',
  'rule-presets.js',
  'rule-packs/registry.js',
  'rule-packs/url.js',
  'rule-preview-sync.js',
  'rule-readiness.js',
  'active-rule.js',
  'carrier.js',
  'editor-shell.js',
  'clipboard-links.js',
  'clipboard.js',
  'events.js',
  'session-restore.js',
  'feishu-doc-import.js',
  'article-check.js',
  'agent-handoff.js',
  'import-links.js',
  'auth-session.js',
  'blocks/footer-panel.js',
  'blocks/block-registry.gen.js',
  'more-articles-editor.js',
  'site-footer-state.js',
  'blocks/block-merge.js',
  'blocks/asset-picker.js',
  'asset-library.js',
  'footer-segments-defaults.js',
  'site-base.js',
  'editor-session.js',
] as const

export const ADMIN_KERNEL = [
  'rule-presets.js',
  'rule-packs/registry.js',
  'blocks/block-registry.gen.js',
  'blocks/block-merge.js',
  'blocks/block-render.js',
  'blocks/asset-picker.js',
  'blocks/footer-panel.js',
  'templates/site-blocks.js',
  'asset-library.js',
  'blocks/asset-upload.js',
  'more-articles-config.js',
  'more-articles-meta.js',
  'uploader.js',
  'asset-library-rule-editor.js',
  'footer-html-policy.js',
  'footer-segments-defaults.js',
  'rule-behavior-foodtalks.js',
  'templates/foodtalks-site.js',
  'site-base.js',
] as const

/** 开机登录用的那个模块，哪一页都先取它。 */
export const AUTH_KERNEL = 'auth-session.js'

/** 编辑页预览要挂的内核样式表（相对 public）：公众号正文主题和微信文章外观，FoodTalks 再加网站文章页的外观。开机和程序一起预取。 */
export const editorStyles = (channel: 'mp' | 'ft') => ['css/wx-theme.css', 'css/wx-preview.css', ...(channel === 'ft' ? ['css/ft-preview.css'] : [])]
