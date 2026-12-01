// table-renderer.js — neutral inline table renderer shared by isolated templates.
// It imports no account/channel renderer, so FBIF / FoodTalks / Series stay physically separated.

// cell 是这个格子的字该长什么样（{ fontSize, color, bold, header }，表头是表头色加粗），给公众号渲染器
// 把格子里的字套成编辑器认的写法；网站渲染器不看它。
// 格子里的图：两个公众号模板都这么出（不带 class，复制时没有东西要内联）。
function cellImage(r) {
  if (r.type !== 'img' || !r.src) return '';
  const src = String(r.src).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const rpol = r.src.startsWith('http') ? ' referrerpolicy="no-referrer"' : '';
  const gifAttr = r.gif ? ' data-type="gif"' : '';
  return '<img src="' + src + '"' + gifAttr + rpol + ' style="max-width: 100%; height: auto; display: block; margin: 0 auto;" />';
}

export function renderTableCellRuns(runs, renderers = {}, cell = null) {
  const segs = [[]];
  for (const r of (runs || [])) {
    if (r.type === 'br') segs.push([]);
    else segs[segs.length - 1].push(r);
  }
  return segs.map(seg => seg.map(r => {
    if (r.type === 'img') return (renderers.image || cellImage)(r);
    if (r.type === 'txt') return renderers.text ? renderers.text(r, cell) : '';
    if (r.type === 'link') return renderers.link ? renderers.link(r, cell) : '';
    return '';
  }).join('')).join('<br>');
}

function colPercents(elem, colCount) {
  const cw = (Array.isArray(elem.colWidths) ? elem.colWidths : []).map(n => Number(n));
  if (cw.length !== colCount || colCount <= 1 || !cw.every(n => Number.isFinite(n) && n > 0)) return null;
  const total = cw.reduce((a, b) => a + b, 0);
  const pcts = cw.map(w => w / total * 100);
  const ints = pcts.map(p => Math.round(p));
  ints[ints.length - 1] += 100 - ints.reduce((a, b) => a + b, 0);
  return { pcts, ints };
}

function colgroupHTML(elem, colCount) {
  const cp = colPercents(elem, colCount);
  if (!cp) return '';
  return '<colgroup>' + cp.pcts.map((p, i) => `<col width="${cp.ints[i]}%" style="width: ${p.toFixed(2)}%;" />`).join('') + '</colgroup>';
}

export function renderTable(elem, opts = {}) {
  const rows = elem.rows || [];
  const colCount = rows.reduce((m, r) => Math.max(m, (r || []).length), 0);
  const headerBg = opts.headerBg;
  const headerColor = opts.headerColor;
  const borderColor = opts.borderColor;
  const fs = opts.fontSize;
  const pad = opts.padding;
  const headerBold = opts.headerBold !== false;
  const bodyColor = opts.bodyColor || 'rgba(0, 0, 0, 0.9)';
  const vertical = opts.verticalAlignMiddle ? ' vertical-align: middle;' : '';
  const cellBase = `border: 1px solid ${borderColor}; padding: ${pad}px; font-size: ${fs}px; text-align: center; word-break: break-word;${vertical}`;
  const headText = { fontSize: fs, color: headerColor, bold: headerBold, header: true };
  const bodyText = { fontSize: fs, color: bodyColor, bold: false };
  const renderers = opts.renderers || {};
  const cellHtml = (cell, text = bodyText) => renderTableCellRuns(cell && cell.runs, renderers, text);
  // 格子有没有内容按格子里的字和图算：只敲了空格的格子算空（字外面套了标签也不算内容），有图就不空。
  const hasContent = cell => ((cell && cell.runs) || []).some(r => (r.type === 'txt' || r.type === 'link')
    ? String(r.text || '').trim() !== ''
    : r.type === 'img');
  const isBanner = row => Array.isArray(row) && row.length >= 1 && hasContent(row[0]) &&
    row.slice(1).every(c => !hasContent(c));
  const headStyle = extraBorder => `padding: ${pad}px; font-size: ${fs}px; text-align: center; background-color: ${headerBg}; color: ${headerColor};` +
    (headerBold ? ' font-weight: bold;' : '') + ` border: 1px solid ${extraBorder};`;
  // cmsSurvival(网站渠道):真值审计(foodtalks.cn/news/62475)证实 CMS 粘贴/编辑链路会剥掉
  // td 内联样式与 colgroup,但保留 HTML 属性(border/cellpadding/width/align/bgcolor)与内容层
  // 标签(strong、img 的 style)。所以关键视觉同时写成属性与内容层标签,作为 td 样式被剥后的
  // 兜底;开启后预览视觉零变化。公众号不传此开关,输出字节不变。
  const survive = !!opts.cmsSurvival;
  const cp = survive ? colPercents(elem, colCount) : null;
  const vAttr = opts.verticalAlignMiddle ? ' valign="middle"' : '';
  const tdAttrs = (ci, isHeader) => survive
    ? ` align="center"${vAttr}${isHeader ? ` bgcolor="${headerBg}"` : ''}${cp ? ` width="${cp.ints[ci]}%"` : ''}`
    : '';
  const headContent = html => (survive && headerBold && html) ? `<strong>${html}</strong>` : html;
  const body = rows.map((row, ri) => {
    if (opts.bannerHeader && ri === 0 && colCount > 1 && isBanner(row)) {
      const bannerAttrs = survive ? ` align="center"${vAttr} bgcolor="${headerBg}"` : '';
      return `<tr><td colspan="${colCount}"${bannerAttrs} style="${headStyle(headerBg)}">${headContent(cellHtml(row[0], headText)) || '<br>'}</td></tr>`;
    }
    return '<tr>' + (row || []).map((cell, ci) => {
      const isHeader = !!(cell && cell.header);
      const style = isHeader
        ? cellBase + ` background-color: ${headerBg}; color: ${headerColor};${headerBold ? ' font-weight: bold;' : ''}`
        : cellBase + ` color: ${bodyColor};`;
      const inner = isHeader ? headContent(cellHtml(cell, headText)) : cellHtml(cell);
      return `<td${tdAttrs(ci, isHeader)} style="${style}">${inner || '<br>'}</td>`;
    }).join('') + '</tr>';
  }).join('');
  // outerBorder(网站渠道):CMS 富文本编辑器把无 border 属性的表格判为"无边框表格"并加虚线
  // 辅助线,FoodTalks 发布链路会把虚线带上线。border="1" + 同色内联外框让编辑器不再误判;
  // border-collapse: collapse 下外框与 td 边框合并,视觉零变化。公众号不传此开关,输出字节不变。
  const tableStyle = 'border-collapse: collapse; width: 100%; table-layout: fixed;' +
    (opts.outerBorder ? ` border: 1px solid ${borderColor};` : '') + (opts.marginAuto ? ' margin: 0 auto;' : '');
  const colgroup = opts.useColgroup === false ? '' : colgroupHTML(elem, colCount);
  return `<table${opts.outerBorder ? ' border="1"' : ''}${survive ? ` cellpadding="${pad}"` : ''} style="${tableStyle}">${colgroup}<tbody>${body}</tbody></table>`;
}
