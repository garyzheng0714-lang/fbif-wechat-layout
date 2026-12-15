// rich-text-render.js — 中性富文本 html → 渠道 inline-style 的「编排层」（P2 渲染期转换）。
//
// 中性：不 import 任何渠道渲染器（红线#19）。渠道把「样式口径」用 ch 传进来（mp-blocks / site-blocks 各自提供
// spanStyle/pWrap/linkStyle），本模块只负责解析中性 html、遍历 inline 树、合并嵌套样式、调 ch 拼 HTML。
//
// parseDoc 注入：生产 = 浏览器 DOMParser（new DOMParser().parseFromString）；测试 = linkedom parseHTML。
// 两者都返回一个有 querySelectorAll / childNodes 的 document。

// 区块渲染器共用的小工具（公众号、网站、系列、选图器各用各的口径拼 HTML，这几样一样）。
// escapeHtml 连双引号一起转，能放进属性值；parser.js 的 esc 不转双引号，只能用在正文。
export function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
export function intOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
}
export function alignOr(v, fallback = 'left') {
  return ['left', 'center', 'right'].includes(v) ? v : fallback;
}

const STYLE_KEYS = ['color', 'background-color', 'font-size', 'font-style', 'font-weight', 'text-decoration', 'text-align'];

// collectStyle 从一个 inline 元素累积样式键值：标签语义（strong/em/u）+ style 白名单属性。
function collectStyle(el) {
  const out = {};
  const tag = (el.tagName || '').toLowerCase();
  if (tag === 'strong' || tag === 'b') out['font-weight'] = 'bold';
  if (tag === 'em' || tag === 'i') out['font-style'] = 'italic';
  if (tag === 'u') out['text-decoration'] = 'underline';
  const style = el.getAttribute && el.getAttribute('style');
  if (style) {
    for (const decl of style.split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      const k = decl.slice(0, i).trim().toLowerCase();
      const v = decl.slice(i + 1).trim();
      if (STYLE_KEYS.includes(k) && v) out[k] = v;
    }
  }
  return out;
}

// 渠道给了 ch.text 就按「每段字自己带齐样式」出（公众号要每段字套 leaf + textstyle，不能
// span 套 span）：样式一路合并到字上，元素本身不再包一层；链接把 href 传给 ch.text 由它包进去。
// 段落外面、列表项上的样式也合并进去；em、% 按外层字号（没有就按 ch.baseFontSize）先换成 px，
// 写到字上只有一层、不会叠乘。没给 ch.text（网站）照旧 span 套 span，输出逐字不变。
function linkHref(node) {
  const href = (node.getAttribute && node.getAttribute('href')) || '';
  // 协议白名单：防 javascript:/data: 经 localStorage 快照路径绕过后端 sanitize（codex P2 review）。
  return /^(https?:|mailto:)/i.test(String(href).trim()) ? href : '#';
}

// mergeTextStyle 把元素自己的样式叠到外层上（ch.text 用）。合并前先把合法的几种写法归成一种，渠道只认这一种：
// 字号一律换成 px（em、% 按外层 px 或 base 算，pt 乘 4/3，rem 按浏览器根字号 16）；加粗认 bold、bolder 和 600–900；
// 颜色 #abc、rgb() 换成 #aabbcc。
function hexColor(v) {
  const c = String(v || '').trim().toLowerCase().replace(/\s+/g, '');
  let m = /^#([0-9a-f]{3})$/.exec(c);
  if (m) return '#' + [...m[1]].map(x => x + x).join('');
  m = /^rgba?\((\d{1,3}),(\d{1,3}),(\d{1,3})(?:,(?:1|1\.0+))?\)$/.exec(c);
  if (m && [m[1], m[2], m[3]].every(n => Number(n) <= 255)) return '#' + [m[1], m[2], m[3]].map(n => Number(n).toString(16).padStart(2, '0')).join('');
  return String(v).trim();
}
function mergeTextStyle(inherited, own, base) {
  const mine = Object.assign({}, own);
  const size = /^(\d+(?:\.\d+)?)(em|%|pt|rem)$/.exec(String(mine['font-size'] || '').trim());
  if (size) {
    const n = Number(size[1]);
    const parent = /^(\d+(?:\.\d+)?)px$/.exec(String(inherited['font-size'] || '').trim());
    const from = parent ? Number(parent[1]) : base;
    const px = size[2] === 'pt' ? n * 4 / 3 : size[2] === 'rem' ? n * 16 : from ? from * n / (size[2] === '%' ? 100 : 1) : NaN;
    if (Number.isFinite(px)) mine['font-size'] = `${Math.round(px * 100) / 100}px`;
  }
  const weight = String(mine['font-weight'] || '').trim().toLowerCase();
  if (weight) mine['font-weight'] = /^(bold|bolder|[6-9]00)$/.test(weight) ? 'bold' : 'normal';
  for (const k of ['color', 'background-color']) if (mine[k]) mine[k] = hexColor(mine[k]);
  return Object.assign({}, inherited, mine);
}

// richFontSize 渠道写字号前的校验：px 在 6–100 之间（防滥用，codex P2 review #3），em、rem、%、pt 原样；不合格返回 ''。
export function richFontSize(v) {
  const m = /^(\d+(?:\.\d+)?)(px|em|rem|%|pt)$/.exec(String(v || '').trim());
  if (!m) return '';
  if (m[2] === 'px') { const n = Number(m[1]); return n >= 6 && n <= 100 ? m[0] : ''; }
  return m[0];
}

// browserParseDoc 浏览器（和照浏览器补好 DOMParser 的服务端）解析富文本的默认 parseDoc：返回内容容器。
export function browserParseDoc(html) {
  if (typeof DOMParser === 'undefined') return null;
  const d = new DOMParser().parseFromString(html, 'text/html');
  return d.body || d;
}

// renderInlineNode 递归把 inline 节点转渠道 HTML（合并嵌套样式：子继承父）。
function renderInlineNode(node, ch, inherited, href = '') {
  if (node.nodeType === 3) { // 文本节点
    if (ch.text) return node.textContent ? ch.text(inherited, escapeHtml(node.textContent), href) : '';
    return escapeHtml(node.textContent);
  }
  if (node.nodeType !== 1) return '';
  const tag = (node.tagName || '').toLowerCase();
  // 设了字号的空行照旧撑出那么高。
  if (tag === 'br') return ch.text && inherited['font-size'] ? ch.text(inherited, '<br>', '') : '<br>';
  if (!ch.text) {
    // ch.ownStyle（后台保存成中性 html 用）：每层只写自己设的，不把外层抄进来——抄进来的 150% 再算一次就成了 225%。
    const merged = ch.ownStyle ? collectStyle(node) : Object.assign({}, inherited, collectStyle(node));
    let inner = '';
    node.childNodes.forEach((c) => { inner += renderInlineNode(c, ch, merged); });
    if (tag === 'a') return ch.link(linkHref(node), merged, inner);
    return ch.span(merged, inner);
  }
  const merged = mergeTextStyle(inherited, collectStyle(node), ch.baseFontSize);
  const childHref = tag === 'a' ? linkHref(node) : href;
  let inner = '';
  node.childNodes.forEach((c) => { inner += renderInlineNode(c, ch, merged, childHref); });
  return inner;
}

// richTextToInline 把中性富文本 html 转成渠道 inline-style HTML。
//   parseDoc(html) → document（querySelectorAll/childNodes）
//   ch: { span(styleObj, inner), link(href, styleObj, inner), pWrap(align, inner) }
//       可选 text(styleObj, textHtml, href) + baseFontSize：给了就每段字自己出（见 renderInlineNode 上的说明）
export function richTextToInline(html, parseDoc, ch) {
  if (!html || !String(html).trim()) return '';
  // parseDoc 返回「内容容器」：生产 = DOMParser 的 body（浏览器自动补 html/body）；测试 = linkedom
  // document（fragment 内容直接在 document 顶层、body 为空）。两者 childNodes 都是内容节点。
  // 遍历 childNodes 而非 querySelectorAll，避免顶层 inline/text 被静默跳过（codex P2 review #1）。
  const root = parseDoc(String(html));
  if (!root || !root.childNodes) return '';
  const out = [];
  let inlineBuf = [];
  const flushInline = () => {
    if (!inlineBuf.length) return;
    const inner = inlineBuf.join('');
    inlineBuf = [];
    if (inner.trim() || /<(span|a|strong|em|u|br)/i.test(inner)) out.push(ch.pWrap('left', inner));
  };
  Array.from(root.childNodes).forEach((node) => {
    if (node.nodeType === 3) { // 顶层文本（非空白才成段）
      const t = node.textContent;
      if (t && t.trim()) inlineBuf.push(ch.text ? ch.text({}, escapeHtml(t), '') : escapeHtml(t));
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node.tagName || '').toLowerCase();
    if (tag === 'p') {
      flushInline();
      const styleAttr = (node.getAttribute && node.getAttribute('style')) || '';
      const m = styleAttr.match(/text-align:\s*(left|center|right)/);
      const align = m ? m[1] : 'left';
      const blockStyle = collectStyle(node); // p 自身 color/font-size 等（codex P2 review #2）
      delete blockStyle['text-align'];       // 块级对齐由 pWrap 处理，不进 span
      let inner = '';
      if (ch.text) {
        // p 自身样式直接合并到每段字上（内层同名属性照样覆盖）。
        const pStyle = mergeTextStyle({}, blockStyle, ch.baseFontSize);
        node.childNodes.forEach((c) => { inner += renderInlineNode(c, ch, pStyle); });
      } else {
        node.childNodes.forEach((c) => { inner += renderInlineNode(c, ch, {}); });
        // p 自身样式包裹整段（让纯文本也带上 color/font-size；内层 span 的同名属性自然覆盖）
        if (Object.keys(blockStyle).length) inner = ch.span(blockStyle, inner);
      }
      out.push(ch.pWrap(align, inner));
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      flushInline();
      const ordered = tag === 'ol';
      let idx = 0;
      Array.from(node.childNodes).forEach((li) => {
        // 只遍历直接子 li，避免嵌套列表的后代 li 被扁平化/重复（codex review Block 4）。
        if (li.nodeType !== 1 || (li.tagName || '').toLowerCase() !== 'li') return;
        idx += 1;
        const marker = ordered ? `${idx}. ` : '• ';
        if (ch.text) {
          // 列表、列表项上设的字号加粗也合并到序号和每段字上。
          const own = Object.assign(collectStyle(node), collectStyle(li));
          delete own['text-align'];
          const liStyle = mergeTextStyle({}, own, ch.baseFontSize);
          let inner = '';
          li.childNodes.forEach((c) => { inner += renderInlineNode(c, ch, liStyle); });
          out.push(ch.pWrap('left', ch.text(liStyle, marker, '') + inner));
          return;
        }
        let inner = '';
        li.childNodes.forEach((c) => { inner += renderInlineNode(c, ch, {}); });
        if (ch.ownStyle) {
          // 存成段落时列表、列表项上设的样式包在外面，各写各的一层，排版时照样一层层算。
          const wrap = (el, html) => { const st = collectStyle(el); delete st['text-align']; return Object.keys(st).length ? ch.span(st, html) : html; };
          out.push(ch.pWrap('left', wrap(node, wrap(li, marker + inner))));
          return;
        }
        out.push(ch.pWrap('left', marker + inner)); // ol 递增序号、ul 圆点
      });
      return;
    }
    // 顶层 inline 元素（span/strong/a/br…）累积，最后包成一段（不丢富文本）
    inlineBuf.push(renderInlineNode(node, ch, {}));
  });
  flushInline();
  return out.join('\n');
}

// styleObjToStr 把样式对象序列化成中性 style（白名单顺序，hex 颜色直出）。
function styleObjToStr(s) {
  const order = ['color', 'background-color', 'font-size', 'font-style', 'font-weight', 'text-decoration'];
  const parts = [];
  for (const k of order) if (s[k]) parts.push(`${k}: ${s[k]}`);
  return parts.join('; ');
}

// NEUTRAL_CH 输出中性白名单 html（供 wangEditor 产出适配，下面 normalizeRichHtml 用）。
const NEUTRAL_CH = {
  ownStyle: true,
  span: (s, inner) => { const st = styleObjToStr(s); return st ? `<span style="${st};">${inner}</span>` : inner; },
  link: (href, s, inner) => { const st = styleObjToStr(s); return `<a href="${escapeHtml(href)}"${st ? ` style="${st};"` : ''}>${inner}</a>`; },
  pWrap: (align, inner) => `<p style="text-align: ${align};">${inner}</p>`,
};

// normalizeRichHtml 把任意富文本 html（如 wangEditor getHtml）适配成中性白名单 html：
// 经解析 → 只留白名单标签/属性/style → 重组。保存前调用，确保过后端 validateRichTextHTML。
export function normalizeRichHtml(html, parseDoc) {
  return richTextToInline(html, parseDoc, NEUTRAL_CH);
}
