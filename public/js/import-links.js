// 导入框里的链接画成蓝色下划线（2026-10-28 用户：「这个输入框里，也要显示超链接的样式」）。
// textarea 画不了局部样式：编辑器在框后面垫一层排版一模一样的字，链接那几个字蓝色加下划线。
// 哪些字算链接用 linkRanges，与排版挂链接同一个认法。

const assetQuery = new URL(import.meta.url).search;
const { linkRanges } = await import('./clipboard-links.js' + assetQuery);

// 框里的字 → 一段段字，链接那段带 href。keepsLink 是当前排法留不留这条链接（贴图只留公众号文章链接），
// 不留的画成普通字；先按全部链接认锚文字再筛，筛掉的不让后面同字的链接提前认上。
export function linkSegments(text, links, keepsLink = () => true) {
  const lines = String(text || '').split('\n');
  const ranges = linkRanges(lines, links);
  const segments = [];
  lines.forEach((line, i) => {
    let pos = 0;
    for (const { start, end, href } of ranges[i].filter(range => keepsLink(range.href))) {
      if (start > pos) segments.push({ text: line.slice(pos, start) });
      segments.push({ text: line.slice(start, end), href });
      pos = end;
    }
    const rest = line.slice(pos) + (i < lines.length - 1 ? '\n' : '');
    if (rest) segments.push({ text: rest });
  });
  return segments;
}
