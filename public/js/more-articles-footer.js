// more-articles-footer.js — 「更多文章」卡片的 HTML，并进底部（替换底部里那组卡片的锚点；空列表拿掉整块）。
// 排版内核（engine.js）合底部时用，网页的卡片状态、画布合成、上传在 more-articles.js。
import { PLACEHOLDER_DATA_URL } from './more-articles-placeholder.js';

const assetQuery = new URL(import.meta.url).search;
const { isMmbizUrl, isBitmapDataImageUrl } = await import('./copy-images.js' + assetQuery);

function isImmediateSafeCardSrc(url) {
  return isMmbizUrl(url) || isBitmapDataImageUrl(url);
}

// ---- HTML generation ----
function escAttr(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// PNG placeholder for empty card slots (imported constant; see the module
// comment for why it must be a bitmap, not SVG). Rendered as the <img src> so
// the empty card has the same DOM shape as a real card — copy the HTML to
// WeChat, then swap each placeholder image via WeChat's "替换图片" UI.

const DEFAULT_CARD_INSET_PX = 8;
const CARD_SECTION_BASE_STYLE = 'margin:0;';
const CARD_P_STYLE = 'margin:0;padding:0;line-height:0;font-size:0;';
const SPAN_STYLE = 'display:block;line-height:0;font-size:0;width:100%;';
const IMG_STYLE = 'display:block;width: 661px !important; max-width: 100% !important; height: auto !important; margin: 0 auto; vertical-align: top; box-sizing: border-box; visibility: visible !important;';

function nonNegativePx(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.round(n);
}

function cardSectionStyle(insetPx) {
  const inset = nonNegativePx(insetPx, DEFAULT_CARD_INSET_PX);
  const marginX = inset > 0 ? `margin-left:${inset}px;margin-right:${inset}px;` : '';
  return `${CARD_SECTION_BASE_STYLE}${marginX}padding:0;text-align:center;line-height:0;font-size:0;`;
}

// <a linktype="image"> 的 imgurl 是微信服务端校验属性：粘贴时编辑器只转存
// <img src>、从不改写 imgurl；保存草稿时 imgurl 非微信图床的图片链接卡片会被
// 整卡清除（2026-07-02「保存草稿后更多文章消失」根因）。因此 imgurl 恒用
// 原始微信图床封面，合成图只放 <img src>。
function wechatSafeCardImgurl(card, fallback) {
  const original = String((card && card.imgurl) || '').trim();
  if (isMmbizUrl(original)) return original;
  if (card && card._copySafeMp) return '';
  // 非微信封面（外站文章卡）：远程原图仍优于合成图外链/data:。
  if (/^https?:\/\//i.test(original)) return original;
  return fallback;
}

function cardHTML(card, index, insetPx) {
  const rawImgurl = card && card._copySafeMp
    ? (card.final_url || card.composite_url || '')
    : (card.final_url || card.composite_url || card.imgurl || '');
  const href = escAttr(card.href || '');
  const marginTop = index === 0 ? 'margin-top:0px;' : 'margin-top:12px;';
  const sectionStyle = cardSectionStyle(insetPx);

  // Empty card (no URL pasted yet): render the same block image shape as a real
  // card, with a neutral-gray SVG as the src. The <img> stays in place for
  // direct replacement in WeChat's editor.
  if (!rawImgurl) {
    return (
      `<section style="${sectionStyle}${marginTop}"><p style="${CARD_P_STYLE}">` +
      `<span style="${SPAN_STYLE}">` +
      `<img alt="图片" class="rich_pages wxw-img" style="${IMG_STYLE}" src="${PLACEHOLDER_DATA_URL}">` +
      `</span></p></section>`
    );
  }

  const imgurl = escAttr(rawImgurl);
  const rawCardImgurl = wechatSafeCardImgurl(card, rawImgurl);
  if (card && card._copySafeMp && (!rawCardImgurl || !isImmediateSafeCardSrc(rawImgurl))) {
    return (
      `<section style="${sectionStyle}${marginTop}"><p style="${CARD_P_STYLE}">` +
      `<span style="${SPAN_STYLE}">` +
      `<img alt="图片" class="rich_pages wxw-img" style="${IMG_STYLE}" src="${PLACEHOLDER_DATA_URL}">` +
      `</span></p></section>`
    );
  }
  const cardImgurl = escAttr(rawCardImgurl);
  return (
    `<section style="${sectionStyle}${marginTop}"><p style="${CARD_P_STYLE}"><strong>` +
    `<a href="${href}" imgurl="${cardImgurl}" linktype="image" tab="innerlink" data-itemshowtype="0" target="_blank" data-linktype="1">` +
    `<span style="${SPAN_STYLE}" class="js_jump_icon h5_image_link">` +
    `<img alt="图片" class="rich_pages wxw-img" style="${IMG_STYLE}" src="${imgurl}">` +
    `</span></a></strong></p></section>`
  );
}

function buildCardsInnerHTML(cards, insetPx) {
  return cards.map((c, i) => cardHTML(c, i, insetPx)).join('');
}

// ---- Merge into footer.html (replaces the outer wrapper's inner content) ----
const OUTER_WRAPPER_STYLE = 'text-align: center;';
const LEGACY_OUTER_WRAPPER_OPEN = '<section style="text-align: center;margin-left: 8px;margin-right: 8px;">';

function outerWrapperOpen(insetPx) {
  return `<section style="${OUTER_WRAPPER_STYLE}" data-card-inset="${nonNegativePx(insetPx, DEFAULT_CARD_INSET_PX)}">`;
}

function findMatchingClose(html, openIdx) {
  const OPEN = '<section';
  const CLOSE = '</section>';
  let depth = 0;
  let i = openIdx;
  const n = html.length;
  while (i < n) {
    const ni = html.indexOf(OPEN, i);
    const nc = html.indexOf(CLOSE, i);
    if (nc === -1) return -1;
    if (ni !== -1 && ni < nc) {
      depth++;
      i = ni + OPEN.length;
    } else {
      depth--;
      if (depth === 0) return nc;
      i = nc + CLOSE.length;
    }
  }
  return -1;
}

function stripDeprecatedPromo1000(footerHtml) {
  const marker = '1000个食品创新案例';
  let out = String(footerHtml || '');
  for (;;) {
    const markerIdx = out.indexOf(marker);
    if (markerIdx === -1) return out;
    const titleStart = out.lastIndexOf('<section', markerIdx);
    if (titleStart === -1) return out.replace(marker, '');
    const titleEnd = findMatchingClose(out, titleStart);
    if (titleEnd === -1) return out.replace(marker, '');

    const titleCloseEnd = titleEnd + '</section>'.length;
    let removeEnd = titleCloseEnd;
    const afterTitle = out.slice(titleCloseEnd);
    const ws = afterTitle.match(/^\s*/);
    const nextStart = titleCloseEnd + (ws ? ws[0].length : 0);
    if (out.startsWith('<section', nextStart)) {
      const nextEnd = findMatchingClose(out, nextStart);
      const nextHtml = nextEnd === -1 ? '' : out.slice(nextStart, nextEnd + '</section>'.length);
      if (/<img\b/i.test(nextHtml)) {
        removeEnd = nextEnd + '</section>'.length;
      }
    }
    out = out.slice(0, titleStart) + out.slice(removeEnd);
  }
}

// Paragraph section that wraps BOTH the "/ 更多文章 /" title AND the outer
// cards wrapper. Found by scanning backwards from the cards wrapper.
const PARAGRAPH_WRAPPER_OPEN = '<section data-role="paragraph">';

function findOuterWrapper(html) {
  const wrappers = [];
  const re = /<section\b[^>]*>/gi;
  let match;
  while ((match = re.exec(html)) !== null) {
    const open = match[0];
    const style = attrValue(open, 'style') || '';
    if (!isCardsWrapperStyle(style) && open !== LEGACY_OUTER_WRAPPER_OPEN) continue;
    if (!isInsideMoreArticlesParagraph(html, match.index)) continue;
    wrappers.push({
      open,
      start: match.index,
      insetPx: cardsWrapperInset(open, style),
    });
  }
  wrappers.sort((a, b) => a.start - b.start);
  return wrappers[0] || null;
}

function isInsideMoreArticlesParagraph(html, start) {
  const paraStart = html.lastIndexOf(PARAGRAPH_WRAPPER_OPEN, start);
  if (paraStart === -1) return false;
  const paraEnd = findMatchingClose(html, paraStart);
  return paraEnd !== -1 && paraEnd > start;
}

function attrValue(tag, name) {
  const re = new RegExp(`\\s${name}=(["'])([^"']*)\\1`, 'i');
  const match = tag.match(re);
  return match ? match[2] : '';
}

function isCardsWrapperStyle(style) {
  const normalized = String(style || '').trim().replace(/\s+/g, ' ');
  return normalized === OUTER_WRAPPER_STYLE
    || normalized === 'text-align:center;'
    || hasHorizontalInset(style);
}

function hasHorizontalInset(style) {
  return /margin-left\s*:\s*8px/i.test(style) && /margin-right\s*:\s*8px/i.test(style);
}

function cardsWrapperInset(open, style) {
  const explicit = attrValue(open, 'data-card-inset');
  if (explicit !== '') return nonNegativePx(explicit, DEFAULT_CARD_INSET_PX);
  if (hasHorizontalInset(style)) return 8;
  return DEFAULT_CARD_INSET_PX;
}

function findMoreArticlesSectionBounds(footerHtml) {
  const wrapper = findOuterWrapper(footerHtml);
  if (!wrapper) return null;
  const outerStart = wrapper.start;
  const paraStart = footerHtml.lastIndexOf(PARAGRAPH_WRAPPER_OPEN, outerStart);
  if (paraStart === -1) return null;
  const paraEnd = findMatchingClose(footerHtml, paraStart);
  if (paraEnd === -1 || paraEnd < outerStart) return null;
  return { paraStart, paraEnd, outerStart };
}

export function mergeIntoFooter(footerHtml, cards) {
  if (!footerHtml) return footerHtml;
  footerHtml = stripDeprecatedPromo1000(footerHtml);
  const list = Array.isArray(cards) ? cards : [];

  // Empty list → remove the entire "更多文章" section (title + cards wrapper).
  if (list.length === 0) {
    const bounds = findMoreArticlesSectionBounds(footerHtml);
    if (!bounds) return footerHtml;
    return footerHtml.slice(0, bounds.paraStart)
      + footerHtml.slice(bounds.paraEnd + '</section>'.length);
  }

  // Non-empty → replace the inner content of the outer cards wrapper with
  // the user's N cards.
  const wrapper = findOuterWrapper(footerHtml);
  if (!wrapper) return footerHtml;
  const start = wrapper.start;
  const end = findMatchingClose(footerHtml, start);
  if (end === -1) return footerHtml;
  const before = footerHtml.slice(0, start) + outerWrapperOpen(wrapper.insetPx);
  const after = footerHtml.slice(end);
  return before + buildCardsInnerHTML(list, wrapper.insetPx) + after;
}
