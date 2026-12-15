// 公众号编辑器里一段字的写法：<span leaf=""> 包 <span textstyle="" style="…">字</span>，链接是 <span leaf=""> 包
// 带样式的 <a>。
//
// 公众号编辑器只认这两层上的字号、颜色、加粗、斜体。不套这两层的字刚粘进去显示正常，编辑器
// 过一阵重整文档时样式会全丢，整篇变回后台默认的 17 号黑字、加粗也没了。2026-04 给 FBIF 模板
// 修过一次，2026-11-30 FoodTalks食品资讯用的系列模板没跟上又出了一次。
//
// 公众号的渲染器（fbif.js、foodtalks-series.js、mp-blocks.js，表格格子经 table-renderer.js，底部富文本经
// rich-text-render.js）出的每段字都从这里拼；tests/wechat-text.test.mjs 逐个公众号账号核对：每段字预览里的
// 字号、颜色、加粗，只靠这两层也一样。网站渲染器不用。

// inner 已转义；attrs 是 leaf 自己要带的属性（以空格开头），FBIF 模板用它挂 class 给样式内联器。
export function wechatLeaf(inner, attrs = '') {
  return `<span leaf=""${attrs}>${inner}</span>`;
}

// 带样式的一段字：样式只写在 textstyle 上、leaf 不带样式，和公众号已发文章里编辑器自己存的一样
// （两层都写会让 em、% 这类相对字号叠乘放大）；加粗也写进 style，不用 <strong>。
export function wechatText(textHtml, style) {
  if (!style) return wechatLeaf(textHtml);
  return wechatLeaf(`<span textstyle="" style="${style}">${textHtml}</span>`);
}

// 带样式的链接：leaf 里直接是带样式的 <a>，字号颜色加粗写在 <a> 上、里面就是字。公众号已发文章里
// 编辑器自己存的链接都是这样（仓库里 23 篇原文的 41 个文字链接无一例外），FBIF 模板也一直这么出。
// hrefAttr 由调用方转义好。
export function wechatLink(textHtml, style, hrefAttr) {
  return wechatLeaf(`<a href="${hrefAttr}" style="${style}">${textHtml}</a>`);
}

// 表格格子里的一段字。cell 由 table-renderer 给（{ fontSize, color, bold, header }，表头白字加粗）；
// 正文格里的链接不写颜色，保持链接色；表头里的链接照写表头色（深底上的链接色看不清，
// 公众号去掉外站链接后也还是白字）。hrefAttr 由调用方转义好。
export function wechatCellText(textHtml, cell, { bold = false, hrefAttr = '' } = {}) {
  const c = cell || {};
  const size = c.fontSize ? `font-size: ${c.fontSize}px;` : '';
  const color = c.color && (!hrefAttr || c.header) ? ` color: ${c.color};` : '';
  const weight = c.bold || bold ? ' font-weight: bold;' : '';
  const style = `${size}${color}${weight}`.trim();
  return hrefAttr ? wechatLink(textHtml, style, hrefAttr) : wechatText(textHtml, style);
}

// 表格格子里的文字段、链接段（shared/table-renderer.js 的 renderers）；格子里的图由 table-renderer 出。
// esc、escAttr 由模板给（parser.js 那两个）；只有 http(s) 链接出成链接，别的只留字。
export function wechatTableRunRenderers({ esc, escAttr }) {
  return {
    text(r, cell) {
      if (r.type === 'txt') return wechatCellText(esc(r.text), cell, { bold: r.bold });
      return '';
    },
    link(r, cell) {
      if (r.type === 'link') {
        const h = r.href || '';
        return /^https?:\/\//i.test(h)
          ? wechatCellText(esc(r.text), cell, { bold: r.bold, hrefAttr: escAttr(h) })
          : wechatCellText(esc(r.text), cell, { bold: r.bold });
      }
      return '';
    },
  };
}

// 底部区块的富文本按这个写法出字：交给 blocks/rich-text-render.js 的 richTextToInline 当 ch。
// spanStyle(s) 把合并好的样式写成这段字的 style（各号的默认字号、颜色、字体在里面，所以每段字都带齐）；
// baseFontSize 是 em、% 的基准，相对字号先换成 px 再写，两层不会叠乘。
export function wechatRichChannel({ spanStyle, baseFontSize, pWrap }) {
  const attr = v => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return {
    baseFontSize,
    pWrap,
    text: (s, textHtml, href) => href ? wechatLink(textHtml, spanStyle(s), attr(href)) : wechatText(textHtml, spanStyle(s)),
  };
}
