// rule-behavior-foodtalks.js — FoodTalks 网站专属行为模板
//
// 与 public/js/rule-behavior.js（公众号）平行，不互相 import。
// 纯函数模块，不依赖 engine.js / 浏览器 API，可在 Node 直接测试。
//
// 输入：elems 数组（{k: 'p'|'h'|'img'|..., runs: [...]}）+ config 对象
// 输出：新的 elems 数组（不修改输入），其中部分元素被提升为：
//   - k:'author'      作者署名行（仅第一个非空 p 命中时）
//   - k:'tip'         文末版权声明
//   - k:'ref-header'  参考来源段头
//   - k:'ref-item'    参考来源条目（[1] [2] 等，遇非 [n] 段则停止）
//   - k:'footer-note' 文末图源/作者小字（网站「什么是系列」口径）

const assetQuery = new URL(import.meta.url).search;
const { isCopyrightNotice, projectFooterStart } = await import('./site-article-tail.js' + assetQuery);
const { resolveSitePreset, resolveSiteTipState, sanitizeSiteOverride } = await import('./blocks/block-merge.js' + assetQuery);
const { LIKE_PROMPT_RE, isNearTail, hasLinkRun } = await import('./heading-detect.js' + assetQuery);
const { cleanRepostPromos, joinRepostLeadQuotes, repostRules, reviewRepost } = await import('./foodtalks-repost.js' + assetQuery);
import { SITE_BEHAVIOR } from './rule-defaults.gen.js';

// ── 规则读取助手：共享实现收敛到 rule-behavior-utils.js（架构体检 S6，勿再本地复制）──
// behavior = config.behavior（服务端 raw 下发：{templates, params, lists, *_regex}）。
const {
  behaviorTemplate, behaviorParamStr, behaviorListRaw, isSeriesSiteConfig,
  compileBehaviorRegex, tryCompileBehaviorRegex,
  runsToText, elemText, stripSectionPrefix, hasSectionPrefix,
} = await import('./rule-behavior-utils.js' + assetQuery);

// 兼容导出：templates/foodtalks-site.js 等外部消费方仍以 compileSiteRegex 命名引用。
export const compileSiteRegex = compileBehaviorRegex;
// 编译 behavior.lists 里的正则字符串列表；缺省/全部非法时降级到 fallback RegExp 数组。
function compileMarkerList(behavior, key, fallback) {
  const strs = behaviorListRaw(behavior, key);
  if (strs) {
    const out = [];
    for (let index = 0; index < strs.length; index++) {
      const compiled = tryCompileBehaviorRegex(strs[index], `behavior.lists.${key}[${index}]`);
      if (compiled) out.push(compiled);
    }
    if (out.length) return out;
  }
  return fallback;
}
// 单条正则：优先 behavior.params.<key>.default，非法/缺省降级 fallback 字符串。
function behaviorRegex(behavior, key, fallback) {
  const src = behaviorParamStr(behavior, key, fallback);
  return tryCompileBehaviorRegex(src, `behavior.params.${key}.default`) || compileSiteRegex(fallback);
}
// Go 内置网站规则里的正则（开头 (?i) 表示不分大小写）编成普通 RegExp，规则缺这一列时兜底。
function siteRegexList(sources) {
  return sources.map(src => (src.startsWith('(?i)') ? new RegExp(src.slice(4), 'i') : new RegExp(src)));
}
const SITE_PARAM_DEFAULT = Object.fromEntries(Object.entries(SITE_BEHAVIOR.params).map(([key, param]) => [key, param.default]));
const SITE_TEMPLATE_DEFAULT = SITE_BEHAVIOR.templates;
function behaviorFieldRegex(behavior, key, fallback) {
  const src = typeof behavior[key] === 'string' && behavior[key] ? behavior[key] : fallback;
  return tryCompileBehaviorRegex(src, `behavior.${key}`) || compileSiteRegex(fallback);
}

export function siteFooterContext(config, { sourceName, isRepost }) {
  const mod = config?.modules?.bottom_blocks;
  const preset = resolveSitePreset(mod, { presetId: config?._bottomBlocksPresetId, sourceName, isRepost });
  const override = sanitizeSiteOverride(preset, config?._bottomBlocksOverride);
  const tipState = resolveSiteTipState(mod, override, { preset, isRepost });
  return { preset, override, tipState, isRepost };
}

// 公众号原文尾部专属标记 —— 网站发布版会把这一整段删除（更多文章导流、案例库
// 导流、加群/关注公众号引导、二维码、公众号口径的"提示："页脚）。只要正文里
// 出现下列任一标记，就把它及其后的所有元素全部切掉，正文主体到此为止。
//
// 设计为「找最早出现的标记作为切点」而非「从某固定段切到末尾」，是为了通配：
// 不同文章尾部模块的有无和顺序不同，公众号"提示："的措辞也可能不同（不一定是
// "欢迎转发朋友圈"），但下列任一标记一旦出现，其后必是公众号导流尾，网站不要。
const WECHAT_TRAILER_MARKERS = siteRegexList(SITE_BEHAVIOR.lists.wechat_trailer_markers);

// 外部媒体公众号的尾巴（矩阵、版权、商务合作等）。这类词在正文中偶尔也可能出现，
// 所以只在靠近文章尾部且有尾部确认信号时触发。
const EXTERNAL_MEDIA_TRAILER_MARKERS = [
  /^\s*延伸阅读\s*$/,
  /^\s*END\s*$/i,
  /^\s*版权声明[：:]?\s*$/,
  /红餐网已同步入驻/,
  /内容交流\s*[\/／]\s*采访\s*[\/／]\s*转载/,
  /品牌几何资讯矩阵/,
  /商务合作\s*[|｜]\s*(?:电话|微信)/,
  // 来源号文末关注引导，其后是账号口号（#128「本文经授权转载自Vista看天下，点击下方按钮立刻关注。」
  // 「不苛求正确，只好好说话。」，编辑在 FoodTalks 后台两行都删了）。
  /(?:点击|点)(?:下方|上方|蓝字|名片|卡片)[^，。！!]{0,12}关注/,
  // 「喜欢文章点击"在看、点赞、分享"」「点个在看」「分享、点赞、在看」（灵兽，整行加粗曾被升成小标题）。
  LIKE_PROMPT_RE,
];

const EXTERNAL_MEDIA_TAIL_CONFIRM_RE =
  /(?:来源[：:]|作者[：:]|版权声明|红餐网已同步入驻|内容交流\s*[\/／]\s*采访\s*[\/／]\s*转载|品牌几何资讯矩阵|商务合作\s*[|｜]\s*(?:电话|微信))/;

// 公众号口径的"提示："页脚特征句 —— "提示："段其后相邻几段命中其一，即认定它是
// 公众号原文自带的转载声明（而非正文里偶然出现的"提示："），应被网站口径页脚替换。
const WECHAT_TIP_SIGNATURES = siteRegexList(SITE_BEHAVIOR.lists.wechat_tip_signatures);

// 从 index i 起收集随后若干段文本，用于判断 i 处"提示："是否公众号页脚（其转载
// 声明常分散在"提示："之后的相邻几段）。
function collectFollowingText(elems, i) {
  let s = elemText(elems[i]);
  for (let j = i + 1; j < elems.length && j < i + 5; j++) {
    if (elems[j] && (elems[j].k === 'p' || elems[j].k === 'h' || elems[j].k === 'cap')) {
      s += '\n' + elemText(elems[j]);
    }
  }
  return s;
}

// 网站「什么是系列」包（behavior.params.site_variant=ft-series）：网站模板、联系区排版与这里共用这一个判断。
export { isSeriesSiteConfig };

export function matchesRefHeader(text, refHeaderRe) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  const stripped = stripSectionPrefix(raw);
  const candidates = [raw];
  if (stripped !== raw) candidates.push(stripped);
  // 兼容已持久化的旧规则：旧 regex 要求「参考来源：」必须带冒号；
  // 网站「什么是系列」成品标题是「七、参考来源」，无冒号。
  candidates.push(stripped + '：', stripped + ':');
  for (const candidate of candidates) {
    refHeaderRe.lastIndex = 0;
    if (refHeaderRe.test(candidate)) return true;
  }
  return false;
}

function splitFooterNoteLines(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const markers = ['本文作者：', '本文作者:', '本文图片来源：', '本文图片来源:'];
  for (const marker of markers) {
    const idx = raw.indexOf(marker);
    if (idx > 0) return [raw.slice(0, idx).trim(), raw.slice(idx).trim()].filter(Boolean);
  }
  return [raw];
}

function isExternalMediaTrailer(elems, i, text, markers) {
  if (!text || !isNearTail(elems, i)) return false;
  if (!markers.some(re => re.test(text))) return false;
  const following = collectFollowingText(elems, i);
  if (/^\s*END\s*$/i.test(text)) return EXTERNAL_MEDIA_TAIL_CONFIRM_RE.test(following);
  return true;
}

// 切点守卫：候选切点之后若仍存在「参考来源」段头，说明正文主体未结束（正文联系
// 板块里的「扫码关注XX」「微信公众号」等字样会撞上导流标记——上海艾录文实测：
// 联系区图注「（扫码关注上海艾录）」后面还有完整的参考来源/文末署名，绝不能切）。
// 真正的公众号导流尾固定在参考来源之后，所以「后方还有参考来源 → 跳过该候选切点」。
function hasRefSectionAfter(elems, i, refHeaderRe, rules) {
  if (!refHeaderRe) return false;
  const patterns = Array.isArray(refHeaderRe) ? refHeaderRe : [refHeaderRe];
  for (let j = i + 1; j < elems.length; j++) {
    const e = elems[j];
    if (rules?.source(elemText(e).trim())) return true;
    if (!e || (e.k !== 'p' && e.k !== 'h')) continue;
    if (patterns.some(re => matchesRefHeader(elemText(e), re))) return true;
  }
  return false;
}

// 从尾部裁掉公众号导流段。返回 { elems, cutWechatTip } ——cutWechatTip 表示是否
// 切掉了公众号口径的"提示："页脚（决定后续是否要补一段网站口径页脚）。
export function stripWechatTrailer(elems, markers, signatures, externalMarkers, refHeaderRe, rules) {
  const trailerMarkers = markers || WECHAT_TRAILER_MARKERS;
  const tipSignatures = signatures || WECHAT_TIP_SIGNATURES;
  const mediaMarkers = externalMarkers || EXTERNAL_MEDIA_TRAILER_MARKERS;
  const referenceAfter = i => hasRefSectionAfter(elems, i, refHeaderRe, rules);
  if (rules) elems = cleanRepostPromos(elems, rules, referenceAfter);
  const textAt = i => {
    const e = elems[i];
    if (!e) return '';
    // 导流标记可能落在正文段(p)或图注(cap，如 "/ 更多文章 /")里，两者都要检查；
    // 图(img)无文本，跳过其文本判定但不阻断扫描。
    return (e.k === 'p' || e.k === 'h' || e.k === 'cap') ? elemText(e) : '';
  };
  // 「提示：」可能被抓成标题或图注；以文案和后续尾注确认是公众号页脚。
  const isWechatTip = (i, text) => {
    const match = /^\s*提示[：:](.*)$/s.exec(text);
    if (!match) return false;
    // 不能跨过一段普通提醒，把后面另一条真正的声明算在这条提醒头上。
    const first = match[1].trim() || textAt(i + 1).trim();
    if (!isNearTail(elems, i) && !isCopyrightNotice(first)) return false;
    if (!isCopyrightNotice(first) && !tipSignatures.some(re => re.test(first))) return false;
    return tipSignatures.some(re => re.test(collectFollowingText(elems, i))) || isRepostDisclosure(elems[i + 1]);
  };
  // 切点之后仍有公众号「提示：」页脚（#128：来源号关注引导在 FBIF 页脚之前）→ 照样补网站声明。
  const tipCutAfter = from => {
    for (let j = from; j < elems.length; j++) if (isWechatTip(j, textAt(j))) return true;
    return false;
  };
  const cut = (i, cutWechatTip) => {
    const kept = elems.slice(0, i);
    if (rules) {
      // 只在推荐栏目之前收本篇署名。版权标题和下一段声明有时被拆开。
      let recommendations = false;
      for (let j = i; j < elems.length; j++) {
        const value = textAt(j).trim();
        if (rules.recommendation(value) || /^\/?\s*更多文章/.test(value)) recommendations = true;
        if (rules.rightsHeading(value)) {
          const next = textAt(j + 1).trim();
          if (next && !mediaMarkers.some(re => re.test(next)) && !trailerMarkers.some(re => re.test(next)) &&
              !rules.directive(next) && !rules.recommendation(next)) {
            kept.push(elems[j], elems[++j]);
          }
        } else if (rules.notice(value) || (!recommendations && rules.credit(value))) {
          kept.push(elems[j]);
        }
      }
    }
    return { elems: kept, cutWechatTip };
  };
  for (let i = 0; i < elems.length; i++) {
    const text = textAt(i);
    if (isWechatTip(i, text)) {
      if (referenceAfter(i)) continue;
      return cut(i, true);
    }
    // 正文提及引导语不能触发截断。整行的固定栏目名和文末的明确指令才是切点。
    const marker = text && trailerMarkers.find(re => re.test(text));
    if (rules && (rules.source(text) || rules.notice(text))) continue;
    if (rules && marker && marker.exec(text.trim())?.[0] !== text.trim()) {
      const callToAction = rules.directive(text) ||
        /^(?:请|欢迎)?(?:扫码|长按|扫描).{0,8}(?:关注|加群|进群)(?:[“「【]|$)/.test(text.trim());
      if (!callToAction || !isNearTail(elems, i)) continue;
    }
    if (marker || isExternalMediaTrailer(elems, i, text, mediaMarkers)) {
      if (referenceAfter(i)) continue;
      return cut(i, tipCutAfter(i + 1));
    }
  }
  return { elems, cutWechatTip: false };
}

const OWN_ACCOUNT_NAME_RE = /FBIF|食品饮料创新|FoodInnovation|^FoodTalks$/i;

export function isOwnAccountName(name) {
  return OWN_ACCOUNT_NAME_RE.test(String(name || '').trim());
}

function sameArticlePage(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try {
    const left = new URL(a);
    const right = new URL(b);
    left.hash = '';
    right.hash = '';
    return left.href === right.href;
  } catch {
    return false;
  }
}

function isTipSourceUrl(value) {
  if (!/^https?:\/\/[^/\\?#\s]/i.test(value)) return false;
  try {
    return /[^.]/.test(new URL(value).hostname);
  } catch {
    return false;
  }
}

// 转载声明《标题》该链到哪：有阅读原文就用阅读原文；自家号转发且没有原文时
// 空着，绝不把提交的自家公众号转载页当成出处。
export function pickSiteTipSourceUrl(data = {}, elems = [], repost = false) {
  const original = String(data.original_source_url || '').trim();
  const selfLink = repost && sameArticlePage(original, data.submitted_source_url) && isOwnAccountName(String(data.source_name || '').trim());
  if (!selfLink && isTipSourceUrl(original)) return original;
  const submitted = String(data.source || '').trim();
  if (!isTipSourceUrl(submitted)) return '';
  const sourceName = String(data.source_name || '').trim();
  const declared = extractRepostSource(elems);
  const submittedRepost = repost && sameArticlePage(submitted, data.submitted_source_url);
  if (isOwnAccountName(sourceName) && (submittedRepost || (declared && !isOwnAccountName(declared)))) {
    return '';
  }
  return submitted;
}

// 网站口径提示页脚（替换公众号页脚）。格式对齐 foodtalks.cn 发布版：
//   提示：
//   *本文为FBIF食品饮料创新（ID：FoodInnovation）原创《标题》，不代表FoodTalks
//   立场，转载请联系出处。
// 标题缺失时省略书名号段，保持声明仍可读。
// 返回值拆为 title（"提示："）+ rest_runs（正文 runs 数组，保留链接），
// 供 foodtalks-site.js 的 tip 分支渲染为两段式。
export function buildSiteFooterTipElem(title, opts = {}) {
  const t = String(title || '').trim();
  const behavior = opts.behavior || {};
  // 来源机构：转载文章用提取到的原始来源（如「食品内参」），FBIF 原创 / 无来源
  // 用默认全称。基石实测：转载文提示声明为「*本文为{来源}原创…」。
  // repost 且说不出来源（自家号明写「本文为转载文章」的稿子，#294）→「*本文为转载文章」。
  const source = String(opts.source || '').trim();
  const fbifSourceRe = behaviorRegex(behavior, 'fbif_source_pattern', SITE_PARAM_DEFAULT.fbif_source_pattern);
  const isFbif = !source || fbifSourceRe.test(source);
  const prefix = !isFbif
    ? `*本文为${source}原创`
    : opts.repost
      ? behaviorTemplate(behavior, 'site_tip_prefix_repost', SITE_TEMPLATE_DEFAULT.site_tip_prefix_repost)
      : behaviorTemplate(behavior, 'site_tip_prefix_fbif', SITE_TEMPLATE_DEFAULT.site_tip_prefix_fbif);
  const suffix = behaviorTemplate(behavior, 'site_tip_suffix', SITE_TEMPLATE_DEFAULT.site_tip_suffix);
  const runs = [{ type: 'txt', text: prefix }];
  if (t) {
    const label = `《${t}》`;
    // 原文链接只用传入的 sourceUrl（processBlocks 按 pickSiteTipSourceUrl 从 data 取）；
    // 空串表示「这篇转载没有可核验的原文」，不得再回退到提交的公众号链接。
    const sourceUrl = String(opts.sourceUrl || '').trim();
    if (sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
      runs.push({ type: 'link', text: label, href: sourceUrl });
    } else {
      runs.push({ type: 'txt', text: label });
    }
  }
  runs.push({ type: 'txt', text: suffix });
  return { k: 'tip', synthetic: true, copyrightTip: true, title: behaviorTemplate(behavior, 'tip_title_default', SITE_TEMPLATE_DEFAULT.tip_title_default), rest_runs: runs };
}

function parseRepostSourceName(raw) {
  let name = String(raw || '').trim();
  const cut = name.search(/[，,。；;]/);
  if (cut >= 0) name = name.slice(0, cut);
  name = name.replace(/[（(]\s*ID[：:][^）)]*[）)]?\s*$/i, '').trim();
  const colonCut = name.search(/：/);
  if (colonCut >= 0) name = name.slice(0, colonCut).trim();
  // 先检查数据出处（含《》书名号，如「来源：《中国食品工业年鉴》」），再剥外层引号，防数据出处覆盖整篇来源。
  if (!name || isDataCitationSource(name)) return '';
  name = name.replace(/^[「」"“”]+|[「」"“”]+$/g, '').trim();
  if (!name || isDataCitationSource(name)) return '';
  return name;
}

// 从 elems 中提取转载来源机构名（用于提示声明 prefix）。与 api/publish_provenance.go 的 declaredSourceIn
// 同口径：只扫头部前 12 个文本块与尾部 35% 区域（不扫正文中段，避免把「出处／某品牌官网」误当整篇来源），
// 去掉「（ID：xxx）」尾注、外层引号和「，作者：…」等后续段，保留纯机构名。在 stripWechatTrailer 切尾【之前】调用。
export function extractRepostSource(elems, behavior = {}) {
  if (!Array.isArray(elems)) return '';
  const sourceRe = behaviorRegex(behavior, 'repost_source_regex', SITE_PARAM_DEFAULT.repost_source_regex);
  const tailFrom = Math.floor(elems.length * 0.65);
  let textSeen = 0;
  for (let i = 0; i < elems.length; i++) {
    const e = elems[i];
    if (!e || ['img', 'cap', 'video', 'table'].includes(e.k)) continue;
    textSeen++;
    if (textSeen > 12 && i < tailFrom) continue;
    if (e.k !== 'p') continue;
    const text = runsToText(e.runs).trim();
    if (!text || text.length > 80) continue;
    const m = text.match(sourceRe) || barToColon(text).match(sourceRe); // 「来源｜X」「来源丨X」「出处／X」同「来源：X」（红线 17/40）
    if (!m) continue;
    const name = parseRepostSourceName(m[1]);
    if (!name) continue;
    return name;
  }
  return '';
}

// 正文明写「本文为转载文章」（公众号「提示：」页脚那句，可带「，原文标题为《…》」），
// 与 api/publish_provenance.go 的 explicitSiteRepostDisclosure 同值（去空白的差别见 api/testdata/twin-exams/provenance.json）。
const REPOST_DISCLOSURE_RE = /^本文为转载文章(?:[，,：:].*)?[。.!！]?$/;

function isRepostDisclosure(e) {
  return !!e && (e.k === 'p' || e.k === 'h' || e.k === 'cap') &&
    REPOST_DISCLOSURE_RE.test(elemText(e).replace(/[*＊\s]/g, ''));
}

function hasRepostDisclosure(elems) {
  return elems.some(isRepostDisclosure);
}

// 这篇是谁的：开头署名和文末声明都照它写。编辑在网页上点了「原创」就是原创；后台交来判定
// （opts.provenance：发布流程、网页导入、排版接口都带，和 CMS 原创/转载同一个函数，认 AI 抽的出处、
// 「本文转载自X」「本文来源于X」等写法）就照它；没有判定时（Word、粘贴）自己看：正文「来源：X」或
// 非自家公众号名 → 转载；明写「本文为转载文章」→ 转载、不点名。转载时正文「来源：X」优先（编辑手改的口径）。
function siteProvenance(elems, opts, behavior) {
  if (opts.manualStrategy === 'original') return { repost: false, source: '' };
  if (!opts.isRepost && opts.manualStrategy !== 'repost') return { repost: false, source: '' };
  const accountSource = String(opts.sourceName || '').trim();
  const declared = extractRepostSource(elems, behavior);
  const declaredExternal = declared && !isOwnAccountName(declared) ? declared : '';
  const accountExternal = accountSource && !isOwnAccountName(accountSource) ? accountSource : '';
  const decided = opts.provenance;
  const manualRepost = opts.manualStrategy === 'repost';
  if (manualRepost || typeof decided?.original === 'boolean') {
    if (!manualRepost && decided.original) return { repost: false, source: '' };
    const decidedSource = String(decided?.source || '').trim();
    const decidedExternal = decidedSource && !isOwnAccountName(decidedSource) ? decidedSource : '';
    return { repost: true, source: declaredExternal || decidedExternal || accountExternal };
  }
  const external = declaredExternal || accountExternal;
  return { repost: !!external || hasRepostDisclosure(elems), source: external };
}

// 开头已写明转载自谁（「本文转载自公众号新周刊」「本文来源于界面新闻」「文章授权转载自每日人物」，
// #19/#102/#119/#309/#311 编辑都原样留着）：开头不再补「本文为X原创」，免得来源说两遍。
const HEAD_REPOST_NOTE_RE = /^(?:本文|文章)[^，,。；;]{0,8}?(?:转自|转载自|转载于|来源于|来自|首发于)/;

function openingDeclaresSource(out) {
  let seen = 0;
  for (const e of out) {
    const text = !e ? '' : e.k === 'author' ? String(e.text || '').trim() : e.k === 'p' ? runsToText(e.runs).trim() : '';
    if (!text) continue;
    if (HEAD_REPOST_NOTE_RE.test(text)) return true;
    if (++seen >= 3) return false;
  }
  return false;
}

function isDataCitationSource(name) {
  return name.length > 30 || /[《》]|报告|数据|图表|调研|统计/.test(name);
}

// 合成网站口径开头作者行：FoodTalks 编辑会把公众号正文【尾部】的「来源：X」「作者：Y，
// 编审：Z」重写成统一格式放到文章【开头】（基石 62245/62246/62238 即如此）。当公众号
// 开头没有作者行、但正文里能提取到来源/作者时，据此合成一行，渲染成 14px 灰斜体署名。
// 格式：「本文为{来源}原创，{作者：Y，编审：Z}，转载请联系出处。」缺项自动省略。
// fallbackSource：正文里没有「来源：X」时用的来源（转载稿的公众号名）。
export function buildAuthorLineFromSource(elems, behavior = {}, fallbackSource = '') {
  if (!Array.isArray(elems)) return '';
  const source = extractRepostSource(elems, behavior);
  const bar = headBarAuthor(elems, creditLineTester(behavior));
  return openingAuthorLine(elems, source || String(fallbackSource || '').trim(), behavior, bar);
}

// 开头署名：有来源写「本文为{来源}原创，{作者：Y，编审：Z}，转载请联系出处。」，没有来源只写作者整行。
// bar 是 headBarAuthor 认出的开头竖线署名；没有就照旧找第一行冒号「作者：X」（原样保留其后「编审/编辑：…」），
// 再兜底头尾合行的「来源丨X，作者：Y」「来源/X，作者：Y」。
// elems 用切过尾的正文（「更多文章」里下期的作者不算）。
const COMBINED_SOURCE_AUTHOR_RE = /^(?:来源|出处)\s*[：:｜|丨/／]\s*([^，,。；;]{1,64})[，,；;]\s*((?:作者|撰文|撰稿|文)\s*[：:｜|丨/／]\s*.+)$/;

function normalizeCombinedAuthorSeg(rawSeg) {
  let seg = String(rawSeg || '').trim().replace(/[。\s]*$/, '');
  seg = seg.replace(/^(?:作者|撰文|撰稿|文)\s*[：:｜|丨/／]\s*/, '作者：');
  seg = seg.replace(/(?:\s+|[，,；;]\s*)(编辑|编审|责编|主编|美编|翻译|编译|采访|统筹|审校)\s*[：:｜|丨/／]\s*/g, '，$1：');
  return seg;
}

function collectAdjacentHeadSources(arr, idx, used) {
  if (!used) return;
  const add = item => (Array.isArray(used) ? used.push(item) : used.add(item));
  for (let j = idx - 1, taken = 0; j >= 0 && taken < 2; j--) {
    const prev = arr[j];
    if (isEmptyP(prev)) continue;
    if (!prev || prev.k !== 'p') break;
    const prevLine = cleanLineText(prev);
    if (prevLine.length <= 40 && HEAD_SOURCE_LINE_RE.test(prevLine)) {
      // 保留带原稿链接的来源行（红线 40），不标记为已消费删除。
      if (!hasLinkRun(prev.runs)) add(prev);
      taken++;
      continue;
    }
    break;
  }
}

function openingAuthorLine(elems, source, behavior = {}, bar = null, consumed = null, combinedRef = null) {
  let authorSeg = bar ? bar.seg : '';
  for (let i = 0; !bar && i < elems.length; i++) {
    const e = elems[i];
    if (!e || e.k !== 'p') continue;
    const text = cleanLineText(e);
    if (COLON_AUTHOR_RE.test(text)) {
      authorSeg = text.replace(COLON_AUTHOR_RE, '作者$1').replace(/[。\s]*$/, '');
      if (i <= HEAD_CREDIT_SCAN + 2) collectAdjacentHeadSources(elems, i, consumed);
      break;
    }
  }
  if (!bar && !authorSeg) {
    let seen = 0;
    for (let i = 0; i < elems.length; i++) {
      const e = elems[i];
      if (!e || e.k !== 'p') continue;
      const text = cleanLineText(e);
      if (!text) continue;
      seen++;
      if (seen > HEAD_CREDIT_SCAN && !isNearTail(elems, i)) continue;
      const m = text.match(COMBINED_SOURCE_AUTHOR_RE);
      if (!m) continue;
      // 只从已确认属于文章的来源行提取合行作者，过滤「来源：《中国食品工业年鉴》，作者：王某」等数据引用。
      const srcName = parseRepostSourceName(m[1]);
      if (!srcName || (source && srcName !== source)) continue;
      authorSeg = normalizeCombinedAuthorSeg(m[2]);
      if (combinedRef) combinedRef.elem = e;
      if (consumed && !hasLinkRun(e.runs)) consumed.add(e);
      break;
    }
  }
  if (source) return repostAuthorLine(source, authorSeg, behavior);
  if (!authorSeg) return '';
  return /[。.]$/.test(authorSeg) ? authorSeg : authorSeg + '。';
}

const COLON_AUTHOR_RE = /^作者\s*([：:])\s*/;
// 开头署名组：前 5 段文字（图、图注不算），加上从那里起连着的署名行（#418 出品、作者、编辑排在头图后面）。
export const HEAD_CREDIT_SCAN = 5;
// 竖线、斜线写的作者（红线 17：作者、撰文、撰稿、文都算作者，「文｜范婷婷」「作者/甲」「作者丨乙」）。
const HEAD_AUTHOR_BAR_RE = /^(?:(?:作者|撰文|撰稿|文)\s*[｜|丨]\s*|(?:作者|撰文|撰稿|文)\s*[/／]\s*(?=[^。！？!?，,；;]{1,24}$))/;

// 开头署名组里竖线写的作者（「作者｜李佳琪」「作者 | koko」「文｜范婷婷」，#418/#427），写成「作者：X」，紧跟的
// 编辑、翻译…行照细则 §40 一起并进来，夹在中间的「来源：X」跳过；连着的署名行被图隔开就不算连着。返回 { seg, used }，used 是并进去的那几行，阶段 4.5 连同它们
// 所在的那串署名行一起删。只看开头署名组（正文中段书评的「作者 | 张三」不算）；开头先出现冒号作者时让给冒号那条路。
// arr 用切过尾的正文（「更多文章」里下期的作者不算）。
function headBarAuthor(arr, isCredit) {
  let seen = 0;
  let prevCredit = false;
  for (let i = 0; i < arr.length; i++) {
    const e = arr[i];
    if (!e || isEmptyP(e)) continue;
    if (e.k !== 'p' && e.k !== 'h') {
      prevCredit = false;
      continue;
    }
    const credit = e.k === 'p' && isCredit(e);
    if (++seen > HEAD_CREDIT_SCAN && !(credit && prevCredit)) return null;
    prevCredit = credit;
    if (e.k !== 'p') continue;
    const text = cleanLineText(e);
    if (COLON_AUTHOR_RE.test(text)) return null;
    if (!HEAD_AUTHOR_BAR_RE.test(text)) continue;
    let seg = '作者：' + text.replace(HEAD_AUTHOR_BAR_RE, '').replace(/[。\s]*$/, '');
    const used = [e];
    // 紧挨在开头作者行前面的「出品/联商专栏」「出处／创新零售社」同属开头署名组，一并消费清理。
    collectAdjacentHeadSources(arr, i, used);
    for (let j = i + 1; j < arr.length; j++) {
      const next = arr[j];
      if (isEmptyP(next)) continue;
      if (!next || next.k !== 'p') break;
      const line = cleanLineText(next);
      if (line.length <= 40 && HEAD_SOURCE_LINE_RE.test(line)) {
        if (!hasLinkRun(next.runs)) used.push(next);
        continue;
      }
      const converted = barToColon(line);
      if (!CREDIT_LINE_RE.test(converted) || editorDialogue(converted)) break;
      const item = converted.replace(/[，,。.\s]*$/, '');
      if (!hasCredit(seg, item)) seg += '，' + item;
      used.push(next);
    }
    return { seg, used };
  }
  return null;
}

// 竖线分隔写成中文冒号（「编辑 | 陆一鸣」→「编辑：陆一鸣」）；斜线只转换明确署名/出处前缀且无句末标点的短行
// （来源/出处同 Go publish_provenance.go，放行 30 字 + 可选「（ID：…）」与「，作者：…」合行），避免误改「设计/生产一体化」等正文。
function barToColon(text) {
  return String(text || '')
    .replace(/^([^\s：:｜|丨/／]{1,6})\s*[｜|丨]\s*/, '$1：')
    .replace(/^(来源|出处)\s*[/／]\s*(?=[^。！？!?，,；;（(]{1,30}(?:\s*[（(]\s*(?:ID|id|Id)[：:][^）)。！？!?，,；;]{1,40}[）)])?(?:$|[，,；;]\s*(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|出品|编译|翻译)\s*[：:｜|丨/／]))/, '$1：')
    .replace(/^(作者|撰文|撰稿|文|编辑|编审|责编|主编|出品)\s*[/／]\s*(?=[^。！？!?，,；;]{1,24}(?:$|[，,；;]\s*(?:作者|撰文|撰稿|文|编辑|编审|责编|主编|出品|编译|翻译)\s*[：:｜|丨/／]))/, '$1：');
}

// 署名里已经有这一项：逐项比，冒号、竖线、斜线、空格、句末标点不算（「编辑:乙」和「编辑｜乙」是同一项，不并两遍；
// 「编辑：张晓」和「编辑：张晓明」是两项）。
function hasCredit(text, credit) {
  const key = v => String(v || '').replace(/[\s：:｜|丨/／。.]/g, '');
  const want = key(credit);
  return String(text || '').split(/[，,]/).some(item => key(item) === want);
}

function cleanLineText(e) {
  return runsToText(e.runs).replace(/[\u200b-\u200f\u2060\ufeff]/g, '').trim();
}

// 转载稿开头署名：「本文为{来源}原创，{作者：Y，编辑：Z}，转载请联系出处。」
// （红线下放：{source} 占位，缺省降级同值 const）。
function repostAuthorLine(source, authorSeg, behavior = {}) {
  const prefixTpl = behaviorTemplate(behavior, 'author_line_repost_prefix', SITE_TEMPLATE_DEFAULT.author_line_repost_prefix);
  const suffixTpl = behaviorTemplate(behavior, 'author_line_repost_suffix', SITE_TEMPLATE_DEFAULT.author_line_repost_suffix);
  const seg = String(authorSeg || '').replace(/[，,。.\s]*$/, '');
  return prefixTpl.replace('{source}', source) + (seg ? '，' + seg : '') + suffixTpl;
}

// 署名后紧跟的「编辑/翻译/编译/采访：…」并进署名（编辑手改的 #126/#127/#257/#277 口径）。
// 已是「…，转载请联系出处。」的转载署名插在尾句前，否则接在末尾并以句号收。
const EDITOR_CREDIT_RE = /^(?:编辑\s*[：:｜|丨]\s*([^。！？!?]{1,40})。?|编辑\s*[/／]\s*([^。！？!?，,；;]{1,24}))$/;
function editorDialogue(text) {
  return /^编辑\s*[：:｜|丨]/.test(text) && !EDITOR_CREDIT_RE.test(text);
}

const CREDIT_LINE_RE = /^(?:(?:编辑|编审|责编|主编|美编|翻译|编译|采访|统筹|审校)\s*[：:｜|丨]|(?:编辑|编审|责编|主编)\s*[/／]\s*[^。！？!?，,；;]{1,24}$)/;
// 开头「来源：联商网」「出品/联商专栏」已写进「本文为联商网原创」，夹在署名和「编译：李言」之间时跳过
// （#162/#187，编辑手改成「本文为联商网原创，编译：李言，转载请联系出处。」）。
// 该行本身由阶段 4.5 删掉。
const HEAD_SOURCE_LINE_RE = /^(?:(?:来源|出处|出品)\s*[：:｜|丨]\s*\S|(?:来源|出处|出品)\s*[/／]\s*[^。！？!?，,；;]{1,24}$)/;

// 头尾裸署名行（Go 内置网站规则 tail_credit_regex，规则缺省时兜底）。
// 两个角色可用「/」并列：「新视觉/创意：BOEN」（规则正则校验不允许带分支的重复组）。
const TAIL_CREDIT_REGEX_DEFAULT = SITE_PARAM_DEFAULT.tail_credit_regex;
const TRANSLATOR_CREDIT_RE = /^(?:翻译|编译)\s*[：:｜|丨]\s*\S/;

function appendCreditToAuthorLine(text, credit, behavior = {}) {
  const suffix = behaviorTemplate(behavior, 'author_line_repost_suffix', SITE_TEMPLATE_DEFAULT.author_line_repost_suffix);
  if (hasCredit(text, credit)) return text;
  if (text.endsWith(suffix)) return text.slice(0, -suffix.length) + '，' + credit + suffix;
  return text.replace(/[，,。\s]*$/, '') + '，' + credit + '。';
}

function absorbCreditLines(out, idx, behavior = {}, consumed = null) {
  let text = out[idx].text;
  let at = idx + 1;
  const skipped = out[at] && out[at].k === 'p' ? runsToText(out[at].runs).trim() : '';
  if (skipped && skipped.length <= 40 && HEAD_SOURCE_LINE_RE.test(skipped)) {
    if (consumed && !hasLinkRun(out[at].runs)) consumed.add(out[at]);
    at++;
  }
  for (let n = 0; n < 3; n++) {
    const next = out[at];
    if (!next || next.k !== 'p') break;
    const converted = barToColon(runsToText(next.runs).trim());
    if (!CREDIT_LINE_RE.test(converted) || editorDialogue(converted)) break;
    const credit = converted.replace(/[，,。.\s]*$/, '');
    text = appendCreditToAuthorLine(text, credit, behavior);
    out.splice(at, 1); // 移除被并入的段（out 是新数组，不改输入）
  }
  out[idx] = { k: 'author', text };
}

// 开头的来源出品行（「@零售商业财经 原创出品」）已写进「本文为X原创」，删掉免得重复。
// 只认紧挨署名前后几段、整行就是「@来源 原创/出品/首发」的。
function dropSourceCreditLine(out, authorIdx, source) {
  const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const lineRe = new RegExp(`^[@＠]?${escaped}(?:独家)?(?:原创)?(?:出品|首发|原创)$`);
  const from = Math.max(0, authorIdx - 3);
  const to = Math.min(out.length, authorIdx + 4);
  for (let i = from; i < to; i++) {
    if (i === authorIdx || !out[i] || out[i].k !== 'p') continue;
    if (!lineRe.test(runsToText(out[i].runs).replace(/\s+/g, ''))) continue;
    out.splice(i, 1);
    return;
  }
}

// 一行是不是裸署名（「来源：X」「编辑｜Y」「文｜Z」，规则 tail_credit_regex），60 字以内。
export function creditLineTester(behavior = {}) {
  const re = behaviorRegex(behavior, 'tail_credit_regex', TAIL_CREDIT_REGEX_DEFAULT);
  return e => {
    if (!e || e.k !== 'p' || e.tocEntry) return false;
    const text = runsToText(e.runs).trim();
    if (!text || text.length > 60) return false;
    re.lastIndex = 0;
    return re.test(text);
  };
}

// 去掉 runs 开头 n 个字（跨片段），其余片段原样保留（链接、加粗不丢）；去完没字的片段不留。
function dropLeadingChars(runs, n) {
  const out = [];
  let left = n;
  for (const r of runs || []) {
    const t = String((r && r.text) || '');
    if (left >= t.length && r && (r.type === 'txt' || r.type === 'link')) {
      left -= t.length;
      continue;
    }
    if (left > 0 && r && (r.type === 'txt' || r.type === 'link')) {
      out.push({ ...r, text: t.slice(left) });
      left = 0;
      continue;
    }
    out.push(r);
  }
  return out;
}

function isEmptyP(e) {
  if (!e || e.k !== 'p') return false;
  return runsToText(e.runs).trim() === '';
}

function firstNonEmptyPIndex(elems) {
  for (let i = 0; i < elems.length; i++) {
    if (elems[i].k === 'p' && !isEmptyP(elems[i])) return i;
  }
  return -1;
}

// 正文署名有时在封面图后，分隔符也可能是汉字“丨”。只处理署名区，保留编审等原职务。
function normalizeRepostCredits(out, source, rules) {
  let seen = 0;
  let seenBody = false;
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    if (!e || !['p', 'h'].includes(e.k) || e.tocEntry || isEmptyP(e)) continue;
    const head = ++seen <= HEAD_CREDIT_SCAN;
    if (!head && !isNearTail(out, i)) continue;
    const raw = elemText(e);
    const value = raw.replace(/[\u200b-\u200f\u2060\ufeff]/g, '').trim();
    // 只有同一来源、整行相同的声明才可由下方统一署名代替，带链接的原声明不能删。
    if (head && source && value.replace(/[。.]$/, '') === '本文为' + source + '原创' && !hasLinkRun(e.runs)) {
      out.splice(i--, 1);
      continue;
    }
    if (hasLinkRun(e.runs)) continue;
    let text;
    if (/^(作者|撰稿|撰文|文)\s*[：:｜|丨/／]/.test(value) && rules.credit(value)) {
      if (e.k === 'h' && seenBody && /^[^\s：:｜|丨/／]{1,6}\s*[/／]/.test(value)) continue;
      text = value.replace(/^(作者|撰稿|撰文|文)\s*[：:｜|丨/／]\s*/, (prefix, role) =>
        role === '作者' && /[：:]/.test(prefix) ? prefix : '作者｜');
      text = text.replace(/(?:\s+|[，,；;丨|｜]\s*)(编辑|编审|责编|主编|美编|翻译|编译|采访|统筹|审校)\s*([：:｜|丨/／])\s*/g,
        (_, role, mark) => '，' + role + (mark === ':' ? ':' : '：'));
    } else if (EDITOR_CREDIT_RE.test(value)) {
      if (e.k === 'h' && seenBody && /^编辑\s*[/／]/.test(value)) continue;
      text = value.replace(/^编辑\s*[：:｜|丨/／]\s*/, '编辑：');
    } else if (e.k === 'p' && !HEAD_SOURCE_LINE_RE.test(value)) {
      seenBody = true;
    }
    if (text && (text !== raw || e.k === 'h')) out[i] = { k: 'p', runs: [{ type: 'txt', text }] };
  }
}

// 网页与发布服务从同一条署名取人名。逗号也可分隔多位作者，到下一项职务或版权句才结束。
function originalRepostAuthor(head, behavior) {
  if (head?.k !== 'author') return '';
  const suffix = behaviorTemplate(behavior, 'author_line_repost_suffix', SITE_TEMPLATE_DEFAULT.author_line_repost_suffix);
  const line = suffix && head.text.endsWith(suffix) ? head.text.slice(0, -suffix.length) : head.text;
  const marker = /(?:^|[，,；;]\s*)作者\s*[：:]\s*/.exec(line);
  if (!marker) return '';
  const names = line.slice(marker.index + marker[0].length);
  return names.split(/[。\n]|[，,；;]\s*(?=[^\s，,。；;：:]{1,8}\s*[：:｜|丨/／])/, 1)[0].trim();
}

function tidyRepostTail(out, source, behavior, rules, consumed) {
  const last = out.at(-1);
  if (last && (last.k === 'p' || last.k === 'h') && !hasLinkRun(last.runs) &&
      rules.recommendation(elemText(last).trim())) {
    out.pop();
    const home = elemText(out.at(-1)).trim().match(/^(.+?)\s+https?:\/\/[\w.-]+\/?$/i);
    if (home && home[1] === source && rules.notice(elemText(out.at(-2)))) out.pop();
  }
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    if (consumed.has(e) || !['p', 'h'].includes(e.k)) continue;
    const text = cleanLineText(e);
    const name = rules.credit(text);
    if (rules.notice(text) || rules.source(text) || name || rules.decorations.has(text)) {
      e.k = 'p';
      e.skipHeadingPromote = true;
    }
    if (i > HEAD_CREDIT_SCAN && !isNearTail(out, i)) continue;
    const editor = e.k === 'h' && /^编辑\s*[/／]/.test(text) ? null : EDITOR_CREDIT_RE.exec(text);
    if (!name && !editor) continue;
    const head = out.find(item => item.k === 'author');
    if (editor && head && !hasLinkRun(e.runs)) {
      head.text = appendCreditToAuthorLine(head.text, '编辑：' + (editor[1] || editor[2] || '').trim(), behavior);
      out.splice(i--, 1);
      continue;
    }
    if (!name) continue;
    const credit = '作者：' + name;
    if (head && credit.split(/[，,]/).every(item => hasCredit(head.text, item))) {
      out.splice(i--, 1);
      continue;
    }
    if (head && /作者\s*[：:]/.test(head.text)) {
      if (hasLinkRun(e.runs)) continue;
      out[i] = { k: 'footer-note', lines: [credit] };
      continue;
    }
    out.splice(i--, 1);
    if (head) head.text = appendCreditToAuthorLine(head.text, credit, behavior);
    else out.unshift({ k: 'author', text: credit });
  }
}

// 署名归一后文字可能加了来源和后缀。按作者名精确边界对应回原署名里的链接，避免把同名来源或前两字同名作者误挂链接。
// 合行「来源丨X，作者：[林尚](链接)」仅处理已被文首署名选中的那一块，若仅作者带链接则迁入文首署名并移除该块。
function authorNameExactAt(headText, offset, name) {
  if (!name || !headText.startsWith(name, offset)) return false;
  const after = headText.slice(offset + name.length);
  return after === '' || /^[，,。；;\s]/.test(after);
}

function restoreAuthorLinks(out, original, rules, combinedElem = null) {
  const head = out.find(e => e.k === 'author');
  if (!head) return;
  const marker = head.text.match(/作者\s*[：:]\s*/);
  if (!marker) return;
  const offset = marker.index + marker[0].length;
  if (combinedElem && hasLinkRun(combinedElem.runs)) {
    const rawText = elemText(combinedElem).trim();
    const m = rawText.match(COMBINED_SOURCE_AUTHOR_RE);
    if (m && parseRepostSourceName(m[1])) {
      const name = normalizeCombinedAuthorSeg(m[2]).replace(/^作者[：:]\s*/, '').split(/[，,；;]/, 1)[0].trim();
      const fullText = runsToText(combinedElem.runs);
      const searchFrom = rawText.indexOf(m[2]);
      const namePos = fullText.indexOf(name, Math.max(0, searchFrom));
      if (namePos >= 0 && authorNameExactAt(head.text, offset, name)) {
        const authorRuns = sliceLeadingChars(dropLeadingChars(combinedElem.runs, namePos), name.length);
        if (runsToText(authorRuns) === name && hasLinkRun(authorRuns)) {
          head.runs = [
            { type: 'txt', text: head.text.slice(0, offset) },
            ...authorRuns,
            { type: 'txt', text: head.text.slice(offset + name.length) },
          ];
          // 仅当原行中作者名前后均无其他链接（如仅含句号或已并入的纯文字编辑后缀）时删除原块，防丢链。
          const prefixHasLink = hasLinkRun(sliceLeadingChars(combinedElem.runs, namePos));
          const suffixHasLink = hasLinkRun(dropLeadingChars(combinedElem.runs, namePos + name.length));
          if (!prefixHasLink && !suffixHasLink) {
            const idx = out.indexOf(combinedElem);
            if (idx >= 0) out.splice(idx, 1);
          }
          return;
        }
      }
    }
  }
  for (const e of original) {
    if (!hasLinkRun(e.runs)) continue;
    const name = rules.credit(elemText(e).trim());
    if (!authorNameExactAt(head.text, offset, name)) continue;
    const runs = dropLeadingChars(e.runs, runsToText(e.runs).indexOf(name));
    if (runsToText(runs).trim() !== name) continue;
    head.runs = [
      { type: 'txt', text: head.text.slice(0, offset) },
      ...runs,
      { type: 'txt', text: head.text.slice(offset + name.length) },
    ];
    break;
  }
}

function sliceLeadingChars(runs, count) {
  if (count <= 0) return [];
  const kept = [];
  let left = count;
  for (const r of runs || []) {
    if (left <= 0) break;
    const text = String(r?.text || '');
    if (text.length <= left) {
      kept.push(r);
      left -= text.length;
    } else {
      kept.push({ ...r, text: text.slice(0, left) });
      left = 0;
    }
  }
  return kept;
}

// 客户投稿资讯顶部署名行（2026-12-31 运营参考 news/63680）：
// 有来源写「本文为{来源}原创，[作者：{署名}，]转载请联系出处。」，复用网站转载署名模板；缺来源时只写署名。
function contribOpeningAuthorLine(source, author, behavior = {}) {
  const src = String(source || '').trim();
  const rawAuthor = String(author || '').trim()
    .replace(/^(?:作者|撰文|撰稿|文)\s*[：:｜|丨/／]\s*/, '')
    .replace(/[，,。.\s]*$/, '');
  const authorSeg = rawAuthor ? `作者：${rawAuthor}` : '';
  if (src) return repostAuthorLine(src, authorSeg, behavior);
  if (authorSeg) return authorSeg + '。';
  return '';
}

// 投稿作者把 FoodTalks 网站拖尾原样粘进正文末尾时不再叠第二份（2026-12-03 复刻 news/7398、7399）。
const FOODTALKS_TAIL_FOOTER_RE = /(?:FoodTalks商务合作方案|点击获取更多全球食品资讯|资讯投稿.*商务合作|扫码加线上助手入群|联系工作人员\s*Lemon|FBIF_Lemon)/i;

function hasFoodTalksTailFooter(elems) {
  if (!Array.isArray(elems) || !elems.length) return false;
  const from = Math.max(1, Math.min(Math.floor(elems.length * 0.65), elems.length - 8));
  let hasJoinGroup = false;
  let hasFollowAccount = false;
  for (let i = elems.length - 1; i >= from; i--) {
    const text = elemText(elems[i]).trim();
    if (!text) continue;
    if (FOODTALKS_TAIL_FOOTER_RE.test(text)) return true;
    if (/^加入微信群$/.test(text)) hasJoinGroup = true;
    if (/^关注公众号$/.test(text)) hasFollowAccount = true;
    if (hasJoinGroup && hasFollowAccount) return true;
  }
  return false;
}

// opts.asWritten：客户投稿照作者写的排（2026-12-03 用户：测试站复刻稿文末「本文为中国企业家杂志…原创」被改成
// FBIF 原创、链接丢了，后面的商务合作、加群、二维码全被切掉，「这些毛病全部都要改」）。只换样式，不动内容：
// 不切公众号导流尾、不并署名行、不删文末署名行（只套小字样式）、不补也不改写文末声明；有链接或加粗的开头署名行
// 照普通段落排，免得丢链接。
export function applyFoodTalksBehavior(elems, config = {}, opts = {}) {
  if (!Array.isArray(elems)) return elems;
  return applyFoodTalksBehaviorWithReview(elems, config, opts).elems;
}

export function applyFoodTalksBehaviorWithReview(elems, config, opts) {
  const asWritten = !!opts.asWritten;

  const behavior = (config && config.behavior) || {};
  const authorRe    = behaviorFieldRegex(behavior, 'author_regex', SITE_BEHAVIOR.author_regex);
  const tipRe       = behaviorFieldRegex(behavior, 'tip_regex', SITE_BEHAVIOR.tip_regex);
  const refHeaderRe = behaviorFieldRegex(behavior, 'ref_header_regex', SITE_BEHAVIOR.ref_header_regex);
  const refItemRe   = behaviorFieldRegex(behavior, 'ref_item_regex', SITE_BEHAVIOR.ref_item_regex);
  // 文末小字（14px 灰斜体）：图源/作者说明 + 正文「*注：…」补充注释（62303 实测同口径）。
  const footerNoteRe = behaviorRegex(behavior, 'footer_note_regex', SITE_PARAM_DEFAULT.footer_note_regex);
  // 商务合作导联行（62139/62303 实测：14px 斜体、文本 #7f7f7f、链接保留）。
  const coopLineRe = behaviorRegex(behavior, 'biz_coop_line_regex', SITE_PARAM_DEFAULT.biz_coop_line_regex);
  const isSeriesSite = isSeriesSiteConfig(config);
  const relatedReadingRe = isSeriesSite
    ? behaviorRegex(behavior, 'recommended_reading_regex', '^\\s*(?:相关阅读|推荐阅读)\\s*[：:]?\\s*$')
    : null;
  // 公众号导流尾段标记 / 提示页脚特征句（红线下放：behavior.lists，缺省降级 const）。
  const trailerMarkers = compileMarkerList(behavior, 'wechat_trailer_markers', WECHAT_TRAILER_MARKERS);
  const tipSignatures  = compileMarkerList(behavior, 'wechat_tip_signatures', WECHAT_TIP_SIGNATURES);
  const externalMarkers = compileMarkerList(behavior, 'external_media_trailer_markers', EXTERNAL_MEDIA_TRAILER_MARKERS);

  // 阶段 0：切掉公众号原文尾部导流段（更多文章 / 作者名片 / 案例库 / 加群 /
  // 公众号"提示："页脚 / 二维码）。进 FoodTalks 网站一律切除——原创/转载只决定
  // CMS 来源类型和提示文案，不决定是否切尾。DOCX 没有这些标记时切点找不到，原文不动。
  if (!asWritten) elems = elems.slice(0, projectFooterStart(elems));
  const provenance = siteProvenance(elems, opts, behavior);
  const footerCtx = siteFooterContext(config, { sourceName: opts.sourceName, isRepost: provenance.repost });
  const tidyRepost = !asWritten && !isSeriesSite && provenance.repost;
  const rules = tidyRepost ? repostRules(behavior) : null;
  const trimmed = asWritten
    ? { elems, cutWechatTip: false }
    : stripWechatTrailer(elems, trailerMarkers, tipSignatures, externalMarkers, refHeaderRe, rules);

  const isCreditLine = creditLineTester(behavior);
  // 浅拷贝每个元素（runs 数组本身也新建），保证不原地修改输入。
  // 只有正文开始前的头部署名标题（如「文｜Nicole」「出品｜零售氪星球」）和文末非斜线署名标题才降级为 p，
  // 防止正文中真实的斜线章节标题（如「出品/品控流程标准化」「编辑/审核流程优化」）被误降级或误删。
  let seenBodyBeforeHeading = false;
  const out = trimmed.elems.map((e, idx) => {
    const text = elemText(e).trim();
    const looksCredit = !!rules && (rules.credit(text) || isCreditLine({ k: 'p', runs: e.runs }));
    const slashLead = /^[^\s：:｜|丨/／]{1,6}\s*[/／]/.test(text);
    const downgradeHeading = e.k === 'h' && looksCredit &&
      (!seenBodyBeforeHeading || (!slashLead && isNearTail(trimmed.elems, idx)));
    if (e.k === 'p' && text && !looksCredit && !authorRe.test(text) && !HEAD_SOURCE_LINE_RE.test(text)) {
      seenBodyBeforeHeading = true;
    }
    return {
      ...e,
      ...(downgradeHeading ? { k: 'p' } : {}),
      runs: Array.isArray(e.runs) ? e.runs.slice() : e.runs,
    };
  });

  const headSource = openingDeclaresSource(out) ? '' : provenance.source;
  if (tidyRepost && opts.isRepost) normalizeRepostCredits(out, headSource, rules);

  // 阶段 1：作者识别（开头第一个非空 p）。两种格式：
  //   - 「作者：X」(FBIF 原创)；其后若紧跟「编辑/编审：Y」段则合并为一行（基石 62244
  //     抓取出来是「作者：Pride」「编辑：Bobo」两段，网站口径合并为「作者：Pride，编辑：Bobo。」）
  //   - 「本文为X原创…作者…转载请联系出处」转载整行（基石 62245/62246 网站口径首行）
  const consumed = new Set(); // 并进开头署名的那几行（headBarAuthor / 紧邻斜线来源 / 合行来源作者），阶段 4.5 删
  const combinedAuthorRef = { elem: null }; // 仅文首署名实际选中的合行块，供 restoreAuthorLinks 精准迁链与去重
  const firstIdx = firstNonEmptyPIndex(out);
  let headIsAuthorLine = false;
  if (firstIdx >= 0) {
    const text = runsToText(out[firstIdx].runs);
    const isAuthorLine = authorRe.test(text) ||
      /^\s*本文(系|为).{0,40}(原创|首发|授权)/.test(text);
    headIsAuthorLine = isAuthorLine;
    if (isAuthorLine && asWritten) {
      if (!(out[firstIdx].runs || []).some(r => r && (r.type === 'link' || r.bold || r.italic))) out[firstIdx] = { k: 'author', text };
    } else if (isAuthorLine) {
      out[firstIdx] = { k: 'author', text };
      absorbCreditLines(out, firstIdx, behavior, consumed);
    }
  }
  if (asWritten && opts.withFooter && !headIsAuthorLine && !openingDeclaresSource(out)) {
    const opening = contribOpeningAuthorLine(opts.provenance?.source, opts.author, behavior);
    if (opening) out.unshift({ k: 'author', text: opening });
  }

  // 阶段 1.5：转载稿开头署名带上来源（与文末声明同一个判定 siteProvenance，扫【原始 elems】，
  // 来源行常在被切的尾部）。自家稿没有外部来源，保持「作者：X」。
  //   - 开头只有「作者：Y」→「本文为X原创，作者：Y，转载请联系出处。」（近一月自动发布的
  //     转载稿 32 篇开头只有作者行，24 篇被编辑在 FoodTalks 后台手改成这样，2026-10-14 核对）
  //   - 开头没有作者行 → 用正文里的「来源：X」「作者：Y」合成
  //   - 开头已写「本文转载自X」之类 → 不补来源
  if (opts.isRepost) {
    const headIsAuthor = firstIdx >= 0 && out[firstIdx] && out[firstIdx].k === 'author';
    if (headIsAuthor) {
      const head = out[firstIdx].text;
      if (headSource && authorRe.test(head)) {
        out[firstIdx] = { k: 'author', text: repostAuthorLine(headSource, head, behavior) };
        dropSourceCreditLine(out, firstIdx, headSource);
      }
    } else {
      const bar = headBarAuthor(out, isCreditLine);
      const synthesized = openingAuthorLine(out, headSource, behavior, bar, consumed, combinedAuthorRef);
      if (synthesized) {
        if (bar) bar.used.forEach(e => consumed.add(e));
        out.unshift({ k: 'author', text: synthesized });
        absorbCreditLines(out, 0, behavior, consumed);
        if (headSource) dropSourceCreditLine(out, 0, headSource);
      }
    }
  }

  if (tidyRepost) {
    joinRepostLeadQuotes(out, rules);
    tidyRepostTail(out, provenance.source, behavior, rules, consumed);
  }

  // 普通「提示：」是正文。文末声明须同时有版权文案和位置证据，保留原文的链接与分段。
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    if (e.k !== 'p') continue;
    const m = runsToText(e.runs).match(tipRe);
    if (!m || m.index !== 0) continue;
    const rest = dropLeadingChars(e.runs, m[0].length);
    const separate = !runsToText(rest).trim();
    const next = out[i + 1];
    const body = separate && next?.k === 'p' ? next.runs : rest;
    if (!isCopyrightNotice(runsToText(body))) continue;
    const after = i + (separate ? 2 : 1);
    const footerFollows = /^(?:[*＊]?资讯投稿|加入微信群|关注公众号|点击获取更多全球食品资讯)/.test(elemText(out[after]).trim());
    if (after < out.length && !isNearTail(out, i) && !footerFollows) continue;
    // copyrightTip 的声明归规则后台的提示开关管（关了就不排）。投稿（asWritten）作者自己写的声明是正文，
    // 不标：后台把提示改成仅转载、不显示或关掉整段拖尾，这两行也照排，开关只管系统补的那行。
    out[i] = { k: 'tip', ...(asWritten ? {} : { copyrightTip: true }), rest_runs: body };
    if (separate) out.splice(i + 1, 1);
  }

  // 阶段 2.5：商务合作导联行（「商务合作对接请点击：…」/「如有合作意向，请移至…」）。
  // 62139/62303 成品口径：整行 14px 斜体，纯文本灰色，链接保留默认色。
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    if (e.k !== 'p' || e.tocEntry) continue;
    const text = runsToText(e.runs).trim();
    if (text && coopLineRe.test(text)) {
      out[i] = { k: 'coop-line', runs: e.runs };
    }
  }

  // 阶段 2.6：系列网站「相关阅读/推荐阅读」组。该组是关于区里的普通链接列表，
  // 不应被当作正文逐段拉开空行，也不应被通用标题启发式升级。
  if (relatedReadingRe) {
    let relatedMode = false;
    for (let i = 0; i < out.length; i++) {
      const e = out[i];
      if (!e || e.k !== 'p') {
        if (relatedMode && e && e.blankBefore) relatedMode = false;
        continue;
      }
      const text = runsToText(e.runs).trim();
      relatedReadingRe.lastIndex = 0;
      if (text && relatedReadingRe.test(text)) {
        out[i] = { ...e, relatedReading: true, skipHeadingPromote: true };
        relatedMode = true;
        continue;
      }
      if (!relatedMode) continue;
      if (e.blankBefore || !text || matchesRefHeader(text, refHeaderRe) || hasSectionPrefix(text)) {
        relatedMode = false;
        continue;
      }
      if (hasLinkRun(e.runs) || !/[。.]$/.test(text)) {
        out[i] = { ...e, relatedReading: true, skipHeadingPromote: true };
      } else {
        relatedMode = false;
      }
    }
  }

  // 阶段 3：参考来源段头 + 后续 ref-item（遇非 [n] 开头段即中断）。
  // 网站「什么是系列」URL 源稿的参考标题常是 h2「七、参考来源」，标题本身应保留，
  // 但其后的 [n] 条目仍要进入 ref-item 分支，才能连续无空行并套灰色。
  let refMode = false;
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    if (e.k === 'h') {
      const text = runsToText(e.runs).trim();
      refMode = matchesRefHeader(text, refHeaderRe);
      continue;
    }
    if (e.k !== 'p') {
      // 任何不是 p 的元素（包括前面阶段提升出来的 author/tip，以及 h/img）
      // 都中断 refMode —— 否则参考段中间夹一个提示行会让其后的 [n] 仍然被
      // 误识别为 ref-item。
      if (refMode) refMode = false;
      continue;
    }
    // 目录条目（如「六、参考来源」）是导航文本，不是参考来源段头——
    // matchesRefHeader 会剥掉「六、」前缀导致误命中，这里显式跳过（飞书反馈问题十/十六）。
    if (e.tocEntry) continue;
    const text = runsToText(e.runs).trim();
    if (!refMode) {
      if (matchesRefHeader(text, refHeaderRe)) {
        out[i] = isSeriesSite && hasSectionPrefix(text)
          ? { k: 'h', level: 2, runs: e.runs }
          : { k: 'ref-header' };
        refMode = true;
      }
      continue;
    }
    // refMode 已开启：[n] 开头是新条目；破折号/连字符开头（— – ─ -）是上一条的
    // 说明延续行（基石 news/62285 参考来源里每条 [n] 下紧跟一行「—说明」，整块连续
    // 无空行）。两者都归 ref-item，避免说明行 fallback 成正文段而被插入空行。
    if (refItemRe.test(text) || /^[—–─-]/.test(text)) {
      out[i] = { k: 'ref-item', runs: e.runs };
    } else {
      refMode = false;  // 遇到既非 [n] 也非说明行的段，停止识别
    }
  }

  // 阶段 4：文末图源/作者小字。真实网站口径是 14px #7f7f7f 斜体，且可能被抓成一段。
  for (let i = 0; i < out.length; i++) {
    const e = out[i];
    if (!e || e.k !== 'p') continue;
    const text = runsToText(e.runs).trim();
    if (!text || !footerNoteRe.test(text) || (rules && hasLinkRun(e.runs))) continue;
    const lines = splitFooterNoteLines(text);
    if (lines.length) out[i] = { k: 'footer-note', lines };
  }

  // 阶段 4.5：头尾裸署名行（「来源：xxx」「作者：xxx，编辑：yyy」「文｜范婷婷」）。
  // 公众号惯例放文末；FoodTalks 网站已经在开头合成「本文为X原创，作者：Y」。
  // 开头已有署名 → 文末这两行删掉，避免和开头重复（2026-08-18 数英稿）。
  // 开头没有署名 → 仍降级 14px 灰斜体，避免掉进正文变黑粗。
  // 只动头部前几个元素与尾部区域，正文中段「来源：某数据库」不动。
  // 文末「翻译/编译：X」并进开头署名，其余人员行（新媒体编辑、视觉、总编辑、审核、采访…）
  // 删掉——2026-10-15 对照编辑手改：#126/#127 把译者挪进开头，#97/#99/#139/#142/#143 直接删。
  const tailCreditRe = behaviorRegex(behavior, 'tail_credit_regex', TAIL_CREDIT_REGEX_DEFAULT);
  const authorIdx = out.findIndex(e => e && e.k === 'author');
  // 头部：前 5 个元素里的署名行、并进开头署名的那几行（consumed），各连同它们所在的那一串连着的署名行
  // （#418/#427 题图来源挪到头图下面后，出品、作者、编辑挤到第 6 个以后）。
  // 图和图注后面单独一行的「来源：某报告」是数据出处，不在这样的串里，不删。
  const headCredit = new Set();
  for (let i = 0, run = [], head = false; i <= out.length; i++) {
    if (i < out.length && isEmptyP(out[i])) continue;
    if (i < out.length && (isCreditLine(out[i]) || consumed.has(out[i]))) {
      run.push(i);
      head = head || i <= 4 || consumed.has(out[i]);
      continue;
    }
    if (head) run.forEach(j => headCredit.add(j));
    run = [];
    head = false;
  }
  for (let i = out.length - 1; i >= 0; i--) {
    const e = out[i];
    if (consumed.has(e)) {
      out.splice(i, 1);
      continue;
    }
    if (!e || e.k !== 'p' || e.tocEntry) continue;
    if (i > 4 && !headCredit.has(i) && !isNearTail(out, i)) continue;
    const text = runsToText(e.runs).trim();
    if (!text || text.length > 60) continue;
    tailCreditRe.lastIndex = 0;
    if (!tailCreditRe.test(text) || editorDialogue(text)) continue;
    if (rules && (rules.source(text) || rules.notice(text) || hasLinkRun(e.runs))) continue;
    if (authorIdx < 0 || asWritten) {
      out[i] = { k: 'footer-note', lines: [text] };
      continue;
    }
    if (i > authorIdx && TRANSLATOR_CREDIT_RE.test(text)) {
      const credit = barToColon(text).replace(/[，,。.\s]*$/, '');
      out[authorIdx] = { ...out[authorIdx], text: appendCreditToAuthorLine(out[authorIdx].text, credit, behavior) };
    }
    out.splice(i, 1);
  }
  if (rules) restoreAuthorLinks(out, trimmed.elems, rules, combinedAuthorRef.elem);
  const hasOpeningAuthor = authorIdx >= 0;
  if (hasOpeningAuthor) {
    if (tidyRepost && authorIdx > 0) out.unshift(...out.splice(authorIdx, 1));
    while (out.length && isEmptyP(out[out.length - 1])) out.pop();
  }

  // 阶段 5：补网站口径提示页脚。
  // 公众号转载文切掉原提示页脚时需要补；当前拖尾方案开启「提示声明」时也生成；显式关闭提示声明或关闭整段拖尾时不生成。
  // 客户投稿资讯（asWritten && opts.withFooter，2026-12-31 参考 news/63680）：仅在末尾无 FoodTalks 拖尾且无「提示：」时补蓝色「提示：」标题行（不加免责声明句），紧接网站常规拖尾。
  const { tipState } = footerCtx;
  const suppressTip = tipState.configured && !tipState.enabled;
  const skipBottomBlocks = asWritten && hasFoodTalksTailFooter(out);
  if (asWritten) {
    if (opts.withFooter && !skipBottomBlocks && !suppressTip && tipState.configured && tipState.enabled && !out.some(e => e && e.k === 'tip')) {
      out.push({ k: 'tip', synthetic: true, rest_runs: [] });
    }
  } else if (!suppressTip && (trimmed.cutWechatTip || (tipState.configured && tipState.enabled)) && !out.some(e => e && e.k === 'tip')) {
    // 来源从【原始 elems】提取（切尾前），因为「来源：XX」行常紧邻被切的导流段。
    out.push(buildSiteFooterTipElem(opts.tipTitle || opts.title, {
      ...provenance,
      sourceUrl: typeof opts.resolveTipSourceUrl === 'function'
        ? opts.resolveTipSourceUrl(provenance.repost)
        : opts.sourceUrl || '',
      behavior,
    }));
  }

  return {
    elems: out,
    footerCtx: skipBottomBlocks ? { ...footerCtx, skipBottomBlocks: true } : footerCtx,
    ...(tidyRepost ? { articleMeta: { author: originalRepostAuthor(out[0], behavior) } } : {}),
    review: rules ? (result, lines) => reviewRepost(elems, result, lines, rules) : null,
  };
}

// 后台词表试排只在浏览器中处理纯文字。未经过服务端校验的正则不能在输入时执行。
export function previewRepostWords(text, behavior) {
  const lists = Object.fromEntries(Object.entries(behavior.lists).filter(([key]) => key.startsWith('repost_')));
  const paragraphs = text.split('\n').map(line => ({ k: 'p', runs: [{ type: 'txt', text: line }] }));
  const result = applyFoodTalksBehavior(paragraphs, { behavior: { lists } }, {
    isRepost: true, provenance: { original: false, source: '示例媒体' },
  });
  return result.filter(e => e.k !== 'tip').map(e => e.lines?.join('') || elemText(e)).filter(Boolean);
}
