// 原号排版在不同来源间差别很大。词表只提供线索，删改还要看位置、相邻内容和链接。
const assetQuery = new URL(import.meta.url).search;
const { hasLinkRun, isNearTail } = await import('./heading-detect.js' + assetQuery);
const { elemText } = await import('./rule-behavior-utils.js' + assetQuery);
import { SITE_BEHAVIOR } from './rule-defaults.gen.js';

const plain = e => elemText(e).replace(/[\u200b-\u200f\u2060\ufeff]/g, '').trim();
const textBlock = e => ['p', 'h', 'cap'].includes(e?.k);
const empty = e => e?.k === 'p' && !plain(e);
const label = text => text.replace(/[：:！!\s]+$/, '');
const compact = text => text.replace(/[\s，,：:。.|｜丨]/g, '');

export function joinRepostLeadQuotes(out, { quotePairs, quoteMarks }) {
  const first = out.findIndex(e => e.k !== 'author' && e.k !== 'img' && !empty(e));
  if (first < 0) return;
  const left = out[first];
  const mark = plain(left);
  if (!quotePairs.has(mark) || !['p', 'h'].includes(left.k) || hasLinkRun(left.runs)) return;
  let i = first + 1;
  while (empty(out[i])) i++;
  const lead = out[i++];
  if (lead?.k !== 'p' || !plain(lead) || quoteMarks.has(plain(lead))) return;
  while (empty(out[i])) i++;
  const right = out[i];
  if (!['p', 'h'].includes(right?.k) || plain(right) !== quotePairs.get(mark) || hasLinkRun(right.runs)) return;
  out.splice(first, i - first + 1, {
    ...lead, skipHeadingPromote: true,
    runs: [{ type: 'txt', text: mark }, ...lead.runs, { type: 'txt', text: plain(right) }],
  });
}

export function repostRules(behavior = {}) {
  function words(key) {
    const list = behavior.lists?.[key];
    return (Array.isArray(list) ? list : SITE_BEHAVIOR.lists[key]).map(s => s.trim()).filter(Boolean);
  }
  const pairs = words('repost_quote_pairs').map(pair => Array.from(pair)).filter(pair => pair.length === 2);
  const quotePairs = new Map(pairs);
  const quoteMarks = new Set(pairs.flat());
  const decorations = new Set(words('repost_decorations'));
  const actions = words('repost_actions');
  const targets = words('repost_targets');
  const captions = words('repost_captions');
  const recommendations = words('repost_recommendations');
  const credits = words('repost_credits');
  const sources = words('repost_sources');
  const rights = words('repost_rights');
  const has = (text, list) => list.some(word => text.includes(word));
  const source = text => sources.some(word => label(text) === word ||
    (text.startsWith(word) && /^\s*[：:]/.test(text.slice(word.length))));
  const notice = text => has(text, rights);
  const rightsHeading = text => rights.includes(label(text));
  const recommendation = text => recommendations.includes(label(text).replace(/^[「【\[]\s*|\s*[」】\]]$/g, ''));
  const possiblePromo = text => actions.some(action => {
    const start = text.indexOf(action);
    return start >= 0 && has(text.slice(start + action.length, start + action.length + 32), targets);
  });
  const multiRoleSplitRe = /(?:[，,；;]\s*|\s+)(?=(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|美编|翻译|编译|采访|统筹|审校|出品|来源|出处)\s*[：:｜|丨/／])/;
  const roleSegRe = /^(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|美编|翻译|编译|采访|统筹|审校|出品|来源|出处)\s*(?:[：:｜|丨]\s*[^。！？!?]{1,24}|[/／]\s*[^。！？!?，,；;]{1,24})$/;
  function credit(text) {
    const line = text.replace(/[\u200b-\u200f\u2060\ufeff]/g, '').replace(/^[|｜丨]\s*/, '').trim();
    if (line.length > 68) return '';
    for (const word of credits) {
      if (!line.startsWith(word)) continue;
      const suffix = line.slice(word.length).trim();
      if (!word.endsWith('为') && !/^[：:｜|丨/／]/.test(suffix)) continue;
      if (!word.endsWith('为') && /^[/／]/.test(suffix)) {
        const rawName = suffix.replace(/^[/／]\s*/, '');
        const parts = rawName.split(multiRoleSplitRe);
        if (!parts[0] || parts[0].length > 24 || /[。！？!?，,；;]/.test(parts[0])) continue;
        if (parts.slice(1).some(seg => !roleSegRe.test(seg))) continue;
        return rawName;
      }
      const name = suffix.replace(/^[：:｜|丨]\s*/, '').replace(/[。.]$/, '');
      if (name && !/[。！？]/.test(name)) return name;
    }
    return '';
  }
  function directive(text) {
    if (!possiblePromo(text) || text.length > 100 || notice(text) || source(text) || credit(text)) return false;
    const line = text.replace(/^(?:亲爱的读者.{0,10}?[，,！!]\s*)?(?:请您|请|欢迎|记得|别忘了|快来|立即|点击|识别|敬请|赶快|快|诚邀|实名)?\s*/, '');
    const action = actions.find(word => line.startsWith(word));
    if (!action) return false;
    const narrative = /^(?:是|的|后|时|成为|意味着|并非|可以|能够)/;
    return !narrative.test(line.slice(action.length)) && !targets.some(word =>
      line.includes(word) && narrative.test(line.split(word)[1]));
  }
  const caption = text => !notice(text) && !source(text) && !credit(text) && (captions.includes(label(text)) || directive(text) ||
    (/^(?:进|入|加|进入).{0,24}$/.test(text) && targets.some(word => label(text).endsWith(word))));
  return { quotePairs, quoteMarks, decorations, source, notice, rightsHeading, credit, recommendation, directive, caption, possiblePromo };
}

// 独立的推荐卡片区：只有配图、卡片图注、成组的导航链接或连续的推荐清单。
// 后面有普通段落、作者、图源或声明，就保留整段交给检查。
function removeRecommendationCards(elems, rules, referenceAfter) {
  const i = elems.findIndex((e, index) => isNearTail(elems, index) && textBlock(e) &&
    !hasLinkRun(e.runs) && rules.recommendation(plain(e)));
  if (i < 0 || referenceAfter(i)) return elems;
  const cards = elems.slice(i + 1);
  const titleList = /^点击.{0,6}标题.{0,6}阅读/.test(plain(cards[0]));
  const protectedLines = [];
  let images = 0;
  let entries = 0;
  for (const [index, e] of cards.entries()) {
    if (e.k === 'img') {
      images++;
      continue;
    }
    const t = plain(e);
    if (!textBlock(e) || rules.source(t) || rules.credit(t) || rules.rightsHeading(t)) return elems;
    if (rules.notice(t)) {
      protectedLines.push(e);
      continue;
    }
    if (empty(e) || rules.decorations.has(t) || rules.caption(t)) continue;
    // 推荐卡片的标题有时在图片前，有时被抓为普通段落。连续的完整句子不算卡片。
    const nextToImage = cards[index + 1]?.k === 'img' || cards[index - 1]?.k === 'img';
    const navigation = /^✎/.test(t) || /[|｜]/.test(t);
    if (t.length <= 72 && (navigation || ((titleList || nextToImage) && !/[。；]/.test(t)))) entries++;
    else if (e.k !== 'cap' || t.length > 90) return elems;
  }
  if (!(images >= 2 || (titleList && entries >= 3))) return elems;
  let start = i;
  if (elems[i - 1]?.k === 'cap' && plain(elems[i - 1]) === '关注我们' &&
      elems[i - 2]?.k === 'img' && /^END$/i.test(plain(elems[i - 3]))) start -= 3;
  return [...elems.slice(0, start), ...protectedLines];
}

const LEADING_REPOST_GIF_BANNER_MAX_RATIO = 0.45;
const LEADING_REPOST_GIF_NARROW_STRIP_RATIO = 0.28;
const LEADING_REPOST_GIF_SCAN_LIMIT = 5;
const LEADING_IMAGE_REF_RE = /(?:^[^。！？\n]{0,24}(?:上图|动图|图中|如图|图示|演示)|(?:如|见|看)上图)/;

function isGifImageSrc(src) {
  const lower = String(src || '').trim().toLowerCase();
  if (!lower) return false;
  return lower.startsWith('data:image/gif') ||
    /(?:^|[/?&])wx_fmt=gif(?:&|$)/.test(lower) ||
    /\/(?:sz_)?mmbiz_gif\//.test(lower) ||
    /\.gif(?:[?#]|$)/.test(lower);
}

function imageAspectRatio(elem) {
  const direct = Number(elem?.ratio || 0);
  if (direct > 0) return direct;
  const w = Number(elem?.width || 0);
  const h = Number(elem?.height || 0);
  return w > 0 && h > 0 ? h / w : 0;
}

function isLeadingRepostMetaLine(text, rules) {
  if (!text) return true;
  return Boolean(
    rules.credit(text) || rules.source(text) || rules.notice(text) || rules.caption(text) ||
    /^(?:本文(?:经授权)?转载自|本文(?:系|为).{0,40}(?:原创|首发|授权)|[（(]\s*ID\s*[：:]|\/\/\s*(?:来源|作者|编辑))/i.test(text)
  );
}

// 转载稿开头正文前的来源号品牌开场动图（如 FDL数食主张 900x300、食品板 1078x343、
// 新周刊 856x312 等横向 GIF 横幅）自动清理：除格式与比例外，还必须有可确认的横幅
// 结构特征（同行区另有配图、紧邻来源/署名元信息，或超窄 >=3.5:1 横条），且紧接正文
// 未引用“上图/动图”。无法确认（如正文前单独的 900x383 产品演示动图）一律保留。
function removeLeadingRepostGifBanners(elems, rules) {
  const limit = Math.min(elems.length, LEADING_REPOST_GIF_SCAN_LIMIT);
  const openingImgs = [];
  let hasOpeningMeta = false;
  let firstBodyIdx = -1;
  for (let i = 0; i < limit; i++) {
    const e = elems[i];
    if (!e || empty(e)) continue;
    if (e.k === 'img') {
      openingImgs.push(i);
      continue;
    }
    if ((e.k === 'cap' || e.k === 'p' || e.k === 'h') && isLeadingRepostMetaLine(plain(e), rules)) {
      hasOpeningMeta = true;
      continue;
    }
    firstBodyIdx = i;
    break;
  }
  if (!openingImgs.length) return elems;
  if (firstBodyIdx < 0) {
    for (let i = limit; i < elems.length; i++) {
      if (elems[i] && !empty(elems[i]) && textBlock(elems[i])) {
        firstBodyIdx = i;
        break;
      }
    }
  }
  const bodyRefsImage = firstBodyIdx >= 0 && LEADING_IMAGE_REF_RE.test(plain(elems[firstBodyIdx]));
  const lastOpeningImg = openingImgs[openingImgs.length - 1];
  const hasOtherOpeningImg = openingImgs.length >= 2;
  const drop = new Set();
  for (const i of openingImgs) {
    const e = elems[i];
    const ratio = imageAspectRatio(e);
    if (!isGifImageSrc(e.src) || ratio <= 0 || ratio > LEADING_REPOST_GIF_BANNER_MAX_RATIO) continue;
    const next = elems[i + 1];
    const nextIsRealPhotoCap = next?.k === 'cap' && !isLeadingRepostMetaLine(plain(next), rules);
    if (nextIsRealPhotoCap) continue;
    if (bodyRefsImage && i === lastOpeningImg) continue;
    const confirmedBanner = hasOtherOpeningImg || hasOpeningMeta || ratio <= LEADING_REPOST_GIF_NARROW_STRIP_RATIO;
    if (confirmedBanner) drop.add(i);
  }
  if (!drop.size) return elems;
  return elems.filter((_, i) => !drop.has(i));
}

// 只处理独立的读者互动尾。问句、留言邀请和结束符须成组，后面再有正文或来源就不动。
function removeCommentInvitation(elems, rules) {
  const end = elems.findLastIndex(e => textBlock(e) && /^[-—–－\s]*end[-—–－\s]*$/i.test(plain(e)));
  if (end < 1 || !isNearTail(elems, end) || hasLinkRun(elems[end].runs)) return elems;
  const credits = [];
  for (const e of elems.slice(end + 1)) {
    if (empty(e) || e.k === 'img') continue;
    const value = plain(e);
    if (!textBlock(e) || rules.source(value) || rules.rightsHeading(value)) return elems;
    if (rules.credit(value) || rules.notice(value) || /^(?:主编|统筹|编辑)\s*[丨｜:：]/.test(value)) credits.push(e);
    else return elems;
  }
  let i = end - 1;
  const album = elems[i];
  if (/^#[^#。\n]{1,24}合集$/.test(plain(album))) {
    // 公众号合集常是可点击的标签。正文内的相关报道、资料链接不在清理范围。
    const links = (album.runs || []).filter(r => r.type === 'link' && r.href);
    if (links.some(r => !/^https?:\/\/mp\.weixin\.qq\.com\/mp\/appmsgalbum(?:[?#]|$)/i.test(r.href))) return elems;
    i--;
  }
  const prompt = /^(?:(?:你|您).{1,48}[？?]\s*)?欢迎在评论区(?:留言互动|交流|留言|讨论)[！!。]?$/;
  if (!textBlock(elems[i]) || !prompt.test(plain(elems[i])) || hasLinkRun(elems[i].runs)) return elems;
  const prev = elems[i - 1];
  if (prev?.k === 'cap' && /^(?:你|您)(?:觉得|认为|看好|怎么看).{1,42}$/.test(plain(prev)) &&
      !hasLinkRun(prev.runs) && !rules.source(plain(prev))) {
    i--;
    const banner = elems[i - 1];
    if (banner?.k === 'img' && imageAspectRatio(banner) > 0 && imageAspectRatio(banner) <= 0.2) i--;
  }
  return i > 0 ? [...elems.slice(0, i), ...credits] : elems;
}

// 有资料或正文接在后面时不能整段截断。推广图片须有引导语，且后面有对应图注或已到文末、署名区。
export function cleanRepostPromos(elems, rules, referenceAfter) {
  elems = removeLeadingRepostGifBanners(elems, rules);
  elems = removeRecommendationCards(elems, rules, referenceAfter);
  elems = removeCommentInvitation(elems, rules);
  const kept = [];
  let removed = false;
  for (let i = 0; i < elems.length; i++) {
    const e = elems[i];
    const text = plain(e);
    // 单独的行动号召紧接结束符时，双方印证；正文中谈营销、标题里提到账号都不够。
    const afterEnd = /^END$/i.test(plain(kept.at(-1))) && !hasLinkRun(kept.at(-1)?.runs) &&
      i === elems.length - 1 && text.length <= 32 && rules.possiblePromo(text) && !rules.notice(text);
    if (e.k === 'p' && isNearTail(elems, i) && !hasLinkRun(e.runs) && rules.directive(text) &&
        text.length <= 40 && rules.source(plain(elems[i + 1])) && elems[i - 1]?.k !== 'img') continue;
    if (textBlock(e) && !hasLinkRun(e.runs) && (rules.directive(text) || afterEnd) &&
        (isNearTail(elems, i) || (i > 0 && i >= elems.length - 7 && elems[i + 1]?.k === 'img')) &&
        !referenceAfter(i)) {
      let end = i + 1;
      while (elems[end]?.k === 'img' || empty(elems[end])) end++;
      // 两个明确的关注、订阅指令之间，常夹着一句“看更多…”的宣传语。
      if (/^(?:看|获取|了解)更多.{1,24}$/.test(plain(elems[end])) && !hasLinkRun(elems[end].runs) &&
          !rules.notice(plain(elems[end])) && rules.directive(plain(elems[end + 1]))) {
        removed = true;
        i = end;
        continue;
      }
      const captions = end;
      while (textBlock(elems[end]) && !hasLinkRun(elems[end].runs) && rules.caption(plain(elems[end]))) end++;
      const next = plain(elems[end]);
      if (end === elems.length || end > captions || rules.credit(next) || rules.notice(next) || rules.recommendation(next)) {
        // 图片在提示上面时，只连带去掉带有明确扫码图注的那一张。
        if (afterEnd) kept.pop();
        if (e.k === 'cap' && kept.at(-1)?.k === 'img' && /二维码|扫码|扫描/.test(text)) kept.pop();
        removed = true;
        i = end - 1;
        continue;
      }
    }
    if (removed && e.k === 'p' && !hasLinkRun(e.runs) && !rules.notice(text) &&
        (/^[|｜]\s*(?:编辑|审核)\s*[：:]\s*.{1,32}$/.test(text) ||
         (/^若需转载/.test(text) && /(?:留言|私信)/.test(text) && /关注/.test(text)) ||
         (i === elems.length - 1 && /^END$/i.test(text)))) continue;
    kept.push(e);
  }
  return kept;
}

// 检查实际成品正文。页脚由 FoodTalks 自己添加，不参加原号推广识别，提示绝不写进成品。
export function reviewRepost(original, finalElems, lines, rules) {
  const issues = new Set();
  const body = finalElems.filter(e => e.k !== 'tip');
  const text = compact(body.map(e => e.lines?.join('') || plain(e)).join(''));
  const hasRefHeader = body.some(e => e.k === 'ref-header');
  for (const [i, e] of original.entries()) {
    if (!textBlock(e)) continue;
    const value = plain(e);
    const author = rules.credit(value);
    if (author && (i < 5 || isNearTail(original, i)) && !text.includes(compact(author))) issues.add('原作者可能遗漏');
    if (rules.notice(value) && !rules.rightsHeading(value) && !text.includes(compact(value))) issues.add('版权声明可能遗漏');
    if (rules.source(value) && !text.includes(compact(value)) && !(hasRefHeader && /^(参考来源|参考资料)$/.test(label(value)))) issues.add('资料来源可能遗漏');
  }
  for (const [i, e] of body.entries()) {
    const value = plain(e);
    if (rules.quoteMarks.has(value)) issues.add('引号单独成行');
    if (e.k === 'h' && (!/[\p{L}\p{N}]/u.test(value) || rules.credit(value) || rules.notice(value))) issues.add('小标题异常');
    if (isNearTail(body, i) && value.length <= 100 && textBlock(e) && !rules.notice(value) && !rules.source(value) &&
        (rules.possiblePromo(value) || rules.recommendation(value))) issues.add('可能残留原号推广');
  }
  const blank = line => /^<p(?:\s[^>]*)?>\s*(?:<br\s*\/?>|&nbsp;|\s)*<\/p>$/i.test(line);
  if (lines.some((line, i) => blank(line) && (!i || blank(lines[i - 1])))) issues.add('开头或段间有多余空行');
  return [...issues].join('、');
}
