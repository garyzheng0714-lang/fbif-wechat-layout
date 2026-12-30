// DOCX/Markdown parsing — pure functions, no browser dependencies
// (except DOMParser: the browser's, or the one render-service/dom-parser.mjs installs)

const assetQuery = new URL(import.meta.url).search;
const { convertRuns, convertText } = await import('./punctuation.js' + assetQuery);
import { createListMarkers, NO_LIST_MARKER } from './docx-list-markers.js';
const { linkRanges } = await import('./clipboard-links.js' + assetQuery);
import { separatesWithBlankLines } from './paragraph-breaks.js';
const { siteURL } = await import('./site-base.js' + assetQuery);

const EXT_TO_MIME = {
  gif: 'image/gif',
  png: 'image/png',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  bmp: 'image/bmp',
  tiff: 'image/tiff',
  tif: 'image/tiff',
};

const IMAGE_URL_RE = /\bhttps?:\/\/[^\s"'<>)]*\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?)(?:[?#][^\s"'<>)]*)?/i;
const IMAGE_FORMAT_PARAM_RE = /\bhttps?:\/\/[^\s"'<>)]*[?&](?:wx_fmt|format|fm|type)=(?:png|jpe?g|gif|webp|svg|bmp|tiff?)(?:[&#][^\s"'<>)]*)?/i;
const WECHAT_IMAGE_CDN_RE = /\bhttps?:\/\/[^\s"'<>)]*(?:mmbiz\.qpic\.cn|mmbiz\.qlogo\.cn|mmecoa\.qpic\.cn)[^\s"'<>)]*/i;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*]\(\s*<?https?:\/\/[^)\s>]+/i;
const HTML_IMAGE_RE = /<img\b[^>]*\bsrc\s*=\s*["']?https?:\/\//i;

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
export const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

// ---- XML Helpers ----
export function findAll(el, ns, tag) {
  const r = [];
  if (!el) return r;
  for (const c of elementChildren(el)) if (c.localName === tag && c.namespaceURI === ns) r.push(c);
  return r;
}
export function findOne(el, ns, tag) {
  if (!el) return null;
  for (const c of elementChildren(el)) if (c.localName === tag && c.namespaceURI === ns) return c;
  return null;
}
export function findDeep(el, ns, tag) {
  if (!el) return null;
  if (el.localName === tag && el.namespaceURI === ns) return el;
  for (const c of elementChildren(el)) { const f = findDeep(c, ns, tag); if (f) return f; }
  return null;
}
export function wattr(el, name) {
  if (!el) return '';
  return el.getAttributeNS(W, name) || el.getAttribute('w:' + name) || el.getAttribute(name) || '';
}
export function rattr(el, name) {
  if (!el) return '';
  return el.getAttributeNS(R, name) || el.getAttribute('r:' + name) || '';
}
export function esc(t) {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
export function escAttr(t) {
  return t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function elementChildren(el) {
  if (!el) return [];
  if (el.children) return Array.from(el.children);
  return Array.from(el.childNodes || []).filter(n => n.nodeType === 1);
}

function readOnOff(el) {
  if (!el) return undefined;
  const v = wattr(el, 'val');
  if (v === '0' || /^false$/i.test(v) || /^off$/i.test(v)) return false;
  return true;
}

function readSpacing(spacingEl) {
  const out = {};
  if (!spacingEl) return out;
  for (const k of ['before', 'after', 'beforeLines', 'afterLines', 'line', 'lineRule']) {
    const v = wattr(spacingEl, k);
    if (v !== '') out[k] = v;
  }
  return out;
}

function readPPr(pPr) {
  const out = { spacing: {} };
  if (!pPr) return out;

  out.spacing = readSpacing(findOne(pPr, W, 'spacing'));
  const contextualSpacing = readOnOff(findOne(pPr, W, 'contextualSpacing'));
  if (contextualSpacing !== undefined) out.contextualSpacing = contextualSpacing;
  const widowControl = readOnOff(findOne(pPr, W, 'widowControl'));
  if (widowControl !== undefined) out.widowControl = widowControl;
  const numPr = findOne(pPr, W, 'numPr');
  if (numPr) {
    out.numPr = true;
    // numId 指向 numbering.xml 里的列表定义，是还原项目符号（•/◦/–）的唯一线索。
    // 只记 id，符号解析交给 parseDocxNumbering —— readPPr 不该依赖另一个 zip 条目。
    const numIdEl = findOne(numPr, W, 'numId');
    const numId = numIdEl ? wattr(numIdEl, 'val') : '';
    if (numId) out.numId = numId;
    const ilvlEl = findOne(numPr, W, 'ilvl');
    const ilvl = ilvlEl ? wattr(ilvlEl, 'val') : '';
    if (ilvl) out.ilvl = ilvl;
  }
  if (findOne(pPr, W, 'outlineLvl')) out.outlineLevel = true;

  const jc = findOne(pPr, W, 'jc');
  if (jc) out.align = wattr(jc, 'val') || 'left';
  return out;
}

function mergePPr(base, next) {
  return {
    ...base,
    ...next,
    spacing: { ...(base && base.spacing ? base.spacing : {}), ...(next && next.spacing ? next.spacing : {}) },
    numPr: Boolean((base && base.numPr) || (next && next.numPr)),
    numId: (next && next.numId) || (base && base.numId) || '',
    ilvl: (next && next.ilvl) || (base && base.ilvl) || '',
    outlineLevel: Boolean((base && base.outlineLevel) || (next && next.outlineLevel)),
  };
}

function normalizeStyleText(v) {
  return String(v || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

function compactStyleText(v) {
  return normalizeStyleText(v).replace(/\s+/g, '');
}

function looksLikeHeadingStyle(styleId, styleName) {
  const name = normalizeStyleText(styleName);
  const id = compactStyleText(styleId);
  return /^heading\b/.test(name) || /^标题\s*\d*/.test(name) ||
    /^heading\d*$/.test(id) || /^title\d*$/.test(id);
}

function looksLikeListStyle(styleId, styleName) {
  const name = normalizeStyleText(styleName);
  const id = compactStyleText(styleId);
  return /^list\b/.test(name) || /^(列表|清单)/.test(name) ||
    /^list/.test(id) || /^(列表|清单)/.test(id);
}

// 解析 word/numbering.xml → { numId: { absId, fmt, text, color, start, startOverride } }。
// 飞书/Word 导出把项目符号的字形（• ◦ –）、有序列表的序号格式与起始值都放在这里，正文段落
// 只留一个 numId 引用；不读它就只能拿到「这是列表」这个布尔，符号和序号无从还原。
// 只取每个 abstractNum 的首个 <w:lvl>（lvl 0）：公众号正文不做多级缩进，嵌套层级统一按一级处理。
export function parseDocxNumbering(numberingDom) {
  const root = numberingDom && (numberingDom.documentElement || numberingDom);
  const map = {};
  if (!root) return map;

  const abstracts = {};
  for (const abs of findAll(root, W, 'abstractNum')) {
    const id = wattr(abs, 'abstractNumId');
    const lvl = findOne(abs, W, 'lvl');
    if (!id || !lvl) continue;
    const rPr = findOne(lvl, W, 'rPr');
    abstracts[id] = {
      absId: id,
      fmt: wattr(findOne(lvl, W, 'numFmt'), 'val'),
      text: wattr(findOne(lvl, W, 'lvlText'), 'val'),
      color: rPr ? wattr(findOne(rPr, W, 'color'), 'val') : '',
      start: readListNumber(findOne(lvl, W, 'start')) ?? 1,
    };
  }

  for (const num of findAll(root, W, 'num')) {
    const numId = wattr(num, 'numId');
    const absId = wattr(findOne(num, W, 'abstractNumId'), 'val');
    if (!numId || !abstracts[absId]) continue;
    const override = findAll(num, W, 'lvlOverride').find(o => (wattr(o, 'ilvl') || '0') === '0');
    const startOverride = override ? readListNumber(findOne(override, W, 'startOverride')) : null;
    map[numId] = { ...abstracts[absId], startOverride };
  }
  return map;
}

function readListNumber(el) {
  const n = parseInt(wattr(el, 'val'), 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function parseDocxStyles(stylesDom) {
  const root = stylesDom && (stylesDom.documentElement || stylesDom);
  const empty = { docDefaults: { spacing: {} }, styles: {} };
  if (!root) return empty;

  const docDefaults = findOne(root, W, 'docDefaults');
  const pPrDefault = findOne(findOne(docDefaults, W, 'pPrDefault'), W, 'pPr');
  const out = { docDefaults: readPPr(pPrDefault), styles: {} };

  for (const style of findAll(root, W, 'style')) {
    const type = wattr(style, 'type');
    if (type && type !== 'paragraph') continue;
    const id = wattr(style, 'styleId');
    if (!id) continue;
    out.styles[id] = {
      id,
      type,
      name: wattr(findOne(style, W, 'name'), 'val'),
      basedOn: wattr(findOne(style, W, 'basedOn'), 'val'),
      pPr: readPPr(findOne(style, W, 'pPr')),
    };
  }
  return out;
}

function resolveDocxStyle(styleSheet, styleId) {
  const sheet = styleSheet || { docDefaults: { spacing: {} }, styles: {} };
  const seen = new Set();
  const chain = [];
  let cur = styleId;
  while (cur && !seen.has(cur) && sheet.styles && sheet.styles[cur]) {
    seen.add(cur);
    chain.unshift(sheet.styles[cur]);
    cur = sheet.styles[cur].basedOn;
  }

  let pPr = sheet.docDefaults || { spacing: {} };
  for (const style of chain) pPr = mergePPr(pPr, style.pPr || { spacing: {} });

  const own = styleId && sheet.styles ? sheet.styles[styleId] : null;
  return {
    id: styleId || '',
    name: own ? own.name : '',
    basedOn: own ? own.basedOn : '',
    chain: chain.map(s => s.id),
    pPr,
  };
}

// ---- Run-level helpers ----
function extractRunProps(r) {
  const rPr = findOne(r, W, 'rPr');
  let bold = false, hl = false, sz = '', color = '';
  if (rPr) {
    const bEl = findOne(rPr, W, 'b');
    if (bEl) { const v = wattr(bEl, 'val'); if (v !== '0' && v !== 'false') bold = true; }
    const rStyle = findOne(rPr, W, 'rStyle');
    if (rStyle && /strong/i.test(wattr(rStyle, 'val'))) bold = true;
    const shd = findOne(rPr, W, 'shd');
    if (shd) { const fill = wattr(shd, 'fill'); if (fill && !/^(auto|ffffff|FFFFFF)$/i.test(fill)) hl = true; }
    if (findOne(rPr, W, 'highlight')) hl = true;
    const s = findOne(rPr, W, 'sz');
    if (s) sz = wattr(s, 'val');
    const c = findOne(rPr, W, 'color');
    if (c) color = wattr(c, 'val');
  }
  return { bold, hl, sz, color };
}

// 同一 w:r 里文字、绘图和软换行可以交错。按原序收集，让段落层再按换行拆分。
function collectRunSegments(r) {
  const segments = [];
  let buf = '';
  const flush = () => { if (buf) { segments.push({ text: buf }); buf = ''; } };
  for (const c of elementChildren(r)) {
    if (c.namespaceURI !== W) continue;
    switch (c.localName) {
      case 't': buf += c.textContent || ''; break;
      case 'br': flush(); segments.push({ br: true }); break;
      case 'drawing': flush(); segments.push({ drawing: c }); break;
      case 'tab': buf += ' '; break;
      case 'noBreakHyphen': buf += '-'; break;
      case 'softHyphen': break;
      case 'sym': {
        const ch = wattr(c, 'char');
        if (ch) { const n = parseInt(ch, 16); if (!isNaN(n)) buf += String.fromCodePoint(n); }
        break;
      }
    }
  }
  flush();
  return segments;
}

function drawingRun(drw, ridToFile) {
  const blip = findDeep(drw, A, 'blip');
  const embed = blip ? rattr(blip, 'embed') : '';
  const ext = findDeep(drw, WP, 'extent');
  let w = '100%';
  let aspect = 0; // 显示宽高比 cx/cy（>1 横图 / <1 纵图 / ≈1 方形=二维码）；0=未知
  let wpx = 0; // Word 所见显示宽度（EMU→CSS px）；表格内图片按此渲染才能与 Word 一致
  if (ext) {
    const cx = parseInt(ext.getAttribute('cx') || '0');
    const cy = parseInt(ext.getAttribute('cy') || '0');
    if (cx > 0) w = Math.min(100, Math.round(cx / 5486400 * 100)) + '%';
    if (cx > 0) wpx = Math.round(cx / 9525);
    if (cx > 0 && cy > 0) aspect = cx / cy;
  }
  return { type: 'img', file: ridToFile[embed] || '', w, aspect, wpx };
}

function visitRun(r, ctx, runs, ridToFile) {
  // Field-code state transitions (begin / separate / end)
  const fldChar = findOne(r, W, 'fldChar');
  if (fldChar) {
    const t = wattr(fldChar, 'fldCharType');
    if (t === 'begin') { ctx.fieldState = 'instruction'; ctx.fieldInstr = ''; ctx.fieldHref = ''; return; }
    if (t === 'separate') {
      const m = ctx.fieldInstr.match(/HYPERLINK\s+"([^"]+)"/i) || ctx.fieldInstr.match(/HYPERLINK\s+(\S+)/i);
      if (m) ctx.fieldHref = m[1].replace(/&amp;/g, '&');
      ctx.fieldState = ctx.fieldHref ? 'result' : 'none';
      return;
    }
    if (t === 'end') { ctx.fieldState = 'none'; ctx.fieldInstr = ''; ctx.fieldHref = ''; return; }
  }
  const instrText = findOne(r, W, 'instrText');
  if (instrText) {
    if (ctx.fieldState === 'instruction') ctx.fieldInstr += instrText.textContent || '';
    return;
  }

  const segments = collectRunSegments(r);
  if (!segments.length) return;

  const href = (ctx.fieldState === 'result' && ctx.fieldHref) ? ctx.fieldHref : ctx.linkHref;
  const props = extractRunProps(r);

  for (const seg of segments) {
    if (seg.drawing) {
      runs.push(drawingRun(seg.drawing, ridToFile));
    } else if (ctx.fieldState === 'instruction') {
      continue;
    } else if (seg.br) {
      runs.push({ type: 'br' });
    } else if (href) {
      // 链接只留加粗（颜色、字号跟渲染器的链接样式走）；Word 里标粗的链接排出来也得是粗的。
      runs.push({ type: 'link', text: seg.text, href, ...(props.bold ? { bold: true } : {}) });
    } else {
      runs.push({ type: 'txt', text: seg.text, bold: props.bold, hl: props.hl, sz: props.sz, color: props.color });
    }
  }
}

// Recursive walker — transparently descends through <w:sdt>, <w:smartTag>,
// <w:ins>, <w:fldSimple>, <mc:AlternateContent>, etc. so we never lose
// runs hidden inside wrapper elements (common in WPS / 飞书 / 腾讯文档 exports).
function walkParagraph(node, ctx, runs, ridToFile, ridToUrl) {
  for (const child of elementChildren(node)) {
    if (child.namespaceURI === W) {
      const tag = child.localName;
      if (tag === 'pPr' || tag === 'sdtPr' || tag === 'sdtEndPr' || tag === 'rPr') continue;
      if (tag === 'del') continue; // skip tracked deletions
      if (tag === 'r') { visitRun(child, ctx, runs, ridToFile); continue; }
      if (tag === 'hyperlink') {
        const rid = rattr(child, 'id');
        const href = ridToUrl[rid] || '';
        const prev = ctx.linkHref;
        if (href) ctx.linkHref = href;
        walkParagraph(child, ctx, runs, ridToFile, ridToUrl);
        ctx.linkHref = prev;
        continue;
      }
      if (tag === 'fldSimple') {
        const instr = wattr(child, 'instr') || '';
        const m = instr.match(/HYPERLINK\s+"([^"]+)"/i) || instr.match(/HYPERLINK\s+(\S+)/i);
        const prev = ctx.linkHref;
        if (m) ctx.linkHref = m[1].replace(/&amp;/g, '&');
        walkParagraph(child, ctx, runs, ridToFile, ridToUrl);
        ctx.linkHref = prev;
        continue;
      }
      // Default: recurse through any other w:* wrapper (sdt, sdtContent,
      // smartTag, ins, customXml*, bookmark*, permStart/End, etc.)
      walkParagraph(child, ctx, runs, ridToFile, ridToUrl);
    } else if (child.namespaceURI === MC && child.localName === 'AlternateContent') {
      let pick = null;
      for (const c of elementChildren(child)) {
        if (c.localName === 'Choice') { pick = c; break; }
      }
      if (!pick) {
        for (const c of elementChildren(child)) {
          if (c.localName === 'Fallback') { pick = c; break; }
        }
      }
      if (pick) walkParagraph(pick, ctx, runs, ridToFile, ridToUrl);
    } else {
      walkParagraph(child, ctx, runs, ridToFile, ridToUrl);
    }
  }
}

// Build a Paragraph data object from a list of runs and shared block-level
// properties. Heading/outline flags are passed in so split paragraphs can
// downgrade trailing slices to plain body text.
function buildParagraph(runs, base) {
  runs = convertRuns(runs);
  const text = runs.filter(r => r.type !== 'img' && r.type !== 'br').map(r => r.text || '').join('');
  const textRuns = runs.filter(r => r.type === 'txt');
  return {
    align: base.align,
    runs,
    text,
    hasImg: runs.some(r => r.type === 'img'),
    isEmpty: !runs.some(r => r.type === 'img') && !text.trim(),
    isList: base.isList,
    listMarker: base.listMarker || '',
    listMarkerColor: base.listMarkerColor || '',
    styleId: base.styleId,
    styleName: base.styleName,
    styleChain: base.styleChain,
    isListStyle: base.isListStyle,
    contextualSpacing: base.contextualSpacing,
    spacing: base.spacing,
    hasHL: runs.some(r => r.hl),
    hasOutlineLevel: base.hasOutlineLevel,
    hasHeadingStyle: base.hasHeadingStyle,
    allBold: textRuns.length > 0 && textRuns.every(r => r.bold),
    fontSizes: [...new Set(textRuns.filter(r => r.sz).map(r => r.sz))],
  };
}

// ---- Generic Paragraph Data Extraction ----
// Returns one or more Paragraph objects. WPS-exported docx files often pack
// multiple visual paragraphs into a single <w:p> with <w:br/> separators —
// we split on those breaks so downstream rendering treats each line as its
// own paragraph. Heading/outline style applies to the first non-empty slice.
export function extractParagraph(p, ridToFile, ridToUrl, styleSheet = null, listMarkerFor = null) {
  const pPr = findOne(p, W, 'pPr');
  let align = 'left', isList = false, hasOutlineLevel = false, hasHeadingStyle = false;
  let styleId = '', styleName = '', isListStyle = false, contextualSpacing = false, spacing = {}, styleChain = [];

  const directPPr = readPPr(pPr);
  if (pPr) {
    const ps = findOne(pPr, W, 'pStyle');
    styleId = ps ? wattr(ps, 'val') : '';
  }
  const resolvedStyle = resolveDocxStyle(styleSheet, styleId);
  const effectivePPr = mergePPr(resolvedStyle.pPr || { spacing: {} }, directPPr);
  styleName = resolvedStyle.name || '';
  styleChain = resolvedStyle.chain || [];
  align = effectivePPr.align || 'left';
  isListStyle = looksLikeListStyle(styleId, styleName);
  isList = Boolean(effectivePPr.numPr || isListStyle);
  hasOutlineLevel = Boolean(effectivePPr.outlineLevel);
  hasHeadingStyle = looksLikeHeadingStyle(styleId, styleName);
  contextualSpacing = Boolean(effectivePPr.contextualSpacing);
  spacing = effectivePPr.spacing || {};
  const { marker: listMarker, markerColor: listMarkerColor } = listMarkerFor
    ? listMarkerFor(effectivePPr.numId, effectivePPr.ilvl)
    : NO_LIST_MARKER;

  const runs = [];
  const ctx = { fieldState: 'none', fieldInstr: '', fieldHref: '', linkHref: '' };
  walkParagraph(p, ctx, runs, ridToFile, ridToUrl);

  const base = {
    align, isList, listMarker, listMarkerColor, styleId, styleName, styleChain, isListStyle,
    contextualSpacing, spacing, hasOutlineLevel, hasHeadingStyle
  };
  if (!runs.some(r => r.type === 'br')) {
    return [buildParagraph(runs, base)];
  }

  const groups = [];
  let cur = [];
  for (const r of runs) {
    if (r.type === 'br') { groups.push(cur); cur = []; } else { cur.push(r); }
  }
  groups.push(cur);

  // 用段落本身的空段判定，保留软换行、制表符和空白链接，但只让首个有图或文字的切片继承标题。
  const parts = groups.map(g => buildParagraph(g, base));
  const firstContent = parts.find(p => !p.isEmpty);
  const firstWithRuns = parts.find(p => p.runs.length);
  // 标题样式随内容走，正文起点等结构判断仍以原先首个含 run 的切片为准。
  if (firstWithRuns?.isEmpty && (hasHeadingStyle || hasOutlineLevel)) {
    firstWithRuns.structuralHeading = true;
    if (firstContent) firstContent.structuralHeading = false;
  }
  for (const part of parts) {
    if (part !== firstContent) {
      part.hasOutlineLevel = false;
      part.hasHeadingStyle = false;
    }
    // 列表符号沿用原来的位置，同一列表项内软换行不重复编号。
    if (part !== firstWithRuns) {
      part.listMarker = '';
      part.listMarkerColor = '';
    }
  }
  return parts;
}

// ---- DOCX Infrastructure ----
// Note: parseDocx depends on JSZip (global) and DOMParser: the browser's, or the
// ones render-service/layout.mjs installs (globalThis.JSZip, dom-parser.mjs).
export async function parseDocx(file) {
  const zip = await JSZip.loadAsync(file);

  // Some writers (Windows tooling, older Pages/Keynote exports, WPS variants)
  // store zip entries with backslashes or unusual casing instead of the
  // spec-required forward-slash lowercased form. JSZip does exact-match
  // lookups, so we build a normalized index once and resolve every lookup
  // through it — forward slashes, backslashes, and case all collapse to a
  // single canonical key.
  const canonicalize = (k) => k.replace(/\\/g, '/').toLowerCase();
  const zipIndex = {};
  for (const key of Object.keys(zip.files)) {
    zipIndex[canonicalize(key)] = zip.files[key];
  }
  const zipFile = (p) => {
    const entry = zipIndex[canonicalize(p)];
    return entry && !entry.dir ? entry : null;
  };

  const relsEntry = zipFile('word/_rels/document.xml.rels');
  const docEntry = zipFile('word/document.xml');
  if (!relsEntry) {
    console.warn('[docx] 缺少 word/_rels/document.xml.rels，zip keys:', Object.keys(zip.files).slice(0, 20).join(', '));
    throw new Error('文件格式不兼容，请用 Word 打开后另存为 .docx 重试');
  }
  if (!docEntry) throw new Error('文件格式不兼容，请用 Word 打开后另存为 .docx 重试');

  const relsXml = await relsEntry.async('string');
  const relsDom = new DOMParser().parseFromString(relsXml, 'text/xml');
  const ridToFile = {}, ridToUrl = {};
  for (const rel of relsDom.querySelectorAll('Relationship')) {
    const rid = rel.getAttribute('Id'), target = rel.getAttribute('Target');
    const rtype = rel.getAttribute('Type') || '';
    if (rtype.includes('image')) ridToFile[rid] = target.replace('media/', '');
    else if (rtype.includes('hyperlink')) ridToUrl[rid] = (target || '').replace(/&amp;/g, '&');
  }

  // imgCache values are strings usable as <img src>. Two paths:
  //  (1) SERVER-STRIPPED DOCX: the backend removes word/media/* and injects
  //      word/_fbif_imageUrls.json pointing to cached URLs. We use those
  //      URLs verbatim — browser fetches images in parallel via HTTP/2,
  //      so text renders before all image bytes arrive (big UX win for
  //      14 MB .doc uploads where server-to-client bandwidth dominates).
  //  (2) LOCAL DOCX: images embedded in word/media/*. We read each as a
  //      Blob and expose via URL.createObjectURL — zero base64 encoding,
  //      parseDocx stays at ~0.1 s regardless of image count.
  // Downstream uploader (uploader.js) materializes blob: / http(s): URLs
  // to base64 only at copy time (OSS upload) — quality is never touched.
  const imgCache = {};
  const urlsEntry = zipFile('word/_fbif_imageUrls.json');
  let externalUrls = null;
  if (urlsEntry) {
    try {
      externalUrls = JSON.parse(await urlsEntry.async('string'));
    } catch (e) {
      externalUrls = null;
    }
  }
  if (externalUrls) {
    for (const fn of Object.values(ridToFile)) {
      if (externalUrls[fn]) imgCache[fn] = siteURL(externalUrls[fn]); // 服务端给的 /api/doc-cache/… 按页面挂的路径取
    }
  } else {
    await Promise.all(Object.values(ridToFile).map(async (fn) => {
      const entry = zipFile('word/media/' + fn);
      if (!entry) return;
      const blob = await entry.async('blob');
      const mime = EXT_TO_MIME[(fn.split('.').pop() || '').toLowerCase()] || blob.type || 'image/png';
      const typed = blob.type === mime ? blob : blob.slice(0, blob.size, mime);
      imgCache[fn] = URL.createObjectURL(typed);
    }));
  }

  const docXml = await docEntry.async('string');
  const docDom = new DOMParser().parseFromString(docXml, 'text/xml');
  const stylesEntry = zipFile('word/styles.xml');
  const styleSheet = stylesEntry
    ? parseDocxStyles(new DOMParser().parseFromString(await stylesEntry.async('string'), 'text/xml'))
    : parseDocxStyles(null);
  const numberingEntry = zipFile('word/numbering.xml');
  const numbering = numberingEntry
    ? parseDocxNumbering(new DOMParser().parseFromString(await numberingEntry.async('string'), 'text/xml'))
    : null;
  const listMarkerFor = createListMarkers(numbering);
  const body = findOne(docDom.documentElement, W, 'body');
  const paragraphs = [];
  collectBlockParagraphs(body, ridToFile, ridToUrl, paragraphs, styleSheet, listMarkerFor);

  return { paragraphs, imgCache };
}

// Walk block-level content collecting paragraphs. Descends into tables
// (flattening cells row-by-row), sdt wrappers, and mc:AlternateContent
// so table text and SDT-wrapped paragraphs aren't silently dropped.
function collectBlockParagraphs(container, ridToFile, ridToUrl, out, styleSheet = null, listMarkerFor = null) {
  for (const child of elementChildren(container)) {
    if (child.namespaceURI === W) {
      const tag = child.localName;
      if (tag === 'p') {
        out.push(...extractParagraph(child, ridToFile, ridToUrl, styleSheet, listMarkerFor));
        continue;
      }
      if (tag === 'tbl') {
        out.push(buildTableBlock(child, ridToFile, ridToUrl, styleSheet, listMarkerFor));
        continue;
      }
      // Skip metadata / bookkeeping elements that never hold content.
      if (tag === 'sectPr' || tag === 'tblPr' || tag === 'tblGrid' ||
          tag === 'trPr' || tag === 'tcPr' || tag === 'sdtPr' ||
          tag === 'sdtEndPr' || tag === 'bookmarkStart' ||
          tag === 'bookmarkEnd' || tag === 'proofErr') continue;
      // Other w:* wrappers (sdt, sdtContent, ins, etc.) — recurse.
      collectBlockParagraphs(child, ridToFile, ridToUrl, out, styleSheet, listMarkerFor);
    } else if (child.namespaceURI === MC && child.localName === 'AlternateContent') {
      let pick = null;
      for (const c of elementChildren(child)) { if (c.localName === 'Choice') { pick = c; break; } }
      if (!pick) for (const c of elementChildren(child)) { if (c.localName === 'Fallback') { pick = c; break; } }
      if (pick) collectBlockParagraphs(pick, ridToFile, ridToUrl, out, styleSheet, listMarkerFor);
    } else {
      collectBlockParagraphs(child, ridToFile, ridToUrl, out, styleSheet, listMarkerFor);
    }
  }
}

// Build a structured table block from a <w:tbl>. The block keeps the row/cell
// grid (lost by the old flatten-into-paragraphs path) so renderers can emit a
// real <table>. Each cell reuses collectBlockParagraphs to gather its own
// paragraphs, then flattens their runs into one runs array (paragraph breaks
// become {type:'br'}). The first row is marked header when the table's tblLook
// opts in (w:firstRow="1") — Word's standard heading-row signal. The block
// carries the same fallback fields a paragraph has so downstream paragraph
// scans (classifyDocxArticle) see a safe, non-empty, non-heading element.
export function buildTableBlock(tbl, ridToFile, ridToUrl, styleSheet = null, listMarkerFor = null) {
  let headerRow = false;
  const tblPr = findOne(tbl, W, 'tblPr');
  if (tblPr) {
    const look = findOne(tblPr, W, 'tblLook');
    if (look && wattr(look, 'firstRow') === '1') headerRow = true;
  }
  // 列宽（twips，来自 <w:tblGrid><w:gridCol w="..">）。可选附加字段：渲染器决定是否消费
  // （FoodTalks 系列信息表按此设左窄右宽列宽；公众号/网站渲染器忽略——红线#19 不受影响）。
  const colWidths = [];
  const grid = findOne(tbl, W, 'tblGrid');
  if (grid) {
    for (const gc of findAll(grid, W, 'gridCol')) {
      const cw = parseInt(wattr(gc, 'w') || '0', 10);
      colWidths.push(cw > 0 ? cw : 0);
    }
  }
  const rows = [];
  let anyImg = false;
  for (const tr of findAll(tbl, W, 'tr')) {
    const cells = [];
    for (const tc of findAll(tr, W, 'tc')) {
      const cellParas = [];
      collectBlockParagraphs(tc, ridToFile, ridToUrl, cellParas, styleSheet, listMarkerFor);
      const runs = [];
      const appendRuns = part => {
        if (runs.length) runs.push({ type: 'br' });
        for (const run of part) runs.push(run);
      };
      for (const block of cellParas) {
        if (block.hasImg) anyImg = true;
        if (block.type === 'table') {
          // 外格只存一列 runs。内表已递归处理完，依次接入每个非空格的内容。
          for (const row of block.rows) {
            for (const cell of row) if (cell.runs.length) appendRuns(cell.runs);
          }
        } else {
          appendRuns(block.runs);
        }
      }
      cells.push({ runs, header: headerRow && rows.length === 0 });
    }
    if (cells.length) rows.push(cells);
  }
  return {
    type: 'table', rows, colWidths,
    // 段落兜底字段：让下游段落扫描零改动也不崩（isEmpty/isHeading 安全默认）。
    align: 'left', runs: [], text: '', hasImg: anyImg, isEmpty: false,
    isList: false, listMarker: '', listMarkerColor: '', styleId: '', styleName: '', styleChain: [],
    isListStyle: false, contextualSpacing: false, spacing: {},
    hasHL: false, hasOutlineLevel: false, hasHeadingStyle: false,
    allBold: false, fontSizes: [],
  };
}

// ---- Markdown Utilities ----
// Splits `text` on ** and emits txt runs with the correct bold flag. The
// `startBold` param lets callers carry bold state across a boundary that
// doesn't go through this function (e.g. a [link](url) token sits between
// two pushBoldSplit calls). Returns the bold state AFTER this chunk so the
// next chunk can resume. Without this, `**A [link](url) B**` loses bold on
// B because each chunk otherwise starts from bold=false.
function pushBoldSplit(runs, text, startBold = false) {
  const parts = text.split(/\*\*/);
  let bold = startBold;
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]) runs.push({ type: 'txt', text: parts[i], bold });
    if (i < parts.length - 1) bold = !bold;
  }
  return bold;
}

export function parseMdRuns(text) {
  text = text.replace(/\s*\n\s*/g, '');
  const runs = [];
  // Match [display text](url) — url is any non-space, non-`)` sequence.
  const re = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let lastIdx = 0;
  let m;
  let curBold = false;
  while ((m = re.exec(text)) !== null) {
    const before = text.slice(lastIdx, m.index);
    if (before) curBold = pushBoldSplit(runs, before, curBold);
    // [**字**](url)：星号写在链接文字里也是加粗，星号不留在字上。
    const inner = /^\*\*([\s\S]+)\*\*$/.exec(m[1]);
    runs.push({ type: 'link', text: inner ? inner[1] : m[1], href: m[2], bold: curBold || !!inner });
    lastIdx = m.index + m[0].length;
  }
  const rest = text.slice(lastIdx);
  if (rest) pushBoldSplit(runs, rest, curBold);
  return convertRuns(runs);
}

export function normalizeClipboardTextForMarkdown(text) {
  const body = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!body) return '';
  const lines = body.split('\n').map(line => line.trim()).filter(Boolean);
  return lines.join('\n\n');
}

function normalizePlainTextLine(text) {
  return tidyPlainTextChineseSpacing(convertText(String(text || '').trim(), { locale: 'zh' }));
}

function nonEmptyClipboardLines(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

function isLikelyArticleTitle(line) {
  const text = String(line || '').trim().replace(/^#+\s*/, '');
  if (text.length < 6 || text.length > 80) return false;
  if (/^(作者|撰文|撰稿|来源|出品|编辑|责编)[：:/|｜]/.test(text)) return false;
  return /[？?！!]$/.test(text) || /^(为什么|怎么|如何|谁|什么|哪|年营收|独家|深度)/.test(text);
}

export function looksLikeArticleClipboardText(text) {
  const lines = nonEmptyClipboardLines(text);
  if (lines.length < 4) return false;
  if (!isLikelyArticleTitle(lines[0])) return false;
  return lines.slice(1, 5).some(line => /^(作者|撰文|撰稿|文)[：:/|｜]\s*\S+/.test(line));
}

// 行首的 Markdown 记号：标题、引用去掉；无序列表换成与 Word 列表同一个「•」；「1.」本来就是字，留着。
export function markdownLineBody(line) {
  return String(line || '').trim()
    .replace(/^>\s?/, '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^[-*+]\s+/, '• ');
}

// .md 文件按 Markdown 认结构（三个模板的 .md 导入共用；智能体交的 Markdown 也走这里，红线 51）：
// 标题行、列表每一项、引用、分隔线、单独一行的图片各自成段，别的照空行分段（段内换行原样交给模板）。
// 块：{ k: 'title', text } 开头那行一级标题＝文章标题｜{ k: 'h', level, text } 小标题（记号去掉）｜
// { k: 'li', text } 列表项（无序换成「•」，「1.」留着）｜{ k: 'bq', text } 引用（记号去掉，连着几行用换行接）｜
// { k: 'p', text } 别的。
const MD_FILE_HEADING_RE = /^(#{1,6})\s+(.*?)(?:\s+#+)?$/;
const MD_FILE_RULE_RE = /^([-*_])(?:\s*\1){2,}$/;
const MD_FILE_BULLET_RE = /^[-*+]\s+(.+)$/;
const MD_FILE_ORDERED_RE = /^\d{1,3}[.)]\s+\S/;
const MD_FILE_QUOTE_RE = /^>\s?(.*)$/;
// Markdown 图片 `![说明](地址)`：.md 切块和各模板认图都用这一个（地址可以是空的，要不要空地址由调用方定）。
const MD_IMAGE_SOURCE = String.raw`!\[([^\]]*)\]\(([^)]*)\)`;
const MD_IMAGE_LINE_RE = new RegExp('^' + MD_IMAGE_SOURCE + '$');
const MD_INLINE_IMAGE_RE = new RegExp(MD_IMAGE_SOURCE, 'g');

// 整段就是一张图时返回 { alt, src }，否则 null。
export function markdownImageLine(text) {
  const m = MD_IMAGE_LINE_RE.exec(String(text || ''));
  return m ? { alt: m[1], src: m[2] } : null;
}

export function stripMarkdownImages(text) {
  return String(text || '').replace(MD_INLINE_IMAGE_RE, '');
}

export function markdownFileBlocks(text) {
  const blocks = [];
  let para = [];
  let quote = null;
  const flush = () => {
    if (para.length) blocks.push({ k: 'p', text: para.join('\n') });
    para = [];
    quote = null;
  };
  for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    let m;
    if ((m = line.match(MD_FILE_QUOTE_RE))) {
      if (quote) { quote.text += '\n' + m[1].trim(); continue; }
      flush();
      quote = { k: 'bq', text: m[1].trim() };
      blocks.push(quote);
      continue;
    }
    if (MD_FILE_RULE_RE.test(line) || markdownImageLine(line)?.src) {
      flush();
      blocks.push({ k: 'p', text: line });
      continue;
    }
    if ((m = line.match(MD_FILE_HEADING_RE))) {
      flush();
      if (m[2]) blocks.push({ k: 'h', level: m[1].length, text: m[2] });
      continue;
    }
    if ((m = line.match(MD_FILE_BULLET_RE))) {
      flush();
      blocks.push({ k: 'li', text: '• ' + m[1] });
      continue;
    }
    if (MD_FILE_ORDERED_RE.test(line)) {
      flush();
      blocks.push({ k: 'li', text: line });
      continue;
    }
    if (quote) flush();
    para.push(line);
  }
  flush();
  if (blocks[0] && blocks[0].k === 'h' && blocks[0].level === 1) blocks[0] = { k: 'title', text: blocks[0].text };
  return blocks;
}

// markdownFileTitle：开头那行一级标题的字（没有回空串）。
export function markdownFileTitle(blocks) {
  const first = blocks && blocks[0];
  return first && first.k === 'title' ? markdownPlainText(first.text) : '';
}

// 标题里的 Markdown 行内记号（加粗、链接）只留字。
export function markdownPlainText(text) {
  return parseMdRuns(String(text || '')).map(run => run.text || '').join('').trim();
}

const MD_INLINE_RE = /\*\*[^*]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)/;
// 标题、列表行不算正文段，不拿来判断这篇靠什么分段。
const CLIPBOARD_NON_BODY_LINE_RE = /^(#{1,6}\s|[-*+•·]\s|\d{1,3}[.、)）]\s?)/;

// 粘贴的文字常是 AI 答复点「复制」得到的 Markdown：记号按 Markdown 认，不原样排出来；
// 没有行内记号的行照纯文字转标点（网址在链接里，不会被转成全角括号）。
function clipboardLineRuns(raw) {
  const body = markdownLineBody(raw);
  if (!MD_INLINE_RE.test(body)) {
    const text = normalizePlainTextLine(body);
    return text ? [{ type: 'txt', text }] : [];
  }
  return parseMdRuns(body).map(run => (run.type === 'txt' ? { ...run, text: tidyPlainTextChineseSpacing(run.text) } : run));
}

// 锚文字与正文同样转标点、理空格后再认（认法在 clipboard-links.js，与框里画蓝字同一个）。
// 链接只挂在普通字上，Markdown 已写成链接的那段原样留着。
function linkRuns(blocks, links) {
  const anchors = (links || []).map(link => ({
    text: normalizePlainTextLine(link && link.text),
    href: String(link && link.href || ''),
  }));
  const ranges = linkRanges(blocks.map(block => block.runs.map(run => run.text).join('')), anchors);
  blocks.forEach((block, i) => {
    const runs = [];
    let start = 0;
    for (const run of block.runs) {
      const end = start + run.text.length;
      let pos = start;
      for (const range of run.type === 'txt' ? ranges[i] : []) {
        const from = Math.max(range.start, pos);
        const to = Math.min(range.end, end);
        if (from >= to) continue;
        if (from > pos) runs.push({ ...run, text: run.text.slice(pos - start, from - start) });
        runs.push({ ...run, type: 'link', text: run.text.slice(from - start, to - start), href: range.href });
        pos = to;
      }
      if (pos < end) runs.push({ ...run, text: run.text.slice(pos - start) });
      start = end;
    }
    block.runs = runs;
  });
}

export function buildClipboardArticleBlocks(text, { links = [] } = {}) {
  const rawLines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const firstContentIndex = rawLines.findIndex(line => String(line || '').trim());
  if (firstContentIndex < 0) return { title: '', blocks: [], source: 'clipboard-text', bodyOnly: true };

  const blocks = [];
  const lines = [];
  let sawContent = false;
  let blankBefore = false;

  for (let i = firstContentIndex; i < rawLines.length; i++) {
    const raw = String(rawLines[i] || '').trim();
    if (!raw) {
      if (sawContent) blankBefore = true;
      continue;
    }
    const runs = clipboardLineRuns(raw);
    if (!runs.length) continue;
    blocks.push({ k: 'txt', runs, blankBefore, compact: true });
    lines.push({ text: raw, blankBefore, body: !CLIPBOARD_NON_BODY_LINE_RE.test(raw) });
    sawContent = true;
    blankBefore = false;
  }
  // 飞书、Word 复制出来的纯文字段间只有一个换行：靠段距分段，每段都留空（红线#18）。
  if (!separatesWithBlankLines(lines)) for (const block of blocks) block.compact = false;

  if (links && links.length) linkRuns(blocks, links);
  return { title: '', displayName: '剪贴板正文', blocks, source: 'clipboard-text', bodyOnly: true };
}

export function hasImageLikeLink(text) {
  const body = String(text || '');
  if (!body) return false;
  return MARKDOWN_IMAGE_RE.test(body) ||
    HTML_IMAGE_RE.test(body) ||
    IMAGE_URL_RE.test(body) ||
    IMAGE_FORMAT_PARAM_RE.test(body) ||
    WECHAT_IMAGE_CDN_RE.test(body);
}

export function formatPlainTextForCopy(text) {
  const body = normalizeClipboardTextForMarkdown(text);
  if (!body) return '';
  return tidyPlainTextChineseSpacing(convertText(body, { locale: 'zh' }));
}

function tidyPlainTextChineseSpacing(text) {
  return String(text || '')
    .replace(/[ \t]+([，。；：？！、）】」』》〉])/g, '$1')
    .replace(/[ \t]+([（【「『《〈])/g, '$1')
    .replace(/([（【「『《〈])[ \t]+/g, '$1')
    .replace(/([，。；：？！、])[ \t]+/g, '$1');
}

export function parseMdFrontmatter(text) {
  let author = '', title = '', content = text;
  const m = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
  if (m) {
    content = m[2];
    const am = m[1].match(/author:\s*"?([^"\n]+)"?/);
    if (am) author = am[1].trim();
    const tm = m[1].match(/^title:\s*"?([^"\n]+)"?/m);
    if (tm) title = tm[1].trim().replace(/"$/, '');
  }
  return { author, title, content };
}
