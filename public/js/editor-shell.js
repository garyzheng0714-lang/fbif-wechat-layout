// editor-shell.js — 编辑器的导入，不碰界面：链接抓取、提交导入框（网址、飞书文档、正文怎么分）、
// 网站摘要与转载声明判定（排版接口 render-service/layout.mjs 也用）。
import { fetchWithTimeout } from './fetch-timeout.js';
const assetQuery = new URL(import.meta.url).search;
const { isBoldHeading } = await import('./heading-detect.js' + assetQuery);
const { BASE } = await import('./site-base.js' + assetQuery);

function defaultFetchErrorMessage(err) {
  return '提取失败: ' + ((err && err.message) || '抓取失败');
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
// /api/fetch-article 回的块和块外字段 → 交给 handleBlocks 的载荷；排版接口（render-service/layout.mjs）用同一个。
// source_name 保留接口的字段名：渲染模板拿它当正文没写来源时的公众号名兜底；provenance 是后台的原创/转载判定
// （和发布流程同一个函数），网站开头署名和文末声明照它写。
export function fetchedArticlePayload({ title, blocks, source, source_name: sourceName, original_source_url: originalSourceUrl, byline, provenance, cover_url: coverUrl, digest }) {
  const payload = { title, blocks };
  if (typeof source === 'string' && source.trim() !== '') payload.source = source;
  if (typeof originalSourceUrl === 'string' && originalSourceUrl.trim()) payload.original_source_url = originalSourceUrl.trim();
  const name = String(sourceName || '').trim();
  if (name) payload.source_name = name;
  const by = String(byline || '').trim();
  if (by) payload.byline = by;
  if (provenance && typeof provenance === 'object') payload.provenance = provenance;
  const cover = String(coverUrl || '').trim();
  if (cover) payload.cover_url = cover;
  const dig = String(digest || '').trim();
  if (dig) payload.digest = dig;
  return payload;
}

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
      // 链接导入一律按转载排；原创与否由 provenance 交给模板写署名和声明。
      const isRepost = true;
      if (Array.isArray(blocks) && blocks.length > 0) {
        try { onBlocks(blocks, { title, url }); } catch { /* 摘要等附加填充失败不阻断导入 */ }
        if (stale()) return false;
        onBusy(false);
        const article = fetchedArticlePayload({ ...payload, source: url });
        // 其他入口也会用 source 传已解析的原文，单独标明此处提交的地址。
        if (article.source_name) article.submitted_source_url = url;
        handleBlocks(article, { isRepost, source: 'url-import' });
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
