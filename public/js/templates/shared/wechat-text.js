// 公众号编辑器里一段字的写法：<span leaf=""> 包 <span textstyle="" style="…">字</span>。
//
// 公众号编辑器只认这两层上的字号、颜色、加粗、斜体。不套这两层的字刚粘进去显示正常，编辑器
// 过一阵重整文档时样式会全丢，整篇变回后台默认的 17 号黑字、加粗也没了。2026-04 给 FBIF 模板
// 修过一次，2026-11-30 FoodTalks食品资讯用的系列模板没跟上又出了一次。
//
// 公众号的渲染器（fbif.js、foodtalks-series.js、mp-blocks.js）出的每段字都从这里拼；
// tests/wechat-text.test.mjs 逐个公众号账号核对成品里没有落在这两层外面的字。网站渲染器不用。

// inner 已转义；attrs 是 leaf 自己要带的属性（以空格开头），FBIF 模板用它挂 class 给样式内联器。
export function wechatLeaf(inner, attrs = '') {
  return `<span leaf=""${attrs}>${inner}</span>`;
}

// 带样式的一段字。style 两层都写：编辑器重整时不管留哪一层，字号颜色都还在。
// wrap 给链接用：把 textstyle 那层包进 <a>，链接仍在 leaf 里面（与 FBIF 模板同一层次）。
export function wechatText(textHtml, style, wrap = inner => inner) {
  if (!style) return wechatLeaf(wrap(textHtml));
  return wechatLeaf(wrap(`<span textstyle="" style="${style}">${textHtml}</span>`), ` style="${style}"`);
}
