// 只识别已排好的 FoodTalks 文章结构，两条导入路径共用，不依赖渠道渲染器。
import { SITE_BOTTOM_BLOCKS } from './rule-defaults.gen.js';
const assetQuery = new URL(import.meta.url).search;
const { elemText } = await import('./rule-behavior-utils.js' + assetQuery);

const project = SITE_BOTTOM_BLOCKS.presets.find(p => p.id === 'project-article');
const projectHeadings = new Set(Object.values(project.blocks)
  .filter(b => b.type === 'titled_image').map(b => b.fields.title.replace(/\s/g, '').toLowerCase()));
const moreInfo = /^点击获取更多全球食品资讯[。！!]?$/;
const compact = e => elemText(e).replace(/\s/g, '');

export function projectFooterStart(elems) {
  const before = end => {
    let i = end - 1;
    while (i >= 0 && ['p', 'txt', 'blank'].includes(elems[i]?.k) && !compact(elems[i])) i--;
    return i;
  };
  const heading = i => projectHeadings.has(compact(elems[i]).toLowerCase());
  // 每组必须完整。图片下方的说明在不同导入路径可能是普通段落或图注。
  const groupBefore = end => {
    let i = before(end);
    if (['p', 'txt', 'cap'].includes(elems[i]?.k) && !heading(i)) i = before(i);
    if (elems[i]?.k !== 'img') return -1;
    i = before(i);
    return heading(i) ? i : -1;
  };

  let end = elems.length;
  const last = before(end);
  const linked = moreInfo.test(compact(elems[last]));
  if (linked) end = last;
  const i = before(end);
  const logo = elems[i];
  const knownLogo = logo?.k === 'img' && /foodtalks.?logo|ft_footer_logo|e155b7852c10a72f7b73157fdf9c4bf0/i.test([logo.alt, logo.src].join(' '));
  if (!linked && !knownLogo) return elems.length;

  // 编辑可单独关掉标志，或换一张图。末行链接前先试直接接二维码，再试隔一张标志。
  let start = knownLogo ? groupBefore(i) : groupBefore(end);
  if (start < 0 && !knownLogo && logo?.k === 'img') start = groupBefore(i);
  if (start < 0) return elems.length;
  const earlier = groupBefore(start);
  return earlier < 0 ? start : earlier;
}

export function isCopyrightNotice(text) {
  return /^[*＊•-]*(?:本文(?:为.{0,80}原创|为转载|转载自)|转载请联系出处)|不代表FoodTalks立场|版权(?:提示|声明)[。.！!]*$/i.test(String(text || '').replace(/\s/g, ''));
}
