// editor-shell.js — 两个编辑器共用的导入与账号逻辑，不碰界面：链接抓取、粘贴算全文、提交导入框、
// 账号从地址和本机记录里取、网站摘要与转载声明判定、复制后去哪个后台粘贴。
import { fetchWithTimeout } from './fetch-timeout.js';
import { isBoldHeading } from './heading-detect.js';
import { extractClipboardLinks, extractClipboardListItems, withListMarkers } from './clipboard-links.js';
import { BASE } from './site-base.js';

export const DEFAULT_ACCOUNT_STORAGE_KEY = 'active_rule_pack';

export function readStoredRulePackID(storage, key = DEFAULT_ACCOUNT_STORAGE_KEY) {
  try {
    return (storage && storage.getItem(key)) || '';
  } catch {
    return '';
  }
}

export function resolveInitialRulePackID({
  locationLike,
  storage,
  storageKey = DEFAULT_ACCOUNT_STORAGE_KEY,
  rulePackModule,
  rulePackUrlModule,
  useChannelDefaultPath = false,
}) {
  const loc = locationLike || globalThis.location || { pathname: '', search: '' };
  const parsed = rulePackUrlModule.parsePath(loc.pathname || '');
  if (parsed && parsed.packId) {
    return useChannelDefaultPath
      ? rulePackModule.getRulePackByPath(loc.pathname || '').id
      : parsed.packId;
  }
  if (parsed && parsed.channel && useChannelDefaultPath) {
    return rulePackModule.getRulePackByPath(loc.pathname || '').id;
  }
  const storedID = readStoredRulePackID(storage, storageKey);
  return rulePackModule.getRulePackIDFromLocation({
    search: loc.search || (storedID ? '?account=' + storedID : ''),
  });
}

// 账号不属于本页渠道时（如 /mp/ft-default）返回它自己的编辑器地址：公众号页挂网站
// 账号没有网站样式、顶部信息和提示声明，看起来就是网站排版失效。
export function foreignChannelEditorPath(pack, pageChannel, rulePackUrlModule) {
  if (pack.channel === pageChannel) return '';
  return rulePackUrlModule.buildPath(pack.channel, pack.id);
}

function defaultFetchErrorMessage(err) {
  return '提取失败: ' + ((err && err.message) || '抓取失败');
}

export function foodTalksFetchErrorMessage(err) {
  const raw = String((err && err.message) || '');
  return /失败|重试|为空|限流/.test(raw) && !/HTTP|exec|PATH|undefined|\$/.test(raw)
    ? raw
    : '文章抓取失败，请稍后重试';
}

function isSingleHttpUrl(text) {
  return /^https?:\/\/\S+$/i.test(String(text || '').trim());
}

// 从 /api/fetch-article 的 blocks 提取网站【摘要】候选（飞书反馈问题七，2026-06-11）。
// 成品规律（news/62139 实测）：FoodTalks 摘要 = 原文开头的短导语段（橙宝文首段
// 「1500多家星级酒店的选择…」原文即摘要，且摘要句不在正文重复出现）。规则：跳过
// 头图/图注，取第一个非空文本段；短（≤ maxLen 字）才用作摘要，长段（如上海艾录文
// 90 字导语，62303 摘要为编辑手写）返回空串 → 摘要框保持占位由编辑自填。
// opts.consume=true 时命中段从 blocks 原地移除（对齐 62139：摘要句不进正文流）。
// 开头是网站会升成小标题的整行加粗短句（#146「项目背景」）时，同开头直接是标题，不填摘要。
export function extractSiteSummary(blocks, opts = {}) {
  const maxLen = Number(opts.maxLen) > 0 ? Number(opts.maxLen) : 50;
  const metadataLineRe = /^(?:作者|编辑|编审|责编|主编|美编|撰文|撰稿|文|来源|出处|出品|Author)\s*[：:｜|/／]|^本文(?:系|为).{0,60}(?:原创|首发|授权)/i;
  for (let i = 0; i < (blocks || []).length; i++) {
    const b = blocks[i];
    if (!b || !b.k) continue;
    if (b.k === 'img' || b.k === 'cap' || b.k === 'video') continue;
    if (b.k === 'h') return ''; // 已进入正文章节仍无导语 → 不自动填
    if (b.k !== 'txt') continue;
    const text = (Array.isArray(b.runs)
      ? b.runs.filter(r => r && (r.type === 'txt' || r.type === 'link')).map(r => r.text || '').join('')
      : (b.text || '')).trim();
    if (!text) continue;
    // 作者/编辑/来源一旦出现在正文开头，说明这篇文章没有可安全自动消费的摘要。
    // 不能继续向后猜首段，更不能把署名当摘要从 blocks 原地删除。
    if (metadataLineRe.test(text)) return '';
    if (Array.isArray(b.runs) && isBoldHeading(b.runs, { arabicAsSubheading: true })) return '';
    if (text.length > maxLen) return '';
    if (opts.consume) blocks.splice(i, 1);
    return text;
  }
  return '';
}

function importBlockText(block) {
  if (!block || typeof block !== 'object') return '';
  if (Array.isArray(block.runs)) {
    return block.runs
      .filter(run => run && run.type !== 'img' && run.type !== 'br')
      .map(run => run.text || '')
      .join('');
  }
  return block.text || '';
}

export function hasExplicitRepostDisclosure(blocks) {
  return (blocks || []).some(block => {
    const text = importBlockText(block)
      .replace(/^[\s*＊]+|[\s*＊]+$/g, '')
      .replace(/\s+/g, '');
    return /^本文为转载文章(?:[，,：:].*)?[。.!！]?$/.test(text);
  });
}

// 链接导入（红线 32/33）：框里是单个网址时抓原文，否则当正文排。只管请求和交接，界面状态经回调交给编辑器：
//   onBusy(true|false)  正在抓（顶栏进度条、导入框暂停）；交给引擎后由引擎自己报进度
//   onError(text)       抓不到，写在导入卡的错误条
// 每次调用取新版本门，账号变了或又来一次就不提交旧结果（红线 25）。
export function createUrlImportHandler({
  fetchImpl = globalThis.fetch,
  FileCtor = globalThis.File,
  handleBlocks,
  handleFile,
  getAccountID = () => '',
  onArticleIntent = () => {},
  onArticleUrl = () => {},
  onBlocks = () => {},
  onBusy = () => {},
  onError = () => {},
  resolveIsRepost = () => true,
  importText = null,
  errorMessage = defaultFetchErrorMessage,
} = {}) {
  let requestGeneration = 0;

  function invalidate() {
    requestGeneration++;
    onBusy(false);
  }

  async function fetchArticleFromUrl(value) {
    const generation = ++requestGeneration;
    const accountID = String(getAccountID() || '');
    const stale = () => generation !== requestGeneration || String(getAccountID() || '') !== accountID;
    const rawValue = String(value || '').trim();
    if (!rawValue) return false;
    if (!isSingleHttpUrl(rawValue)) {
      if (typeof importText === 'function') importText(rawValue);
      return false;
    }
    const url = rawValue;
    onError('');
    onBusy(true);
    try {
      onArticleIntent(url);
      const resp = await fetchWithTimeout(BASE + 'api/fetch-article', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, account: accountID || undefined }),
      }, { fetchImpl, timeoutMs: 30000, timeoutMessage: '抓取超时，请检查网络后重试' });
      if (stale()) return false;
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: 'HTTP ' + resp.status }));
        if (stale()) return false;
        throw new Error(err.error || '抓取失败');
      }
      const payload = await resp.json();
      if (stale()) return false;
      const { title, blocks, content } = payload;
      const sourceName = String(payload.source_name || '').trim();
      const byline = String(payload.byline || '').trim();
      let isRepost = true;
      try {
        isRepost = resolveIsRepost(payload) !== false;
      } catch {
        // 来源识别异常时保持 fail-closed：未知来源按转载处理。
        isRepost = true;
      }
      if (Array.isArray(blocks) && blocks.length > 0) {
        try { onBlocks(blocks, { title, url }); } catch { /* 摘要等附加填充失败不阻断导入 */ }
        if (stale()) return false;
        const articlePayload = { title, blocks, source: url };
        // 保留 /api/fetch-article 的字段契约。渲染模板直接消费
        // source_name 作为“正文无显式来源”时的公众号名称兜底。
        if (sourceName) articlePayload.source_name = sourceName;
        if (byline) articlePayload.byline = byline;
        // 后台的原创/转载判定（和发布流程同一个函数），网站开头署名和文末声明照它写。
        if (payload.provenance && typeof payload.provenance === 'object') articlePayload.provenance = payload.provenance;
        onBusy(false);
        handleBlocks(articlePayload, { isRepost, source: 'url-import' });
      } else if (content) {
        const file = new FileCtor([content], (title || 'article') + '.md', { type: 'text/markdown' });
        if (stale()) return false;
        onBusy(false);
        handleFile(file, { isRepost, source: 'url-import' });
      } else {
        throw new Error('文章内容为空');
      }
      if (stale()) return false;
      onArticleUrl(url, { isRepost, sourceName, byline });
      return true;
    } catch (err) {
      if (stale()) return false;
      onBusy(false);
      onError(errorMessage(err));
      return false;
    }
  }

  fetchArticleFromUrl.invalidate = invalidate;
  return fetchArticleFromUrl;
}

// 粘贴即排版（红线 32）：剪贴板里的字和链接。纯文字里补回列表的圆点、序号（浏览器只把它们留在 text/html 的 <li> 里）；
// 链接只从 text/html 的 <a> 取。
export function clipboardImport(clipboardData) {
  if (!clipboardData || typeof clipboardData.getData !== 'function') return { text: '', links: [] };
  const text = clipboardData.getData('text') || clipboardData.getData('text/plain') || '';
  const html = clipboardData.getData('text/html') || '';
  return {
    text: text && /<li\b/i.test(html) ? withListMarkers(text, extractClipboardListItems(html)) : text,
    links: /<a\b/i.test(html) ? extractClipboardLinks(html) : [],
  };
}

// paste 事件触发时框里还是粘贴前的字：按光标选区算出粘完的全文，按它提交，不等浏览器插完。
export function valueAfterPaste(current, selectionStart, selectionEnd, pasted) {
  const text = String(current || '');
  const insert = String(pasted || '');
  if (!Number.isInteger(selectionStart) || !Number.isInteger(selectionEnd)) return text + insert;
  const start = Math.max(0, Math.min(selectionStart, text.length));
  const end = Math.max(start, Math.min(selectionEnd, text.length));
  return text.slice(0, start) + insert + text.slice(end);
}

// 框里的链接：整框换掉就重记，追加粘贴接在后面。
export function linksAfterPaste(next, pasted, previousLinks, pastedLinks) {
  return String(next || '').trim() === String(pasted || '').trim()
    ? pastedLinks.slice()
    : (previousLinks || []).concat(pastedLinks);
}

// 提交导入框里的字：`@` 开头交给飞书文档搜索、不提交；飞书文档链接走飞书导入；单个网址抓原文；别的当正文排。
export function submitImportValue(value, { tryImportValue, fetchArticle, importText, links = [] }) {
  const text = String(value || '').trim();
  if (!text || text.startsWith('@')) return false;
  if (typeof tryImportValue === 'function' && tryImportValue(text)) return true;
  if (isSingleHttpUrl(text)) {
    fetchArticle(text);
    return true;
  }
  importText(text, { links });
  return true;
}

// 复制后的「去后台粘贴」入口：复制成功后顶栏复制键旁出现。
// 两个后台是「粘贴目标入口」——应用基础设施地址、几乎不变，按用户 2026-06-02 裁定写死，
// 不进规则后台（区别于页脚/正则/颜色等排版规则数据）。
const PASTE_BACKENDS = {
  weixin: { label: '公众号后台', url: 'https://mp.weixin.qq.com/' },
  foodtalks: { label: '管理后台', url: 'https://admin-we.foodtalks.cn/#/wel/index' },
};

// 渠道 → [主目标, 次目标]。主目标 = 该渠道文章应粘贴去的后台（公众号渠道→公众号后台，
// 网站渠道→管理后台）；次目标作一条轻文字链一并给出，满足「两个地址都给到」。
export function pasteTargetsForChannel(channel) {
  return channel === 'ft'
    ? [PASTE_BACKENDS.foodtalks, PASTE_BACKENDS.weixin]
    : [PASTE_BACKENDS.weixin, PASTE_BACKENDS.foodtalks];
}
