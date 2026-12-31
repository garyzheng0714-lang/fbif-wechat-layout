// events.js — 编辑页的 fbif:* 事件名：排版内核派发，内核模块和编辑器控制层（frontend/src/editor/controller.ts）监听。
// 名字只在这里写，两边都从这张表取。
export const EDITOR_EVENTS = Object.freeze({
  /** 开始导入一篇（粘贴、上传、链接、飞书）；detail.origin 是从哪来的。 */
  inputStarted: 'fbif:article-input-started',
  /** 新稿导入在覆盖当前预览前失败，页面仍留着上一篇稿件。 */
  inputFailed: 'fbif:article-input-failed',
  /** 正在导入的这篇还没上屏就作废：换账号、换载体、改导链接或飞书文档，或取消了飞书导入。 */
  inputCancelled: 'fbif:article-input-cancelled',
  /** 这一篇排好上屏；detail.session。 */
  sessionActivated: 'fbif:article-session-activated',
  /** 排好的是整篇文章。 */
  previewed: 'fbif:article-previewed',
  /** 排好的只有正文（粘贴的文字）；草稿放回来时带 detail.snapshot。 */
  textReady: 'fbif:article-text-ready',
  /** 草稿放回来的整篇稿；detail.snapshot。 */
  restored: 'fbif:article-restored',
  cleared: 'fbif:article-cleared',
  /** 规则取好（或取失败）；detail.accountId、state。编辑器控制层派发。 */
  rulesReady: 'fbif:rules-ready',
  moreArticlesReset: 'fbif:more-articles-reset',
});
