// site-blocks.js — FoodTalks 网站渠道的底部区块渲染器（type → HTML）。
//
// 红线 #19：网站渲染器与公众号渲染器物理隔离——本文件不 import fbif.js / mp-blocks.js，
// 只 import 中性的 asset-library（占位符解析）。网站口径与公众号不同：颜色用 hex 直出（不转 rgb）、
// 无 mp-quote 字体栈、署名走 #888888。
//
// rich_html：原样输出 html_lines（复刻现有页脚段，字节一致，网站默认仍走此型）。
// 语义化块（text/image/titled_image/spacer）：字段化，网站口径样式，
// 供网站后续按语义化布局使用；图字段经选图器写 {{asset#id}}，由 resolveAssetRefs 解析。

const assetQuery = new URL(import.meta.url).search;
const { siteURL } = await import('../site-base.js' + assetQuery);
const { resolveAssetRefs } = await import('../asset-library.js' + assetQuery);
const { richTextToInline, richFontSize, browserParseDoc, escapeHtml, intOr, alignOr } = await import('../blocks/rich-text-render.js' + assetQuery);
const { filterSafeFooterHTMLLines } = await import('../footer-html-policy.js' + assetQuery);

function asLines(v) {
  if (Array.isArray(v)) return v;
  if (v == null || v === '') return [];
  return [String(v)];
}

const colorByte = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[0-9]{1,2})';
const triplet = String.raw`\s*${colorByte}\s*,\s*${colorByte}\s*,\s*${colorByte}\s*`;
const blockColor = new RegExp(String.raw`^(?:#[a-f0-9]{3}(?:[a-f0-9]{3}(?:[a-f0-9]{2})?)?|rgb\(${triplet}\)|rgba\(${triplet},\s*(?:0|1(?:\.0+)?|0?\.[0-9]+)\s*\))$`, 'i');

function color(value, fallback) {
  const raw = String(value || '').trim();
  return blockColor.test(raw) ? raw : fallback;
}

function safeImage(value, resolve) {
  const raw = String(value || '').trim();
  if (!raw || /[\x00-\x20\x7f"'<>\\]/.test(raw)) return '';
  // 在拼 <img> 前只解析 URL，不让素材原始尺寸覆盖编辑器的自适应宽度。
  if (/^\{\{asset[#:][a-z0-9][a-z0-9_-]{0,63}\}\}$/i.test(raw)) return escapeHtml(resolve([raw]));
  if (/^\/(?:assets|api)\//.test(raw) || /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(raw)) return escapeHtml(siteURL(raw));
  if (!/^https?:\/\//i.test(raw)) return '';
  try {
    const url = new URL(raw);
    return url.hostname && !url.username && !url.password ? escapeHtml(raw) : '';
  } catch { return ''; }
}

function imageHtml(src, width, title) {
  const w = width > 0 ? ` width="${width}"` : '';
  const style = width > 0 ? `width: ${width}px; ` : '';
  return `<p><img class="mc-img" style="display: block; margin-left: auto; margin-right: auto; ${style}max-width: 100%; height: auto;" src="${src}" alt="${escapeHtml(title)}"${w} /></p>`;
}

// siteBlockRenderers 返回网站渠道的「type → 渲染函数」表。
//   assetLibrary: config.modules.asset_library（用于解析 {{asset#id}} 占位符，兼容旧 {{asset:usage}}）
//   scope: 资产作用域，网站默认 'ft-default'
export function siteBlockRenderers(assetLibrary, scope = 'ft-default', opts = {}) {
  const resolve = (lines) => resolveAssetRefs(lines, assetLibrary, scope).join('\n');
  // P2 富文本：parseDoc 注入；siteCh 网站口径（hex 直出、无 mp-quote 字体栈）。
  const parseDoc = opts.parseDoc || browserParseDoc;
  const siteSpan = (s) => {
    const parts = [`color: ${color(s.color, '#544545')}`];
    if (richFontSize(s['font-size'])) parts.push(`font-size: ${s['font-size']}`);
    if (s['font-style'] === 'italic') parts.push('font-style: italic');
    if (s['font-weight'] === 'bold') parts.push('font-weight: bold');
    if (s['text-decoration'] === 'underline') parts.push('text-decoration: underline');
    if (s['background-color']) parts.push(`background-color: ${color(s['background-color'], 'transparent')}`);
    return parts.join('; ');
  };
  const siteCh = {
    span: (s, inner) => `<span style="${siteSpan(s)};">${inner}</span>`,
    link: (href, s, inner) => `<a href="${escapeHtml(href)}" style="${siteSpan(s)};">${inner}</a>`,
    pWrap: (align, inner) => `<p style="text-align: ${align};">${inner}</p>`,
  };
  return {

    // 间距模块（v2 原子）：定高留白段。height<=0 不输出（=运营删掉该间距）。
    spacer: (f) => {
      let h = Math.round(Number(f.height));
      if (!Number.isFinite(h) || h <= 0) return '';
      if (h > 200) h = 200; // 与 catalog schema(0..200) 一致，防脏本地数据渲出超大留白（codex review）
      return `<section style="height:${h}px;line-height:0;font-size:0;">&nbsp;</section>`;
    },

    // 文字模块：富文本 html 非空 → 渲染期转网站口径 inline-style（P2）；否则散字段回落。
    text: (f) => {
      const richHtml = String(f.html == null ? '' : f.html).trim();
      if (richHtml && parseDoc) {
        const out = richTextToInline(richHtml, parseDoc, siteCh);
        if (out) return out;
      }
      const lines = String(f.content == null ? '' : f.content).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (!lines.length) return '';
      const bg = color(f.background_color, '');
      const style = [
        `text-align: ${alignOr(f.align)}`,
        `font-size: ${intOr(f.font_size, 15)}px`,
        `color: ${color(f.text_color, '#544545')}`,
        f.italic ? 'font-style: italic' : '',
        f.bold ? 'font-weight: bold' : '',
        f.underline ? 'text-decoration: underline' : '',
        bg ? `background-color: ${escapeHtml(bg)}` : '',
      ].filter(Boolean).join('; ');
      return lines.map(line => `<p style="${style};">${escapeHtml(line)}</p>`).join('\n');
    },

    // 自定义内容：原样输出（网站默认页脚段即此型，字节一致）。
    rich_html: (f) => resolve(filterSafeFooterHTMLLines(asLines(f.html_lines))),

    image: (f) => {
      const src = safeImage(f.image, resolve);
      return src ? imageHtml(src, intOr(f.width, 0), '') : '';
    },

    // 标题配图：深蓝粗体小标题 + 居中二维码/横幅图 + 可选灰色斜体底部说明（如项目推文、加群、关注公众号）。
    titled_image: (f) => {
      const title = String(f.title == null ? '' : f.title).trim();
      const img = safeImage(f.image, resolve);
      const note = String(f.note == null ? '' : f.note).trim();
      const lines = [];
      if (title) {
        lines.push(`<p style="color: ${color(f.title_color, '#01396a')}; font-size: ${intOr(f.title_size, 20)}px;"><strong>${escapeHtml(title)}</strong></p>`);
        if (img) lines.push('<p><br /></p>');
      }
      if (img) {
        const w = f.width === 0 || f.width === '0' ? 0 : intOr(f.width, 600);
        lines.push(imageHtml(img, w, title));
      }
      if (note) {
        lines.push(`<p style="text-align: left;"><em><span style="color: #7f7f7f; font-size: 14px;">${escapeHtml(note)}</span></em></p>`);
      }
      return lines.join('\n');
    },
  };
}
