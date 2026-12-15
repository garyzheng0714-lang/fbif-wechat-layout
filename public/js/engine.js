// engine.js — 排版内核：模板排正文、拼底部、复制层内联与归一。不碰页面、不上传、不读写剪贴板，
// 网页编辑器（editor-session.js）、排版接口（render-service/layout.mjs）、发布流水线（render-service/render.mjs）都调它。
//
// 内核模块一律带上本模块的版本号取（await import('./x.js' + assetQuery)）：部署后浏览器不吃旧缓存，同一个模块
// 在页面里也只有一份。只被静态 import 的叶子模块（fetch-timeout.js、more-articles-placeholder.js）照旧静态 import。
const assetQuery = new URL(import.meta.url).search;

const {
  esc, escAttr, parseMdRuns, parseMdFrontmatter, markdownFileBlocks, markdownFileTitle, markdownPlainText, markdownImageLine,
} = await import('./parser.js' + assetQuery);
// fbif.js、foodtalks-series.js 还从这里取这几个解析、标点、图片工具；它们改成直接 import 后删掉。
export { esc, escAttr, parseMdRuns, parseMdFrontmatter, markdownFileBlocks, markdownFileTitle, markdownPlainText, markdownImageLine };
export const { convertRuns, convertText } = await import('./punctuation.js' + assetQuery);
export const { looksLikeGifSource } = await import('./image-utils.mjs' + assetQuery);

const { loadThemeCSS, processForCopy } = await import('./css-inline.js' + assetQuery);
const { normalizeWechatRichHtml } = await import('./wechat-normalize.js' + assetQuery);
const { articleText } = await import('./text-fixes.js' + assetQuery);
const { mergeIntoFooter } = await import('./more-articles-footer.js' + assetQuery);
const { materializeLazyImages, absolutizeAssetURLs } = await import('./copy-images.js' + assetQuery);
const { getActiveRuleBehavior } = await import('./rule-presets.js' + assetQuery);
const { renderBehaviorTemplate } = await import('./rule-behavior.js' + assetQuery);
const { applySeriesAuthorCardAutofill } = await import('./author-card-autofill.js' + assetQuery);
const { stripReadonlyOverride } = await import('./blocks/block-merge.js' + assetQuery);

// 复制要用的样式表先读上；没读到的，用到时 loadThemeCSS() 再读，还读不到就报错、不复制（见 css-inline.js）。
loadThemeCSS().catch(() => {});

// ---- Footer ----
// footerUrl 语义：字段未声明（undefined）→ 用默认公众号页脚 footer.html（相对页面 <base>）；
// 显式空串 '' → 该渠道无公众号页脚（网站渠道 ft-default 即如此，footer 内容
// 由 FoodTalks 系统在发布时自动追加，工具侧不得再拼公众号那套）。此前用 `||`
// 会把显式空串也 fallback 到 footer.html，导致网站渠道误带公众号页脚。
const _stockFooterCache = new Map();
function currentStockFooterUrl() {
  const activeRulePack = typeof window !== 'undefined' ? window._activeRulePack : null;
  return activeRulePack && activeRulePack.footerUrl != null ? activeRulePack.footerUrl : 'footer.html';
}
function stockFooterReady() {
  const url = currentStockFooterUrl();
  if (!url) return Promise.resolve('');
  if (!_stockFooterCache.has(url)) {
    _stockFooterCache.set(url, fetch(url).then(r => r.ok ? r.text() : '').catch(() => ''));
  }
  return _stockFooterCache.get(url);
}
// 复制目标由模板声明（copyTarget：'wechat' | 'foodtalks-cms'，没写的是公众号）。FoodTalks
// 渲染器输出已是完整 inline-style 的干净 HTML：正文图自带 display:block + margin:0 auto 居中、
// 内联 logo 故意左对齐。公众号导向的 normalizeWechatRichHtml 会给所有 <img> 强制套
// margin:0 auto，把网站页脚的内联 logo 误居中（预览与复制路径都中招）。复制到 FoodTalks 后台的
// 整体跳过归一化（红线#19/#20：与公众号物理隔离、页脚字节保真），其余照常归一化。
export function copiesToFoodTalksCms(template) {
  return !!(template && template.copyTarget === 'foodtalks-cms');
}

export function normalizeCopyHtml(template, html) {
  if (copiesToFoodTalksCms(template)) return html;
  return normalizeWechatRichHtml(html);
}

// 模板接管的整段底部（bottom_blocks 启用时由区块渲染，替代 footer.html）：{ html, isV2, articleFooterProfile }，
// isV2=true 表示 v2 双预设底部（已按 presetId 分原创/转载）。模板返回 null/undefined 是没接管，回 null；
// 模板返回对象即已接管，对象里的空 html 是「明确输出空底部」。红线 #19：内核只经这个回调拿结果，不 import 公众号渲染器。
// bottomBlocksOverride、articleMeta、footerVisibilityOverride 只在 opts 里写了才传给模板（没写的模板读全局）。
function templateBottomFooter(template, opts) {
  if (!template || typeof template.renderBottomFooter !== 'function') return null;
  const renderOpts = { isRepost: opts.isRepost };
  if (Object.prototype.hasOwnProperty.call(opts, 'bottomBlocksOverride')) {
    renderOpts.bottomBlocksOverride = opts.bottomBlocksOverride;
  }
  if (Object.prototype.hasOwnProperty.call(opts, 'articleMeta')) {
    renderOpts.articleMeta = opts.articleMeta;
  }
  if (Object.prototype.hasOwnProperty.call(opts, 'footerVisibilityOverride')) {
    renderOpts.footerVisibilityOverride = opts.footerVisibilityOverride;
  }
  const res = template.renderBottomFooter(renderOpts);
  if (res && typeof res === 'object') {
    return {
      html: res.html == null ? '' : String(res.html),
      isV2: !!res.isV2,
      articleFooterProfile: res.articleFooterProfile || null,
    };
  }
  const html = res; // 自定义模板可返回字符串；空字符串仍按“未接管”兼容旧行为。
  if (html != null && html !== '') {
    return { html, isV2: false, articleFooterProfile: null };
  }
  return null;
}

// 预览和复制用的底部：模板没接管就用账号的 footerUrl（footer.html）。isV2 由调用方局部传给 footerForCards，
// 不放模块级单例——多条 load→build 链在 await 间交错时会互相覆盖。
export async function loadBaseFooterHtml(template, opts = {}) {
  return templateBottomFooter(template, opts)
    || { html: await stockFooterReady(), isV2: false, articleFooterProfile: null };
}

// 渲染调度层活跃配置 —— 编辑器（frontend/src/editor/controller.ts）与 render-service/layout.mjs 通过 setActiveConfig 注入
let _activeConfig = {};
export function setActiveConfig(cfg) {
  _activeConfig = cfg || {};
}
export function getActiveConfig() {
  return _activeConfig;
}

function footerBehaviorContext() {
  const pack = typeof window !== 'undefined' ? window._activeRulePack : null;
  return {
    article: {},
    account: {
      name: (pack && pack.behaviorAccountName) || 'FBIF',
      id: (pack && pack.id) || 'fbif',
    },
  };
}

function footerBehaviorText(slot, fallback) {
  const behavior = getActiveRuleBehavior();
  const text = renderBehaviorTemplate(behavior.templates && behavior.templates[slot], footerBehaviorContext());
  return text || fallback;
}

// 读 behavior.params.<key>.default（红线下放：规则后台可配；读不到降级 fallback）。
function footerBehaviorParam(key, fallback) {
  try {
    const params = getActiveRuleBehavior().params || {};
    const v = params[key] && params[key].default;
    if (typeof v === 'string' && v) return v;
  } catch (e) { /* 降级 */ }
  return fallback;
}

function bottomOverrideKey(accountId) {
  return 'bb.override::' + accountId;
}

function readBottomBlocksOverride(accountId) {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(bottomOverrideKey(accountId)) || 'null') || {}; } catch { raw = {}; }
  return migrateStoredBottomBlocksOverride(accountId, raw);
}

function hasBottomBlocksOverride(override) {
  return !!(override && typeof override === 'object' && !Array.isArray(override) && Object.keys(override).length);
}

export function normalizeFooterVisibilityOverride(override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return undefined;
  const out = {};
  if (override.enabled === true || override.enabled === false || override.enabled === 'show' || override.enabled === 'hide') {
    out.enabled = override.enabled;
  }
  if (override.blocks && typeof override.blocks === 'object' && !Array.isArray(override.blocks)) {
    const blocks = {};
    for (const id of Object.keys(override.blocks)) {
      const value = override.blocks[id];
      if (value === true || value === false || value === 'show' || value === 'hide') blocks[id] = value;
    }
    if (Object.keys(blocks).length) out.blocks = blocks;
  }
  return Object.keys(out).length ? out : undefined;
}

function visibilityOverrideHides(value) {
  return value === false || value === 'hide';
}

function visibilityOverrideShows(value) {
  return value === true || value === 'show';
}

export function normalizeArticleArtifactOverride(override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) return undefined;
  const out = {};
  for (const id of Object.keys(override)) {
    const value = override[id];
    if (value === true || value === false || value === 'show' || value === 'hide' || value === 'hidden') {
      out[id] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const next = {};
      if (value.hidden === true || value.hidden === false) next.hidden = value.hidden;
      if (value.enabled === true || value.enabled === false) next.enabled = value.enabled;
      if (Object.keys(next).length) out[id] = next;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

export function writeBottomBlocksOverride(accountId, override) {
  const next = hasBottomBlocksOverride(override) ? override : {};
  try {
    if (hasBottomBlocksOverride(next)) localStorage.setItem(bottomOverrideKey(accountId), JSON.stringify(next));
    else localStorage.removeItem(bottomOverrideKey(accountId));
  } catch {}
  window._bottomBlocksOverride = hasBottomBlocksOverride(next) ? next : undefined;
}

function bottomBlocksModuleForCurrentRule() {
  const cfg = (window._activeConfig && window._activeConfig.config) || _activeConfig || {};
  return cfg && cfg.modules && cfg.modules.bottom_blocks;
}

function frontendEditableBlockIDs(module) {
  const ids = new Set();
  function collect(blocks) {
    if (!blocks || typeof blocks !== 'object' || Array.isArray(blocks)) return;
    for (const id of Object.keys(blocks)) {
      const block = blocks[id];
      if (block && typeof block === 'object' && block.frontend_editable === true) ids.add(id);
    }
  }
  if (module && Array.isArray(module.presets)) {
    for (const preset of module.presets) collect(preset && preset.blocks);
  } else {
    collect(module && module.blocks);
  }
  return ids;
}

function migrateStoredBottomBlocksOverride(accountId, override) {
  const module = bottomBlocksModuleForCurrentRule();
  if (!module || typeof module !== 'object') return override;
  const next = stripReadonlyOverride(override, frontendEditableBlockIDs(module));
  try {
    if (JSON.stringify(next) !== JSON.stringify(override)) {
      if (hasBottomBlocksOverride(next)) localStorage.setItem(bottomOverrideKey(accountId), JSON.stringify(next));
      else localStorage.removeItem(bottomOverrideKey(accountId));
    }
  } catch {}
  return next;
}

export function resolveAuthorCardOverrideForArticle(result) {
  const pack = typeof window !== 'undefined' ? window._activeRulePack : null;
  const accountId = pack && pack.id;
  if (!accountId) return { accountId: '', override: undefined, changed: false };
  const config = (window._activeConfig && window._activeConfig.config) || _activeConfig || {};
  const current = readBottomBlocksOverride(accountId);
  const applied = applySeriesAuthorCardAutofill({ result, config, accountId, override: current });
  return { accountId, override: applied.override, changed: applied.changed };
}

export function readCurrentBottomBlocksOverrideForArticle() {
  const pack = typeof window !== 'undefined' ? window._activeRulePack : null;
  const accountId = pack && pack.id;
  return { accountId: accountId || '', override: accountId ? readBottomBlocksOverride(accountId) : undefined };
}

// Rewrites the stock footer notice from the active behavior rule. URL imports
// still remove the second stock bullet because it only applies to originals.
// Anchors: four <!--REPOST_BULLET{1,2}_{START,END}--> HTML comments embedded
// in footer.html. If the user customized the footer and removed the sentinels
// or the bullet text, transform no-ops (logged) — custom footers are the
// user's responsibility.
export function applyRepostTransform(html, isRepost) {
  if (typeof html !== 'string' || !html) return html;
  let out = html;
  let changed = false;
  // 机构名走 account.name（红线下放：fallback 不再写死 FBIF；模板缺省时按账号名动态构造）。
  const acctName = footerBehaviorContext().account.name || 'FBIF';
  const before = footerBehaviorText('footer_original_notice', '* 本文为' + acctName + '原创，欢迎转发朋友圈；');
  const after = footerBehaviorText('footer_repost_notice', '* 本文为转载文章。');
  // footer.html 内嵌存量原创声明（红线下放 behavior.params.footer_stock_original_text，
  // 默认即 footer.html 中的 FBIF 文案；按此字面量在静态页脚里定位替换）。
  const stockOriginal = footerBehaviorParam('footer_stock_original_text', '* 本文为FBIF原创，欢迎转发朋友圈；');
  const nextNotice = isRepost ? after : before;
  if (out.includes(stockOriginal)) {
    out = out.replace(stockOriginal, esc(nextNotice));
    changed = true;
  }
  if (!isRepost) return out;
  if (out.includes(before)) {
    out = out.replace(before, esc(after));
    changed = true;
  }
  const s = '<!--REPOST_BULLET2_START-->';
  const e = '<!--REPOST_BULLET2_END-->';
  const i = out.indexOf(s);
  const j = out.indexOf(e);
  if (i >= 0 && j > i) {
    out = out.slice(0, i) + out.slice(j + e.length);
    changed = true;
  }
  if (!changed) {
    console.warn('[engine] repost transform no-op: footer sentinels/anchors not found (custom footer?)');
  }
  return out;
}

// 并更多文章卡片前的底部：v1 旧页脚按原创/转载换声明（v2 双预设已按 presetId 分好，跳过），再归一。
export function footerForCards(baseFooterHtml, { isRepost, isV2 }) {
  return normalizeWechatRichHtml(isV2 ? baseFooterHtml : applyRepostTransform(baseFooterHtml, isRepost));
}

// 卡片并进底部（空列表拿掉整块「更多文章」），再归一。
export function mergeMoreArticleCards(footerHtml, cards) {
  return normalizeWechatRichHtml(mergeIntoFooter(footerHtml, cards));
}

function currentRuntimeConfig() {
  const cfg = (window._activeConfig && window._activeConfig.config) || _activeConfig || {};
  return cfg && cfg.config && cfg.config.modules ? cfg.config : cfg;
}

function hasManagedBottomBlocksFooter() {
  const cfg = currentRuntimeConfig();
  const bb = cfg && cfg.modules && cfg.modules.bottom_blocks;
  return !!(bb && typeof bb === 'object' && bb.enabled !== false);
}

// footerChecked：页面隐藏的 #footerEnabled 勾选框（syncWorkflowControls 按规则 footer_enabled 设）。
export function footerEnabledFor(footerVisibilityOverride, footerChecked) {
  const override = normalizeFooterVisibilityOverride(footerVisibilityOverride);
  if (override && visibilityOverrideHides(override.enabled)) return false;
  if (override && visibilityOverrideShows(override.enabled)) return true;
  return hasManagedBottomBlocksFooter() || !!footerChecked;
}

export function renderArticleInputWith(template, input) {
  if (!input) throw new Error('没有可渲染的文章输入');
  const isRepost = !!input.isRepost;
  if (input.kind === 'docx') {
    return template.processDocx({
      ...input.payload,
      isRepost,
      config: _activeConfig,
      articleArtifactOverride: input.articleArtifactOverride,
      articleFooterProfileOverride: input.articleFooterProfileOverride,
    });
  }
  if (input.kind === 'md') {
    if (typeof template.processMd !== 'function') throw new Error('此模板不支持该文件格式');
    return template.processMd(input.payload, {
      isRepost,
      config: _activeConfig,
      articleArtifactOverride: input.articleArtifactOverride,
      articleFooterProfileOverride: input.articleFooterProfileOverride,
    });
  }
  if (input.kind === 'blocks') {
    if (typeof template.processBlocks !== 'function') throw new Error('当前模板不支持 blocks 路径');
    return template.processBlocks(input.payload, {
      isRepost,
      config: _activeConfig,
      articleArtifactOverride: input.articleArtifactOverride,
      articleFooterProfileOverride: input.articleFooterProfileOverride,
    });
  }
  throw new Error('未知文章输入类型');
}

export function copyBodyHasMeaningfulContent(html) {
  const source = String(html || '').trim();
  if (!source) return false;
  if (/<img\b[^>]*\bsrc\s*=\s*(["'])[^"']+\1/i.test(source) || /<table\b/i.test(source)) return true;
  const visibleText = source
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(nbsp|ensp|emsp|#160|#xa0);/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return visibleText.length > 0;
}

// 复制层内联：主题 CSS 写进 style 属性（公众号、FoodTalks 后台都不认 class），再按渠道归一化。
export function inlineCopyHtml(template, sourceArtifact, themeCSS, config) {
  return normalizeCopyHtml(template, processForCopy(
    sourceArtifact,
    themeCSS,
    config,
    { preserveClasses: copiesToFoodTalksCms(template) },
  ));
}

// 公众号 ProseMirror 在粘贴 HTML 末尾若是 <img>/<section> 而无段落节点，
// 会自动追加一个标准高度的 <p><br></p> 作为光标占位段——这就是用户每次
// 都要手动删的"二维码图下方空行"。在这里附一个零高度 <p>，让编辑器认
// 为尾部已有可定位段，不再追加可见空段。
export function withPasteTail(template, html) {
  if (copiesToFoodTalksCms(template)) return html;
  return html + '<p style="margin:0;padding:0;line-height:0;font-size:0;min-height:0;height:0;"><br/></p>';
}

// 微信草稿只保留 mp.weixin.qq.com 链接，其余 <a> 会被过滤破坏版式——渲染期即降级：保留文字、链接本体丢弃。
// 正文链接（class="wx-a"）换成正文那层 textstyle（wx-t 随后被 processForCopy 内联），原来加粗的照旧加粗；
// 自己带样式的链接（表格格子、底部富文本：字号颜色加粗都写在 <a> 上）原样搬到 textstyle 上，
// 表头的白字、加粗不被正文样式盖掉。原文链接由调用方走草稿 content_source_url 字段承载。
export function stripExternalAnchors(html) {
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (m, attrs, inner) => {
    const href = (attrs.match(/\bhref="([^"]*)"/i) || [])[1] || '';
    if (/^https?:\/\/mp\.weixin\.qq\.com\//i.test(href)) return m;
    const style = (attrs.match(/\bstyle="([^"]*)"/i) || [])[1];
    if (style !== undefined) return `<span textstyle="" style="${style}">${inner}</span>`;
    const bold = /\bclass="[^"]*\bwx-bold\b/i.test(attrs) ? ' wx-bold' : '';
    return `<span textstyle="" class="wx-t${bold}">${inner}</span>`;
  });
}

// ---- 文章 → 复制 HTML ----
// 同一条链：模板排正文 → 拼底部 → 图片 → 内联主题 CSS → 按渠道归一（公众号/FoodTalks 后台看模板的 copyTarget）→ 粘贴尾。
// 复制目标决定链上几步怎么走：
//   paste     粘进编辑器：网页点复制、排版接口（layoutArticleForCopy，红线 46 与网页逐字一样）。站内图在拼之前
//             读成图片数据（异步：网页在后台准备，接口在 layoutArticleForCopy 里等）；公众号末尾加零高光标段。
//   draftApi  发布流水线直接建草稿（render-service/render.mjs）：站内素材补成线上域名、由 Go 逐图转存；
//             公众号草稿会删外链，降成正文样式纯文字（FoodTalks 保留外链）；不经编辑器粘贴，不加光标段。
export const COPY_TARGETS = Object.freeze({
  paste: Object.freeze({ images: 'materialize', stripExternalAnchors: false, pasteTail: true }),
  draftApi: Object.freeze({ images: 'absolutize', stripExternalAnchors: true, pasteTail: false }),
});

// 拼好的正文+底部 → 复制 HTML（链的后半段）。assetOrigin：draftApi 补全站内素材用的线上域名。
export function finishCopyHtml(template, sourceArtifact, target, { themeCSS, config, assetOrigin } = {}) {
  let html = sourceArtifact;
  if (target.images === 'absolutize') html = absolutizeAssetURLs(html, assetOrigin);
  if (target.stripExternalAnchors && !copiesToFoodTalksCms(template)) html = stripExternalAnchors(html);
  html = inlineCopyHtml(template, html, themeCSS, config);
  return target.pasteTail ? withPasteTail(template, html) : html;
}

// 不在网页上排（排版接口、发布流水线）时底部的「更多文章」整块不出：卡片要编辑挑、要画布合成，留空标题反而难看。
export const HEADLESS_FOOTER_VISIBILITY = Object.freeze({ blocks: Object.freeze({ more_articles: false }) });

// 接口排版（render-service/layout.mjs）：与网页「导入 → 预览 → 点复制」同一条链，函数都是网页在用的那几个——
// 模板排正文、loadBaseFooterHtml 出底部、站内图转成图片数据、复制层内联。网页才有的不做：预览、本篇手改、
// 转存图床（Go 做）、更多文章（cards 恒为空；要藏掉整块由调用方传 footerVisibilityOverride）。
// 读写规则全局（window._activeConfig 等），只给 Node 里逐篇串行调用。
export async function layoutArticleForCopy(template, input, {
  autofillAuthorCard = false,
  footerVisibilityOverride,
  footerChecked = false,
} = {}) {
  const isRepost = !!input.isRepost;
  const bodyOnly = !!input.bodyOnly;
  const result = await renderArticleInputWith(template, input);
  const articleMeta = result.articleMeta || {};
  const visibility = bodyOnly ? undefined : normalizeFooterVisibilityOverride(footerVisibilityOverride);
  let footerCopy = '';
  if (!bodyOnly) {
    const bottomBlocksOverride = autofillAuthorCard
      ? resolveAuthorCardOverrideForArticle(result).override
      : readCurrentBottomBlocksOverrideForArticle().override;
    const { html: baseFooterHtml, isV2 } = await loadBaseFooterHtml(template, {
      isRepost,
      bottomBlocksOverride,
      articleMeta,
      footerVisibilityOverride: visibility,
    });
    footerCopy = mergeMoreArticleCards(footerForCards(baseFooterHtml, { isRepost, isV2 }), []);
  }
  // showPreview 先归一成预览层、再归一一次成复制层，这里照样两次。
  const articleCopy = normalizeCopyHtml(template, normalizeCopyHtml(template, result.lines.join('\n')));
  footerCopy = bodyOnly ? '' : normalizeCopyHtml(template, footerCopy);
  const materialized = await materializeLazyImages(articleCopy, footerCopy);
  const footer = !bodyOnly && footerEnabledFor(visibility, footerChecked);
  const sourceArtifact = materialized.articleCopy + '\n' + (footer ? materialized.footerCopy : '');
  const config = (window._activeConfig && window._activeConfig.config) || {};
  const html = finishCopyHtml(template, sourceArtifact, COPY_TARGETS.paste, { themeCSS: await loadThemeCSS(), config });
  const title = result.title || input.title || '';
  return {
    html,
    title,
    // 校对看的标题和正文纯文字：和网页「AI 校对」卡（article-check.js sessionSource）送去查的逐字一样。
    checkTitle: bodyOnly ? '' : title,
    checkText: articleText(result.lines),
    footer,
    isRepost,
    articleMeta,
    imageCount: result.imgN || 0,
    headingCount: result.headingN || 0,
    hasBody: copyBodyHasMeaningfulContent(materialized.articleCopy),
    unreadableImages: materialized.failedSrcs || [],
  };
}

// 发布流水线建草稿（render-service/render.mjs）：result 是模板 process* 排好的正文。公众号底部直接要模板接管的那段
// （不退回 footer.html、不换旧页脚声明、不并卡片、拼之前不归一），有内容才接；FoodTalks 的底部模板已排进正文。
// 整段同步：调用方在同一段同步代码里设规则全局（window._activeConfig），中间不能 await，否则并发请求互读规则。
export function draftApiCopyHtml(template, result, { isRepost, withFooter = true, themeCSS, config, assetOrigin }) {
  let html = result.lines.join('\n');
  if (withFooter) {
    const footer = templateBottomFooter(template, {
      isRepost,
      articleMeta: result.articleMeta,
      footerVisibilityOverride: HEADLESS_FOOTER_VISIBILITY,
    });
    if (footer && footer.html) html = html + '\n' + footer.html;
  }
  return finishCopyHtml(template, html, COPY_TARGETS.draftApi, { themeCSS, config, assetOrigin });
}
