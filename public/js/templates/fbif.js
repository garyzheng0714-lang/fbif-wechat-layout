// FBIF 公众号排版模板 — CSS class-based rendering
// paragraph-breaks.js 别处都静态 import，这里也静态取，页面里只有一份。
import { isCompactDocxPair } from '../paragraph-breaks.js';
const assetQuery = new URL(import.meta.url).search;
const {
  esc, escAttr, parseMdRuns, parseMdFrontmatter, markdownFileBlocks, markdownFileTitle, markdownPlainText, markdownImageLine,
} = await import('../parser.js' + assetQuery);
const { convertRuns, convertText } = await import('../punctuation.js' + assetQuery);
const { looksLikeGifSource } = await import('../image-utils.mjs' + assetQuery);
const ruleModule = await import('../rule-presets.js' + assetQuery);
const { getRuleNumber, getRuleBoolean } = ruleModule;
const renderContextModule = await import('../render-context.js' + assetQuery);
const {
  createRenderContext, contextRuleConfig, contextRuleBehavior, contextRuleModules, contextAccount,
} = renderContextModule;
const behaviorModule = await import('../rule-behavior.js' + assetQuery);
const { applyBehaviorToElems, normalizeAuthorName, renderBehaviorTemplate } = behaviorModule;
const behaviorUtilsModule = await import('../rule-behavior-utils.js' + assetQuery);
const { tryCompileBehaviorRegex } = behaviorUtilsModule;
// DOCX 内容结构分类在共享模块（公众号与 FoodTalks 网站共用一套，红线#19：
// 两渲染器不互相 import，都只 import 本数据模块）。公众号走默认 opts（consumeAuthorLine
// / classifyReferences 均为 true），golden tea-pyramid 守着输出。
const docxModelModule = await import('../docx-article-model.js' + assetQuery);
const { classifyDocxArticle } = docxModelModule;
// 标题启发式纯函数（网站渲染器也用，红线#19 中性共享模块，不跨渲染器 import）。
const headingDetectModule = await import('../heading-detect.js' + assetQuery);
const { detectHeadingLevel, isBoldHeading, hasLinkRun, docxHeadingSignals, headingLevels } = headingDetectModule;
const tableModule = await import('./shared/table-renderer.js' + assetQuery);
const { renderTable: renderSharedTable } = tableModule;
// 滑动图（红线 50）：中性共享模块，系列模板也用，不跨渲染器 import。
const imageSwipeModule = await import('./shared/image-swipe.js' + assetQuery);
const { groupImageSwipes, renderImageSwipe } = imageSwipeModule;
// 底部追加式区块（统一模型）：中性编排器 + 公众号渲染器（红线 #19：不 import 网站渲染器）。
const blockRenderModule = await import('../blocks/block-render.js' + assetQuery);
const { renderBottomBlocksHtml } = blockRenderModule;
const mpBlocksModule = await import('./mp-blocks.js' + assetQuery);
const { mpBlockRenderers } = mpBlocksModule;
const articleFooterModule = await import('../article-footer-defaults.js' + assetQuery);
const {
  mergeArticleArtifactOverrides,
  prepareBottomBlocksForArticle,
  resolveArticleFooterSelection,
} = articleFooterModule;

// 公众号编辑器认的字写法（leaf + textstyle 两层），三个公众号渲染器共用一份（为什么见该模块）。
const wechatTextModule = await import('./shared/wechat-text.js' + assetQuery);
const { wechatLeaf, wechatTableRunRenderers } = wechatTextModule;
const { renderWechatBottomFooter } = await import('./shared/wechat-bottom-footer.js' + assetQuery);
// 本模板的样式走 class，复制时由 css-inline 内联，所以 leaf 挂 class 而不直接写 style。
function leafWrap(inner) {
  return wechatLeaf(inner, ' class="wx-leaf"');
}
function leafWrapAuthor(inner) {
  return wechatLeaf(inner, ' class="wx-la"');
}

// 这一次排版的规则，从调用方建的 RenderContext（render-context.js）取：扁平参数、行为、
// 结构化模块（底部区块、素材库、作者方案；normalizeRuleConfig 会丢掉 .modules，读规则原样）、账号、本篇手改。
// 没给 context 时按默认规则排。
const DEFAULT_CONTEXT = createRenderContext();
function rulesOf(opts) {
  const ctx = (opts && opts.context) || DEFAULT_CONTEXT;
  return {
    context: ctx,
    config: contextRuleConfig(ctx),
    behavior: contextRuleBehavior(ctx),
    modules: contextRuleModules(ctx),
    account: contextAccount(ctx),
    overrides: ctx.overrides,
  };
}

function ruleNumber(rules, key) {
  return getRuleNumber(rules.config, key);
}

// 读 behavior.params.<key>.default 编译为正则（红线下放：公众号识别正则规则后台可配；
// 读不到/非法时降级到传入的 fallback RegExp const）。共享编译器负责 RE2 内联 flag、
// 浏览器安全子集与输入长度上限，避免这里形成第二套正则执行口径。
function behaviorRegexParam(rules, key, fallbackRe) {
  try {
    const params = rules.behavior.params || {};
    const src = params[key] && params[key].default;
    if (typeof src === 'string' && src) {
      return tryCompileBehaviorRegex(src, `behavior.params.${key}.default`) || fallbackRe;
    }
  } catch (e) { /* 降级到 const */ }
  return fallbackRe;
}

// 读 behavior.params.<key>.default 为正数（红线下放：扫描上限等数值规则后台可配；
// 读不到/非法时降级到传入的 fallback）。
function behaviorNumberParam(rules, key, fallback) {
  try {
    const params = rules.behavior.params || {};
    const v = Number(params[key] && params[key].default);
    if (Number.isFinite(v) && v > 0) return v;
  } catch (e) { /* 降级到 const */ }
  return fallback;
}

// 读 behavior.params.<key>.default 为布尔值；缺失或非法时降级到 fallback。
function behaviorBooleanParam(rules, key, fallback) {
  try {
    const params = rules.behavior.params || {};
    const v = params[key] && params[key].default;
    if (typeof v === 'boolean') return v;
  } catch (e) { /* 降级到 fallback */ }
  return fallback;
}

function behaviorContext(rules, author, source) {
  return {
    article: {
      author: author || '',
      source: source || '',
      author_normalized: normalizeAuthorName(author),
    },
    account: rules.account,
  };
}

function articleMeta(author, source) {
  return {
    author: author || '',
    source: source || '',
    author_normalized: normalizeAuthorName(author),
  };
}

function attributionText(role, name, baseContext, behavior) {
  if (role === '作者') {
    const context = {
      ...baseContext,
      article: { ...baseContext.article, author: name || '', author_normalized: normalizeAuthorName(name) },
    };
    return renderBehaviorTemplate(behavior.templates.author_line, context);
  }
  if (role === '来源') {
    const context = {
      ...baseContext,
      article: { ...baseContext.article, source: name || '' },
    };
    return renderBehaviorTemplate(behavior.templates.source_line, context);
  }
  return role + '：' + name;
}

// 列表符号的颜色（numbering.xml 里的原值）→ inline style；css-inline 把 class 样式排在
// inline style 之前合并，所以这里写的颜色在预览和微信复制层都赢过正文色。
// 'auto'（跟随默认前景色）和 '000000'（Word/WPS 默认补的黑）不算着色，照吃正文色。
// 正文片段不带原文字色（2026-11-06 用户：「公众号排版这里的原文字体颜色也希望去掉，保留加粗」），
// 公众号原文的彩色强调句、飞书的灰色注释都排成规则正文色，加粗照留。
const RUN_HEX_COLOR_RE = /^[0-9a-fA-F]{6}$/;
function runColorStyle(color) {
  const v = String(color || '').trim().replace(/^#/, '');
  if (!RUN_HEX_COLOR_RE.test(v)) return '';
  if (/^0{6}$/.test(v)) return '';
  return ' style="color: #' + v.toLowerCase() + ';"';
}

// 无序列表的项目符号。公众号不产 <ul>/<li>：微信编辑器会重排列表结构，css-inline 也只
// 认 .wx-* class，裸 <li> 到了微信就丢样式。所以符号渲染成正文行首的一个 span——结构上
// 仍是普通段落（间距/署名/参考来源等既有判定全部不受影响），视觉上还原「• 内容」。
// 符号字形与颜色都来自 numbering.xml 原值（飞书是蓝点 #3370ff），拿不到颜色就跟随正文色。
// 符号与正文之间用不间断空格 U+00A0：普通空格会让微信在窄屏把符号单独甩到上一行末尾。
function renderListMarker(e) {
  const marker = (e && e.listMarker) || '';
  if (!marker) return '';
  return leafWrap('<span textstyle="" class="wx-t"' + runColorStyle(e.listMarkerColor) +
    '>' + esc(marker) + '\u00A0</span>');
}

function renderRuns(runs, opts) {
  const textCls = (opts && opts.textCls) || 'wx-t';
  return runs.filter(r => r.type !== 'img').map(r => {
    if (r.type === 'txt') {
      const cls = r.bold ? textCls + ' wx-bold' : textCls;
      return leafWrap('<span textstyle="" class="' + cls + '">' + esc(r.text) + '</span>');
    }
    if (r.type === 'link') {
      const h = (r.href || '');
      const bold = r.bold ? ' wx-bold' : '';
      if (!/^https?:\/\//i.test(h)) return leafWrap('<span textstyle="" class="' + textCls + bold + '">' + esc(r.text) + '</span>');
      return leafWrap('<a class="wx-a' + bold + '" href="' + escAttr(h) + '">' + esc(r.text) + '</a>');
    }
    return '';
  }).join('');
}

// ---- Table rendering (统一表格样式) ----
// 公众号表格【必须全 inline-style】：css-inline.js 只内联 .wx-* class，碰不到裸 <table>/<td>，
// 复制到微信会丢样式。单元格文本也不走 wx-t（那会被 css-inline 套上正文色 #544545，与
// 表格自有色冲突），而是输出极简 inline HTML（<strong>/<a>/纯文本），样式全由 <td> 内联控制。
// 颜色/字号/边框/内距全部读这次排版的扁平规则键（红线下放，规则后台可配），
// 读不到/非法时降级到与服务端 defaultRuleConfig 逐字一致的 const。
function ruleColor(cfg, key, fallback) {
  const v = cfg[key];
  return (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim())) ? v.trim() : fallback;
}
function renderTable(elem, rules) {
  const cfg = rules.config;
  const fs = getRuleNumber(cfg, 'table_font_size') || 15;
  const padRaw = getRuleNumber(cfg, 'table_cell_padding');
  const pad = Number.isFinite(padRaw) && padRaw >= 0 ? padRaw : 8;
  return renderSharedTable(elem, {
    headerBg: ruleColor(cfg, 'table_header_bg', '#01396a'),
    headerColor: ruleColor(cfg, 'table_header_text_color', '#ffffff'),
    borderColor: ruleColor(cfg, 'table_border_color', '#e5e7eb'),
    fontSize: fs,
    padding: pad,
    headerBold: getRuleBoolean(cfg, 'table_header_bold'),
    marginAuto: true,
    // 格子里的字套公众号编辑器认的写法，字号颜色加粗跟格子走（shared/wechat-text.js）。
    renderers: wechatTableRunRenderers({ esc, escAttr }),
  });
}

// ---- Spacing & Section Helpers ----
function sectionClass(name, gap) {
  return name + (gap ? ' wx-gap' : '');
}
function sec(inner, gap) {
  return '<section class="' + sectionClass('wx-p', gap) + '">' + inner + '</section>';
}
function secCenter(inner, gap) {
  return '<section class="' + sectionClass('wx-pc', gap) + '">' + inner + '</section>';
}

function isMoteAuthorCard(e) {
  return !!e && (e.role === 'mote-author-card' || e.className === 'wx-mote-author');
}

function elemExtraClass(e) {
  return isMoteAuthorCard(e) ? ' wx-mote-author' : '';
}

const NUMERIC_HEADING_MARKER_RE = /^0?\d{1,2}$/;

function isNumericHeadingMarker(e) {
  return !!e && e.k === 'h' && NUMERIC_HEADING_MARKER_RE.test((e.text || '').trim());
}

// 连续正文排紧（红线 18，判定在 paragraph-breaks.js）只看这两种正文块。
const COMPACT_BODY_KINDS = ['txt', 'ref'];

function shouldSpaceAfter(e, next) {
  // No `next` means this is the article body's tail. The FBIF footer is
  // concatenated afterwards with `margin:0;padding:0;` on its outer section,
  // so without `wx-gap` here the last paragraph (often a [n] reference) sits
  // flush against the 「提示：」 line. Emit the standard 20px gap.
  if (!next) return true;
  if (next.blankBefore && !(e.k === 'ref' && next.k === 'ref')) return true;
  if (isNumericHeadingMarker(e) && next.k === 'h') return false;
  if (e.compact && next.compact && !next.blankBefore) return false;
  if (isMoteAuthorCard(next)) return true;
  if (next.k === 'cap') return false;
  if (e.k === 'ref' && next.k === 'ref') return false;
  if (e.k === 'attr' && next.k === 'attr') return false;
  if ((e.k === 'img' || e.k === 'swipe') && (next.k === 'cap' || next.k === 'img' || next.k === 'swipe')) return false;
  if (isCompactDocxPair(e, next, COMPACT_BODY_KINDS)) return false;
  return true;
}

// DOCX 前置「作者：」行识别正则默认值（红线下放 behavior.params.docx_author_line_regex）。
const RE_DOCX_AUTHOR_LINE = /^作者[：:]\s*(.+)$/;
// 编辑部结构标记默认值（红线下放 behavior.params.docx_front_matter_marker_regex）：
// 命中即重置前置扫描窗口，防止前置材料过长时作者行掉出上限（2026-07-11 生产事故根因）。
const RE_DOCX_FRONT_MATTER_MARKER = /^(正文|标题|封面|推荐语|校对)[：:]?$/;

// ---- DOCX Classification ----
// 内容结构分类下沉到共享模块 docx-article-model.js（与 FoodTalks 网站共用一套）。
// 公众号走默认 opts：consumeAuthorLine=true（吃掉作者行、顶部单独渲染）、
// classifyReferences=true（分类 refH/ref）。正则仍由本模板从全局 behavior 解析后注入
// （规则源无关边界）；ref_heading_prefix_regex 可在规则后台配，缺省值就是原先写死的
// 那条正则（golden tea-pyramid 守卫）。
// DOCX 整段加粗标题启发式升级：classifyDocxArticle 只认 Word 大纲级别/标题样式，但大量作者
// 用「整段加粗」或「一、xx」中文编号写章节标题。复用 heading-detect 纯函数（isBoldHeading 看
// runs 的 bold 标志、detectHeadingLevel 看纯文本）把这类正文段（k:'txt'）升级为标题（k:'h'），
// 与 MD 路径整段加粗标题识别对齐。只动顶层正文段：参考段内行已是 k:'ref'、图注 k:'cap'，不受影响。
// 保留原 elem 的段距 meta（blankBefore 等），与 docx-article-model.js 产出的标题同款。
function promoteDocxBoldHeadings(elems, preserveInline) {
  return (elems || []).map(e => {
    if (!e || e.k !== 'txt') return e;
    const plain = (e.runs || []).filter(r => r && r.type === 'txt').map(r => r.text).join('');
    // 沿用纯文本的升级条件，不能因为补齐链接文字而把正文改成标题。
    const stripLabel = value => value.trim().replace(/[：:]$/, '').replace(/^0?\d+\s+/, '');
    if (!stripLabel(plain)) return e;
    if (detectHeadingLevel(plain) === 0 && !isBoldHeading(e.runs)) return e;
    // 链接带来的空格不能把原本保留的年份变成编号。
    const full = blockRunsText(e.runs || []).trim().replace(/[：:]$/, '');
    const label = plain.trim().match(/^(\d+)\s+/);
    const text = label && full.match(/^(\d+)\s+/)?.[1] === label[1] ? stripLabel(full) : full;
    if (!text) return e;
    // 只给已识别的小标题去掉短章号。保留年份等长数字、链接和 Word 列表符号。
    const shortChapter = label && NUMERIC_HEADING_MARKER_RE.test(label[1]);
    if (preserveInline && (hasLinkRun(e.runs) || e.listMarker || (text !== full && !shortChapter))) return e;
    const { k, runs, ...meta } = e;
    return { k: 'h', text, ...meta };
  });
}

function classifyDocx(paragraphs, imgCache, rules) {
  const result = classifyDocxArticle(paragraphs, imgCache, {
    authorLineRegex: behaviorRegexParam(rules, 'docx_author_line_regex', RE_DOCX_AUTHOR_LINE),
    refSectionRegex: behaviorRegexParam(rules, 'ref_section_regex', RE_REF_SECTION),
    refHeadingPrefixRegex: behaviorRegexParam(rules, 'ref_heading_prefix_regex', /^(参考(来源|文献|资料|链接)|信息来源)/),
    frontMatterMarkerRegex: behaviorRegexParam(rules, 'docx_front_matter_marker_regex', RE_DOCX_FRONT_MATTER_MARKER),
    frontMatterScanLimit: behaviorNumberParam(rules, 'docx_front_matter_scan_limit', 25),
  });
  // 信号优先级：正文里已有真·Word 标题样式的标题（k:'h'）时，作者显然会用标题样式，
  // 整段加粗只是强调 ⇒ 启发式停用（否则加粗强调句会被误升 h2，判据加多少条都堵不完）。
  // 参考图可以保留原结构标题，也可能只继承了空白行的样式。见 WORKLOG-docx-heading-signal-priority.md。
  const { structural, inherited } = docxHeadingSignals(result.elems);
  if (structural) return result;
  return { ...result, elems: promoteDocxBoldHeadings(result.elems, inherited) };
}

// ---- Attribution Patterns ----
// 作者/撰文/撰稿 → "作者", 出品/来源/出处 → "来源"
const RE_AUTHOR = /^(?:\*\*)?(?:作者|撰文|撰稿|文)(?:\*\*)?[\s]*[：:/|｜]\s*(.+)/;
const RE_SOURCE = /^(?:\*\*)?(?:出品|来源|出处)(?:\*\*)?[\s]*[：:/|｜]\s*(.+)/;
const RE_EDITOR = /^(?:\*\*)?(?:编辑|责编)(?:\*\*)?[\s]*[：:/|｜]\s*(.+)/;
// 参考来源段头（锚定整行）默认正则 + x-reader 元数据过滤默认正则（红线下放）。
const RE_REF_SECTION = /^(参考(来源|文献|资料|链接)|信息来源)[：:]?$/;
const RE_MD_METADATA_SKIP = /^Author:\s|^Published:\s|^Source:\s/i;

function parseAttribution(para, rules) {
  const clean = para.replace(/\*\*/g, '').trim();
  // 作者/来源/编辑识别正则（红线下放 behavior.params.*_line_regex，缺省降级同值 const）。
  const reAuthor = behaviorRegexParam(rules, 'author_line_regex', RE_AUTHOR);
  const reSource = behaviorRegexParam(rules, 'source_line_regex', RE_SOURCE);
  const reEditor = behaviorRegexParam(rules, 'editor_line_regex', RE_EDITOR);
  let m = para.match(reAuthor);
  if (m && m[1] == null) m = para.match(RE_AUTHOR);
  if (m) return { role: '作者', name: m[1].replace(/\*\*/g, '').trim() };
  m = para.match(reSource);
  if (m && m[1] == null) m = para.match(RE_SOURCE);
  if (m) return { role: '来源', name: m[1].replace(/\*\*/g, '').trim() };
  m = para.match(reEditor);
  if (m && m[1] == null) m = para.match(RE_EDITOR);
  if (m) return { role: '编辑', name: m[1].replace(/\*\*/g, '').trim() };
  // Bottom-of-article pattern: "作者 | xxx" without bold markers
  m = clean.match(/^(?:作者|撰文|撰稿)[：:/|｜]\s*(.+)/);
  if (m) return { role: '作者', name: m[1].trim() };
  m = clean.match(/^(?:出品|来源|出处)[：:/|｜]\s*(.+)/);
  if (m) return { role: '来源', name: m[1].trim() };
  m = clean.match(/^(?:编辑|责编)[：:/|｜]\s*(.+)/);
  if (m) return { role: '编辑', name: m[1].trim() };
  return null;
}

function pushUniqueAttribution(attrs, attr) {
  if (!attr || !attr.role || !attr.name) return;
  if (attrs.some(a => a.role === attr.role && a.name === attr.name)) return;
  attrs.push({ k: 'attr', role: attr.role, name: attr.name });
}

// URL 导入的文章级署名固定归一为三行：
//   1. 来源
//   2. 作者
//   3. 编辑
// 同一角色只取开头首次出现的值，避免原文重复署名重复渲染。
function orderArticleAttributions(attrs) {
  const first = role => attrs.find(attr => attr?.role === role);
  return [first('来源'), first('作者'), first('编辑')].filter(Boolean);
}

// 页脚分界词「提示：」默认正则（红线下放 behavior.params.footer_prompt_marker）。
const RE_FOOTER_PROMPT_MARKER = /^提示[：:]$/;
function isFooterPromptText(text, rules) {
  const re = behaviorRegexParam(rules, 'footer_prompt_marker', RE_FOOTER_PROMPT_MARKER);
  return re.test(String(text || '').trim());
}

function rawBlockText(block) {
  if (!block) return '';
  if (block.text) return String(block.text).trim();
  return (block.runs || [])
    .filter(r => r && (r.type === 'txt' || r.type === 'link'))
    .map(r => r.text || '')
    .join('')
    .trim();
}

// FBIF 标准页脚特征词正则默认值（红线下放 behavior.params.footer_prompt_detection_regex）。
const RE_FOOTER_PROMPT_DETECTION = /本文为.*转载|转载请|FBIF投稿|商务合作|fbifmedia1/i;
function isStandardFooterPrompt(blocks, index, rules) {
  const tail = (blocks || [])
    .slice(index + 1, index + 6)
    .map(rawBlockText)
    .filter(Boolean)
    .join('\n');
  const re = behaviorRegexParam(rules, 'footer_prompt_detection_regex', RE_FOOTER_PROMPT_DETECTION);
  return re.test(tail);
}

// ---- Markdown Classification ----
async function classifyMd(text, rules) {
  const { author: fmAuthor, title: fmTitle, content } = parseMdFrontmatter(text);
  const blocks = markdownFileBlocks(content);
  const title = fmTitle || markdownFileTitle(blocks);

  const elems = [];
  let imgN = 0, expectHeading = false, stopped = false, inRef = false;
  let author = fmAuthor, source = '';

  for (let i = 0; i < blocks.length && !stopped; i++) {
    const block = blocks[i];
    if (block.k === 'title') continue;
    if (block.k === 'h') {
      expectHeading = false;
      inRef = false;
      elems.push({ k: 'h', text: markdownPlainText(block.text) });
      continue;
    }
    if (block.k === 'bq') {
      const bqText = block.text.split('\n').join(' ').trim();
      if (bqText) { inRef = false; elems.push({ k: 'bq', runs: parseMdRuns(bqText) }); }
      continue;
    }
    if (block.k === 'li') {
      elems.push({ k: inRef ? 'ref' : 'txt', runs: parseMdRuns(block.text) });
      continue;
    }
    const para = block.text;
    // Skip x-reader metadata lines（红线下放 behavior.params.md_metadata_skip_regex）
    if (behaviorRegexParam(rules, 'md_metadata_skip_regex', RE_MD_METADATA_SKIP).test(para)) continue;
    if (/Author:.*\|.*Published:/i.test(para)) continue;

    const attr = parseAttribution(para, rules);
    if (attr) {
      if (attr.role === '作者' && !author) author = attr.name;
      if (attr.role === '来源') source = attr.name;
      inRef = false;
      elems.push({ k: 'attr', role: attr.role, name: attr.name });
      continue;
    }

    if (/^[-*_\s]{3,}$/.test(para.replace(/\s/g, ''))) {
      if (/^\*\s+\*\s+\*/.test(para.trim())) stopped = true;
      continue;
    }

    // Section number (e.g. **01**) followed by bold heading — match BEFORE
    // the ref regex so "**01**" / "**参考文献**" don't get mistaken for body text.
    if (/^\*\*0?\d+\*\*$/.test(para)) { expectHeading = true; continue; }
    if (expectHeading) {
      const hm = para.match(/^\*\*(.+)\*\*$/);
      if (hm) { inRef = false; elems.push({ k: 'h', text: hm[1] }); expectHeading = false; continue; }
      expectHeading = false;
    }
    // Standalone bold line (centered heading) → treat as heading. Runs before
    // the plain-text "参考X" regex so that "**参考文献**" becomes a heading
    // (bold emphasis marker) rather than opening a reference section.
    const boldOnly = para.match(/^\*\*(.+)\*\*$/);
    if (boldOnly && para.length < ruleNumber(rules, 'md_heading_max_chars')) {
      inRef = false;
      elems.push({ k: 'h', text: boldOnly[1] });
      continue;
    }

    const refTitle = para.replace(/\s+([：:])$/, '$1');
    if (RE_REF_SECTION.test(refTitle)) {
      inRef = true;
      elems.push({ k: 'refH', text: refTitle.replace(/[：:]$/, '') });
      continue;
    }

    const mdImage = markdownImageLine(para);
    if (mdImage && mdImage.src) {
      const imgSrc = mdImage.src.replace(/"/g, '').replace(/</g, '').replace(/>/g, '');
      // Respect WeChat's data-w when it signals a decorative narrow image
      // (e.g. section-number banners at 279px). Without this, small images
      // get stretched to 100% of the content column.
      const dwMatch = imgSrc.match(/[#&]dataW=(\d+)/);
      const decorativeLimit = ruleNumber(rules, 'decorative_image_max_px');
      const maxPx = dwMatch && Number(dwMatch[1]) > 0 && Number(dwMatch[1]) < decorativeLimit
        ? Number(dwMatch[1]) : 0;
      imgN++;
      elems.push({ k: 'img', src: imgSrc, w: '100%', maxPx, gif: looksLikeGifSource(imgSrc) });
      continue;
    }

    // 列表项已在上方处理，忽略元数据后，只在插图接普通段落时退出参考区。
    if (inRef && elems[elems.length - 1]?.k === 'img') inRef = false;
    if (inRef) { elems.push({ k: 'ref', runs: parseMdRuns(para) }); continue; }
    elems.push({ k: 'txt', runs: parseMdRuns(para) });
  }

  return { elems, author, source, title, imgN };
}

// 小标题（h）和图注（cap）是纯字符串 elem，不带 runs，因此两条解析路径
// （Markdown 和 URL→blocks）都绕过了 convertRuns 的标点转换，括号一直是半角。
// 在渲染处统一补上，口径与正文完全一致：同一套 auto 语言判定，整段判为英文时
// 不动，中文语境里 (x) 一律转成（x）。
function localizePunct(text) {
  return convertText(String(text || ''));
}

// ---- HTML Rendering (class-based) ----
// opts.isRepost — 转载路径保持微信原色（var(--wx-link-color)）；原创路径
// 给作者行加 wx-ta-author，覆盖为 #396FBC（FBIF 视觉规范）。
// 本篇手改（作者方案、正文附件显隐）在 rules.overrides。
function prepareRenderState(elems, author, source, rules) {
  const behavior = rules.behavior;
  const context = behaviorContext(rules, author, source);
  const mods = rules.modules;
  // 作者规则选择（手选覆盖自动识别）：手选 profile 注入其行为身份（署名图等按作者触发的
  // 规则一并生效）；手选「通用默认」中和身份（识别到 Mote 也不触发）；不改 author 显示名。
  const selection = resolveArticleFooterSelection({
    articleMeta: context.article,
    footerDefaults: mods.article_footer_defaults,
    profileOverride: rules.overrides.articleFooterProfile,
  });
  if (selection.authorNormalizedOverride !== undefined) {
    context.article = { ...context.article, author_normalized: selection.authorNormalizedOverride };
  }
  const artifactDefaults = selection.profile && Object.keys(selection.profile.artifactVisibility).length
    ? selection.profile.artifactVisibility
    : undefined;
  const articleArtifactOverride = mergeArticleArtifactOverrides(
    artifactDefaults,
    rules.overrides.articleArtifact,
  );
  const behaved = applyBehaviorToElems(elems, context, behavior, { articleArtifactOverride });
  return {
    behavior,
    context,
    elems: markSubheadings(behaved, selection.profile && selection.profile.subheadingSize),
  };
}

// 作者方案设了二级标题字号（只有 Mote，2026-11-02）：二级标题带上字号，渲染时写进行内样式，
// 复制进公众号后台也是这个字号。哪行算二级与网站同一套判定（heading-detect.js headingLevels）。
function markSubheadings(elems, size) {
  if (!size) return elems;
  const levels = headingLevels(elems);
  return elems.map((e, i) => levels[i] === 3 ? { ...e, subheadingSize: size } : e);
}

function renderTopAttributionLines(author, source, opts, context, behavior) {
  if (opts?.suppressTopAttribution) return [];
  const lines = [];
  if (author) {
    const authorCls = opts?.isRepost ? 'wx-ta' : 'wx-ta wx-ta-author';
    lines.push(sec(leafWrapAuthor('<span textstyle="" class="' + authorCls + '">' + esc(attributionText('作者', author, context, behavior)) + '</span>'), !source));
  }
  if (source) {
    lines.push(sec(leafWrapAuthor('<span textstyle="" class="wx-ta">' + esc(attributionText('来源', source, context, behavior)) + '</span>'), true));
  }
  return lines;
}

function imageTag(elem, width) {
  const src = elem.src || '';
  const isGif = elem.gif || looksLikeGifSource(src);
  const referrerPolicy = src.startsWith('http') ? ' referrerpolicy="no-referrer"' : '';
  const gifAttr = isGif ? ' data-type="gif"' : '';
  const sizeStyle = elem.maxPx && !width
    ? 'max-width: ' + elem.maxPx + 'px; width: 100%; height: auto; display: block; margin: 0 auto; vertical-align: top;'
    : 'width: ' + (width || elem.w) + '; max-width: 100%; height: auto; display: block; margin: 0 auto; vertical-align: top;';
  return '<img src="' + escAttr(src) + '"' + gifAttr + referrerPolicy + ' style="' + sizeStyle + '" />';
}

function renderImageElement(elem, spaceAfter) {
  return '<section class="' + sectionClass('wx-pi' + elemExtraClass(elem), spaceAfter) + '">' + imageTag(elem) + '</section>';
}

// 滑动图：外层与单张图同一个 wx-pi（左右缩进、行高 0），里面每格图满格。
function renderSwipeElement(elem, spaceAfter) {
  return '<section class="' + sectionClass('wx-pi', spaceAfter) + '">' +
    renderImageSwipe(elem.items, item => imageTag(item, '100%')) + '</section>';
}

function renderTableElement(elem, spaceAfter, rules) {
  // 表格整体走 inline-style（含外层间距）：css-inline 不碰裸 table，间距也得内联。
  const gapPx = spaceAfter ? (getRuleNumber(rules.config, 'paragraph_gap') || 20) : 0;
  return '<section style="margin: 0 0 ' + gapPx + 'px; overflow-x: auto;">' +
    renderTable(elem, rules) + '</section>';
}

function renderElement(elem, spaceAfter, context, behavior, rules) {
  switch (elem.k) {
    case 'h':
      return sec(leafWrap('<span textstyle="" class="wx-th"' +
        (elem.subheadingSize ? ' style="font-size: ' + elem.subheadingSize + 'px;"' : '') + '>' +
        esc(localizePunct(elem.text)) + '</span>'), spaceAfter);
    case 'img':
      return renderImageElement(elem, spaceAfter);
    case 'swipe':
      return renderSwipeElement(elem, spaceAfter);
    case 'cap':
      return secCenter(leafWrap('<span textstyle="" class="wx-tc">' + esc(localizePunct(elem.text)) + '</span>'), spaceAfter);
    case 'txt':
      return sec(renderListMarker(elem) + renderRuns(elem.runs), spaceAfter);
    case 'attr':
      return sec(leafWrapAuthor('<span textstyle="" class="wx-ta">' +
        esc(attributionText(elem.role, elem.name, context, behavior)) + '</span>'), spaceAfter);
    case 'refH': {
      const heading = elem.text.replace(/[：:]?$/, '：');
      return sec(leafWrap('<span textstyle="" class="wx-tr">' + esc(heading) + '</span>'), false);
    }
    case 'ref':
      return sec((elem.keepListMarker ? renderListMarker(elem) : '') +
        renderRuns(elem.runs, { textCls: 'wx-tr' }), spaceAfter);
    case 'bq':
      return '<section class="' + sectionClass('wx-bq', spaceAfter) + '">' +
        renderRuns(elem.runs, { textCls: 'wx-tr' }) + '</section>';
    case 'table':
      return renderTableElement(elem, spaceAfter, rules);
    default:
      return '';
  }
}

function render(elems, author, source, rules, opts) {
  const prepared = prepareRenderState(elems, author, source, rules);
  const lines = renderTopAttributionLines(author, source, opts, prepared.context, prepared.behavior);
  // 原文的滑动图（块的 swipe）合成一组；飞书、Word、Markdown 稿按图注里的「左右滑动查看」认。
  const body = groupImageSwipes(prepared.elems, { byCaption: !!opts?.swipeByCaption });

  for (let index = 0; index < body.length; index++) {
    const elem = body[index];
    const next = index + 1 < body.length ? body[index + 1] : null;
    const line = renderElement(elem, shouldSpaceAfter(elem, next), prepared.context, prepared.behavior, rules);
    if (line) lines.push(line);
  }

  // 底部区块不进正文：由 export default 的 renderBottomFooter() 作为整段页脚渲染，
  // 经 engine footer 链路接管（替代 footer.html；更多文章卡片复制链路在其输出上委托工作）。
  return lines;
}

// ---- Blocks Classification (URL-import path) ----
// Input is already structurally classified by the Go DOM walker, so this
// step is light: apply punctuation conversion to runs, promote attribution
// paragraphs to 'attr' blocks, and track 参考文献/信息来源 sections. No
// visual-heuristic role-guessing — that was the whole point of moving to
// structured blocks. See api/article_blocks.go for the block contract.
const ATTRIBUTION_BLOCK_KINDS = new Set(['h', 'txt', 'bq', 'li']);

function captureBlockAttribution(state, attr, replaceSource) {
  if (attr.role === '作者' && !state.author) state.author = attr.name;
  if (attr.role === '来源' && (replaceSource || !state.source)) state.source = attr.name;
  pushUniqueAttribution(state.attrs, attr);
  state.inRef = false;
}

function takeLeadingAttribution(state, block, blockIndex) {
  if (state.isClipboardText ||
      blockIndex >= state.leadingAttributionScanLimit ||
      !ATTRIBUTION_BLOCK_KINDS.has(block.k)) return false;

  const attr = parseAttribution(rawBlockText(block), state.rules);
  if (!attr) return false;
  captureBlockAttribution(state, attr, false);
  return true;
}

function takeStructuralBlock(state, block) {
  switch (block.k) {
    case 'img': {
      const width = Number(block.dataW);
      const maxPx = width > 0 && width < ruleNumber(state.rules, 'decorative_image_max_px') ? width : 0;
      const src = typeof block.src === 'string' ? block.src : '';
      state.imgN++;
      state.inRef = false;
      state.elems.push({ k: 'img', src, w: '100%', maxPx, gif: looksLikeGifSource(src), ...(block.swipe ? { swipe: block.swipe } : {}) });
      return true;
    }
    case 'cap': {
      state.elems.push({ k: 'cap', text: block.text });
      return true;
    }
    case 'table': {
      state.inRef = false;
      state.elems.push({
        k: 'table',
        rows: (block.rows || []).map(row => (row || []).map(cell => {
          const { runs = [], header = false } = cell;
          return { runs: convertRuns(runs), header: !!header };
        })),
      });
      return true;
    }
    case 'h': {
      const text = block.text.trim();
      const isReference = /^(参考(来源|文献|资料|链接)|信息来源)/.test(text);
      state.inRef = isReference;
      state.elems.push(isReference
        ? { k: 'refH', text: text.replace(/[：:].*$/, '').trim() }
        : { k: 'h', text });
      return true;
    }
    default:
      return false;
  }
}

function blockRunsText(runs) {
  return runs
    .filter(run => run?.type === 'txt' || run?.type === 'link')
    .map(run => run.text || '')
    .join('')
    .trim();
}

function appendRunsBlock(state, block, blockIndex) {
  // txt / bq / li — all carry runs. Apply punctuation pass.
  const runs = convertRuns(block.runs);
  // Include txt and link display text so "作者：<a>张三</a>" still yields "作者：张三".
  const text = blockRunsText(runs);
  if (!state.isClipboardText && state.attrs.length > 0 &&
      isFooterPromptText(text, state.rules) && isStandardFooterPrompt(state.inputBlocks, blockIndex, state.rules)) return false;

  if (block.k === 'bq') {
    state.inRef = false;
    state.elems.push({ k: 'bq', runs });
    return true;
  }

  const attr = state.isClipboardText ? null : parseAttribution(text, state.rules);
  if (attr) {
    captureBlockAttribution(state, attr, true);
    return true;
  }

  if (behaviorRegexParam(state.rules, 'ref_section_regex', RE_REF_SECTION).test(text)) {
    state.inRef = true;
    state.elems.push({ k: 'refH', text: text.replace(/[：:]$/, '') });
    return true;
  }

  if (state.inRef) {
    state.elems.push({ k: 'ref', runs, blankBefore: !!block.blankBefore, compact: !!block.compact });
    return true;
  }

  // li and txt render the same; collapsing them keeps the renderer switch simple.
  state.elems.push({ k: 'txt', runs, blankBefore: !!block.blankBefore, compact: !!block.compact });
  return true;
}

function applySourceNameFallback(state, data) {
  if (state.isClipboardText || state.source ||
      !behaviorBooleanParam(state.rules, 'url_source_name_fallback_enabled', true)) return;

  const sourceName = String(data.source_name || '').trim();
  if (!sourceName) return;
  state.source = sourceName;
  pushUniqueAttribution(state.attrs, { role: '来源', name: sourceName });
}

function classifyBlocks(data, rules) {
  const input = data || {};
  const state = {
    rules,
    elems: [],
    attrs: [],
    author: '',
    source: '',
    imgN: 0,
    inRef: false,
    isClipboardText: input.source === 'clipboard-text',
    inputBlocks: input.blocks || [],
    leadingAttributionScanLimit: behaviorNumberParam(rules, 'url_attribution_scan_limit', 12),
  };

  for (let blockIndex = 0; blockIndex < state.inputBlocks.length; blockIndex++) {
    const block = state.inputBlocks[blockIndex];
    if (!block?.k) continue;

    // 微信原文可能把开头署名判成 h；仅在有界窗口内先识别文章级署名。
    if (takeLeadingAttribution(state, block, blockIndex)) continue;
    if (takeStructuralBlock(state, block)) continue;
    if (!appendRunsBlock(state, block, blockIndex)) break;
  }

  // 正文无显式来源时才用公众号名称 source_name 兜底。
  applySourceNameFallback(state, input);
  return {
    elems: state.elems,
    attributions: orderArticleAttributions(state.attrs),
    author: state.author,
    source: state.source,
    title: input.title || '',
    imgN: state.imgN,
  };
}

export default {
  id: 'fbif',
  name: 'FBIF 公众号排版',
  description: '按 FBIF 排版规范格式化，支持标题/引言/图片说明/参考来源',
  formats: ['.docx', '.doc', '.md', '.txt'],
  copyTarget: 'wechat',

  // 规则和本篇手改都从 opts.context（RenderContext）取。
  processDocx({ paragraphs, imgCache, isRepost, context }) {
    const rules = rulesOf({ context });
    const { elems, author, imgN } = classifyDocx(paragraphs, imgCache, rules);
    return {
      lines: render(elems, author, '', rules, { isRepost, swipeByCaption: true }),
      imgN,
      headingN: elems.filter(e => e.k === 'h').length,
      articleMeta: articleMeta(author, ''),
    };
  },
  async processMd(text, opts = {}) {
    const rules = rulesOf(opts);
    const { elems, author, source, title, imgN } = await classifyMd(text, rules);
    return {
      lines: render(elems, author, source, rules, { ...opts, swipeByCaption: true }),
      imgN,
      headingN: elems.filter(e => e.k === 'h').length,
      title,
      articleMeta: articleMeta(author, source),
    };
  },
  processBlocks(data, opts = {}) {
    const rules = rulesOf(opts);
    const { elems, attributions, author, source, title, imgN } = classifyBlocks(data, rules);
    // 2026-09-01 用户裁定：转载署名放正文开头；原创维持标准页脚前的位置。
    const positionedElems = opts.isRepost ? attributions.concat(elems) : elems.concat(attributions);
    return {
      lines: render(positionedElems, author, source, rules, { ...opts, suppressTopAttribution: true }),
      imgN,
      headingN: elems.filter(e => e.k === 'h').length,
      title,
      articleMeta: articleMeta(author, source),
    };
  },

  // 整段底部由统一区块模型渲染（替代 footer.html），骨架在 shared/wechat-bottom-footer.js。
  // 红线 #19：mpBlockRenderers 只在公众号侧 import；engine 通过此回调拿结果、不直接依赖渲染器。
  // 本篇的底部区块覆盖、底部显隐、作者方案在 opts.context.overrides。
  renderBottomFooter(opts) {
    const rules = rulesOf(opts);
    const mods = rules.modules;
    return renderWechatBottomFooter({ isRepost: opts && opts.isRepost, context: rules.context }, {
      modules: mods,
      defaultScope: 'fbif',
      render({ module, override, scope, presetId }) {
        const prepared = prepareBottomBlocksForArticle({
          module,
          articleMeta: opts && opts.articleMeta,
          footerDefaults: mods.article_footer_defaults,
          contentOverride: override,
          visibilityOverride: rules.overrides.footerVisibility,
          profileOverride: rules.overrides.articleFooterProfile,
        });
        const html = renderBottomBlocksHtml(
          prepared.module,
          prepared.override,
          mpBlockRenderers(mods.asset_library, scope),
          { presetId }
        );
        return { html, articleFooterProfile: prepared.articleFooterProfile };
      },
    });
  },
};
