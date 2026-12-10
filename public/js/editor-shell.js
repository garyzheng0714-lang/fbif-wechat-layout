// editor-shell.js — shared shell helpers for channel editor pages.
// Keeps page scripts focused on channel-specific wiring while common URL import,
// rule-pack path resolution, and copy feedback live behind one interface.
import { fetchWithTimeout } from './fetch-timeout.js';
import { isBoldHeading } from './heading-detect.js';
import { extractClipboardLinks, extractClipboardListItems, readImportLinks, withListMarkers, writeImportLinks } from './clipboard-links.js';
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

export function bindRailDivider({
  documentRef = globalThis.document,
  windowRef = globalThis.window,
  layoutSelector = '.app-layout',
  railID = 'rail',
  dividerID = 'railDivider',
  buttonID = 'railToggleBtn',
  minWidth = 220,
  maxWidth = 420,
  collapseThreshold = 180,
} = {}) {
  const layout = documentRef.querySelector(layoutSelector);
  const rail = documentRef.getElementById(railID);
  const divider = documentRef.getElementById(dividerID);
  const button = documentRef.getElementById(buttonID);
  if (!layout || !rail || !divider || !button || !windowRef) return;

  let railWidth = rail.getBoundingClientRect().width || 300;
  let suppressClick = false;

  function clampWidth(width) {
    return Math.max(minWidth, Math.min(maxWidth, width));
  }

  function setCollapsed(collapsed) {
    layout.classList.toggle('rail-collapsed', collapsed);
    button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    button.setAttribute('aria-label', collapsed ? '展开左栏' : '收起左栏');
    button.title = collapsed ? '展开左栏' : '收起左栏';
  }

  function setRailWidth(width) {
    railWidth = clampWidth(width);
    layout.style.setProperty('--rail-current-w', railWidth + 'px');
    setCollapsed(false);
  }

  button.addEventListener('click', () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    setCollapsed(!layout.classList.contains('rail-collapsed'));
  });

  divider.addEventListener('pointerdown', event => {
    if (windowRef.matchMedia('(max-width: 820px)').matches) return;
    event.preventDefault();
    const startedOnButton = button.contains(event.target);
    const pointerID = event.pointerId;
    const startX = event.clientX;
    const startWidth = layout.classList.contains('rail-collapsed')
      ? 0
      : rail.getBoundingClientRect().width;
    let moved = false;

    divider.setPointerCapture(pointerID);
    documentRef.body.classList.add('is-resizing-rail');

    function moveRail(moveEvent) {
      const delta = moveEvent.clientX - startX;
      const nextWidth = startWidth + delta;
      if (Math.abs(delta) > 3) moved = true;
      if (nextWidth < collapseThreshold) {
        setCollapsed(true);
      } else {
        setRailWidth(nextWidth);
      }
    }

    function stopDrag() {
      divider.releasePointerCapture(pointerID);
      documentRef.body.classList.remove('is-resizing-rail');
      divider.removeEventListener('pointermove', moveRail);
      divider.removeEventListener('pointerup', stopDrag);
      divider.removeEventListener('pointercancel', stopDrag);
      if (!moved && startedOnButton) {
        setCollapsed(!layout.classList.contains('rail-collapsed'));
        suppressClick = true;
        windowRef.setTimeout(() => { suppressClick = false; }, 120);
        return;
      }
      if (moved) {
        suppressClick = true;
        windowRef.setTimeout(() => { suppressClick = false; }, 120);
      }
    }

    divider.addEventListener('pointermove', moveRail);
    divider.addEventListener('pointerup', stopDrag);
    divider.addEventListener('pointercancel', stopDrag);
  });
}

export function createUrlImportHandler({
  documentRef = globalThis.document,
  fetchImpl = globalThis.fetch,
  FileCtor = globalThis.File,
  DataTransferCtor = globalThis.DataTransfer,
  getHandleBlocks = () => globalThis.window && globalThis.window._handleBlocks,
  getHandleFile = () => globalThis.window && globalThis.window._handleFile,
  getAccountID = () => '',
  onArticleIntent = () => {},
  onArticleUrl = () => {},
  onBlocks = () => {},
  resolveIsRepost = () => true,
  importText = null,
  errorMessage = defaultFetchErrorMessage,
} = {}) {
  let requestGeneration = 0;
  let idleButtonLabel = '';

  function invalidate() {
    requestGeneration++;
    const btn = documentRef.getElementById('urlFetchBtn');
    const progress = documentRef.getElementById('progress');
    const progressFill = documentRef.getElementById('progressFill');
    if (btn) {
      btn.disabled = false;
      btn.textContent = idleButtonLabel || '导入';
    }
    if (progress) progress.style.display = 'none';
    if (progressFill) progressFill.style.width = '0%';
  }

  async function fetchArticleFromUrl() {
    const generation = ++requestGeneration;
    const accountID = String(getAccountID() || '');
    const stale = () => generation !== requestGeneration || String(getAccountID() || '') !== accountID;
    const urlInput = documentRef.getElementById('urlInput');
    const btn = documentRef.getElementById('urlFetchBtn');
    const errorEl = documentRef.getElementById('error');
    const importZone = documentRef.getElementById('importZone');
    const docZone = documentRef.getElementById('docZone');
    const progress = documentRef.getElementById('progress');
    const progressFill = documentRef.getElementById('progressFill');
    const progressText = documentRef.getElementById('progressText');
    const rawValue = (urlInput && urlInput.value || '').trim();
    if (!rawValue) return;
    if (!isSingleHttpUrl(rawValue)) {
      if (typeof importText === 'function') {
        importText(rawValue);
      }
      return;
    }
    const url = rawValue;
    let handedOffToRenderer = false;
    const btnLabel = btn ? (idleButtonLabel || btn.textContent || '导入') : '';
    if (!idleButtonLabel) idleButtonLabel = btnLabel || '导入';
    function showFetchProgress() {
      if (importZone) importZone.hidden = false;
      if (docZone) docZone.hidden = true;
      if (progress) progress.style.display = 'block';
      if (progressFill) progressFill.style.width = '30%';
      if (progressText) progressText.textContent = '正在提取...';
    }
    function hideFetchProgress() {
      if (progress) progress.style.display = 'none';
      if (progressFill) progressFill.style.width = '0%';
    }
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.style.display = 'none';
    }
    showFetchProgress();
    if (btn) {
      btn.disabled = true;
      btn.textContent = '排版中...';
    }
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
        const handleBlocks = getHandleBlocks();
        if (!handleBlocks) throw new Error('blocks 路径未就绪');
        try { onBlocks(blocks, { title, url }); } catch { /* 摘要等附加填充失败不阻断导入 */ }
        if (stale()) return false;
        const articlePayload = { title, blocks, source: url };
        // 保留 /api/fetch-article 的字段契约。渲染模板直接消费
        // source_name 作为“正文无显式来源”时的公众号名称兜底。
        if (sourceName) articlePayload.source_name = sourceName;
        if (byline) articlePayload.byline = byline;
        // 后台的原创/转载判定（和发布流程同一个函数），网站开头署名和文末声明照它写。
        if (payload.provenance && typeof payload.provenance === 'object') articlePayload.provenance = payload.provenance;
        handleBlocks(articlePayload, { isRepost, source: 'url-import' });
        if (stale()) return false;
        handedOffToRenderer = true;
        onArticleUrl(url, { isRepost, sourceName, byline });
      } else if (content) {
        const file = new FileCtor([content], (title || 'article') + '.md', { type: 'text/markdown' });
        const handleFile = getHandleFile();
        if (handleFile) {
          if (stale()) return false;
          handleFile(file, { isRepost, source: 'url-import' });
          if (stale()) return false;
          handedOffToRenderer = true;
          onArticleUrl(url, { isRepost, sourceName, byline });
        } else {
          const fi = documentRef.getElementById('fileInput');
          const dt = new DataTransferCtor();
          dt.items.add(file);
          fi.files = dt.files;
          if (stale()) return false;
          fi.dispatchEvent(new Event('change'));
          if (stale()) return false;
          handedOffToRenderer = true;
          onArticleUrl(url);
        }
      } else {
        throw new Error('文章内容为空');
      }
      return true;
    } catch (err) {
      if (stale()) return false;
      if (errorEl) {
        errorEl.textContent = errorMessage(err);
        errorEl.style.display = 'block';
      }
      hideFetchProgress();
      return false;
    } finally {
      if (stale()) return;
      if (btn) {
        btn.disabled = false;
        btn.textContent = btnLabel || '导入';
      }
      if (!handedOffToRenderer) hideFetchProgress();
    }
  }

  fetchArticleFromUrl.invalidate = invalidate;
  return fetchArticleFromUrl;
}

export function bindUrlImportShortcuts({
  documentRef = globalThis.document,
  fetchArticle,
  importText = null,
  ignoreClassNames = [],
  focusTargetSelector = '',
  onInputCleared = null,
  shouldSubmitValue = () => true,
  tryImportValue = null,
} = {}) {
  const urlInput = documentRef.getElementById('urlInput');
  let pasteFallbackTimer = null;

  function clipboardLinks(clipboardData) {
    if (!clipboardData || typeof clipboardData.getData !== 'function') return [];
    const html = clipboardData.getData('text/html');
    return /<a\b/i.test(html || '') ? extractClipboardLinks(html) : [];
  }

  // 纯文字里补回列表的圆点、序号（浏览器只把它们留在 text/html 的 <li> 里）。
  function clipboardText(clipboardData) {
    const text = clipboardData.getData('text');
    const html = clipboardData.getData('text/html');
    return text && /<li\b/i.test(html || '') ? withListMarkers(text, extractClipboardListItems(html)) : text;
  }

  function submitImportValue(value) {
    const text = String(value || '').trim();
    if (!text) return false;
    if (!shouldSubmitValue(text)) return false;
    if (urlInput) urlInput.value = text;
    if (typeof tryImportValue === 'function' && tryImportValue(text)) return true;
    if (isSingleHttpUrl(text)) {
      fetchArticle();
      return true;
    }
    if (typeof importText === 'function') {
      importText(text, { links: readImportLinks(urlInput) });
      return true;
    }
    return false;
  }

  // 粘贴即排版（2026-08-06 用户裁定）：链接和正文一视同仁，粘完直接出结果，
  // 没有「导入排版」按钮这一步。追加粘贴按框里的最终全文重排；`@` 开头交给
  // 飞书文档搜索（由 shouldSubmitValue 挡下）。手打输入仍可用 Cmd/Ctrl+Enter 提交。
  function autoSubmitFromInput() {
    if (!urlInput) return;
    submitImportValue(urlInput.value);
  }

  // paste 事件触发时，textarea.value 仍是粘贴前的旧值。不能只等 setTimeout(0)，
  // 有的浏览器会把插入放到更后面，提交就会空跑：框里有字、右侧还是空的。
  function valueAfterPaste(input, pastedText) {
    const current = String(input && input.value || '');
    const pasted = String(pastedText || '');
    if (!input) return pasted;
    const startRaw = input.selectionStart;
    const endRaw = input.selectionEnd;
    if (!Number.isInteger(startRaw) || !Number.isInteger(endRaw)) {
      return current + pasted;
    }
    const start = Math.max(0, Math.min(startRaw, current.length));
    const end = Math.max(start, Math.min(endRaw, current.length));
    return current.slice(0, start) + pasted + current.slice(end);
  }

  if (focusTargetSelector && urlInput && typeof documentRef.querySelectorAll === 'function') {
    documentRef.querySelectorAll(focusTargetSelector).forEach(target => {
      target.addEventListener('click', event => {
        if (event.target === urlInput) return;
        urlInput.focus();
        if (urlInput.value && typeof urlInput.select === 'function') urlInput.select();
      });
    });
  }

  documentRef.addEventListener('keydown', event => {
    const preview = documentRef.getElementById('previewContent');
    const hasPreview = preview && preview.style.display !== 'none';
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && hasPreview) {
      event.preventDefault();
      if (globalThis.window && globalThis.window.copyContent) globalThis.window.copyContent();
    }
  });
  documentRef.addEventListener('paste', event => {
    if (!urlInput) return;
    const ae = documentRef.activeElement;
    if (ae === urlInput) return;
    if (ae && ae.classList && ignoreClassNames.some(name => ae.classList.contains(name))) return;
    const tag = ae && ae.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const clipboardData = event.clipboardData || globalThis.window.clipboardData;
    const text = clipboardText(clipboardData).trim();
    if (!text || !shouldSubmitValue(text)) return;
    event.preventDefault();
    writeImportLinks(urlInput, clipboardLinks(clipboardData));
    urlInput.value = text;
    urlInput.focus();
    submitImportValue(text);
  });
  const api = {
    // submit 和在框里粘贴一样提交（智能体交接用）：框里换成这段字、不带粘贴时记下的链接。
    submit(value) {
      if (!urlInput) return false;
      writeImportLinks(urlInput, []);
      return submitImportValue(value);
    },
  };
  if (!urlInput) return api;
  urlInput.addEventListener('input', event => {
    if (!(urlInput.value || '').trim()) {
      writeImportLinks(urlInput, []);
      if (typeof onInputCleared === 'function') onInputCleared();
    }
    if (event && event.inputType === 'insertFromPaste') {
      clearTimeout(pasteFallbackTimer);
      pasteFallbackTimer = null;
      autoSubmitFromInput();
    }
  });
  urlInput.addEventListener('paste', event => {
    const clipboardData = event && (event.clipboardData || globalThis.window?.clipboardData);
    const pasted = clipboardData ? clipboardText(clipboardData) : '';
    if (pasted) {
      const next = valueAfterPaste(urlInput, pasted);
      // 框里的链接：整框换掉就重记，追加粘贴接在后面。
      const links = clipboardLinks(clipboardData);
      writeImportLinks(urlInput, next.trim() === pasted.trim() ? links : readImportLinks(urlInput).concat(links));
      event?.preventDefault?.();
      submitImportValue(next);
      return;
    }
    clearTimeout(pasteFallbackTimer);
    pasteFallbackTimer = setTimeout(() => {
      pasteFallbackTimer = null;
      autoSubmitFromInput();
    }, 0);
  });
  urlInput.addEventListener('keydown', event => {
    const isMultiline = urlInput.tagName === 'TEXTAREA';
    if (event.key === 'Enter' && (!isMultiline || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submitImportValue(urlInput.value);
    }
  });
  return api;
}

// 复制后的「去后台粘贴」引导（概念 A：复制键就地变身 + 旁边内联出现后台入口）。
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

export function wrapCopyFeedback({
  windowRef = globalThis.window,
  documentRef = globalThis.document,
  buttonID = 'copyBtn',
  successID = 'copySuccess',
  resetText = '复制全文',
  hintID = 'copyPasteHint',
  pasteTargets = [],
  timeoutMs = 10000,
} = {}) {
  if (!windowRef || !windowRef.copyContent) return;

  function setButtonLabel(btn, text) {
    if (!btn) return;
    const label = typeof btn.querySelector === 'function' ? btn.querySelector('[data-copy-label]') : null;
    if (label) label.textContent = text;
    else btn.textContent = text;
  }

  // 复位：按钮回「复制全文」、收起后台入口、隐藏底部 pill。挂到 window 上，供新文章
  // 渲染(showPreview)与返回(goBack)调用——实现「状态保持到下一次动作才复位」。
  function resetCopyFeedback() {
    const btn = documentRef.getElementById(buttonID);
    if (btn) {
      setButtonLabel(btn, resetText);
      btn.classList.remove('copied');
      btn.classList.remove('is-warning');
      const group = typeof btn.closest === 'function' ? btn.closest('.copy-split') : null;
      if (group) {
        group.classList.remove('is-copied');
        group.classList.remove('is-warning');
      }
    }
    const hint = documentRef.getElementById(hintID);
    if (hint) hint.style.display = 'none';
    const success = documentRef.getElementById(successID);
    if (success) success.style.display = 'none';
  }
  windowRef._resetCopyFeedback = resetCopyFeedback;

  // 在复制键右侧内联渲染后台入口：主目标「去X后台 ↗」+ 次目标轻文字链。
  // 仅 target=_blank 的 <a>，只有用户手动点击才打开外部后台（守红线 #8）。
  function showPasteHint(btn) {
    if (!btn || !pasteTargets.length) return;
    let hint = documentRef.getElementById(hintID);
    if (!hint) {
      hint = documentRef.createElement('span');
      hint.id = hintID;
      hint.className = 'copy-paste-hint';
      const anchor = typeof btn.closest === 'function' ? (btn.closest('.copy-split') || btn) : btn;
      anchor.insertAdjacentElement('afterend', hint);
    }
    hint.title = '已复制，可在编辑器中粘贴 ⌘/Ctrl + V'; // 粘贴说明走最轻的 hover 提示
    hint.innerHTML = pasteTargets.map((t, i) =>
      `<a class="copy-paste-link${i === 0 ? ' is-primary' : ''}" href="${t.url}"`
      + ` target="_blank" rel="noopener">${i === 0 ? '去' + t.label + ' ↗' : t.label}</a>`
    ).join('<span class="copy-paste-sep">·</span>');
    hint.style.display = 'inline-flex';
  }

  const originalCopy = windowRef.copyContent;
  windowRef.copyContent = async function copyWithFeedback() {
    const btn = documentRef.getElementById(buttonID);
    const ok = await originalCopy();
    if (ok === false) return false;
    // 底部 pill 维持原有 10s 自动消失；按钮变身 + 后台入口则保持到下次动作。
    const success = documentRef.getElementById(successID);
    if (success) {
      // 只有最终剪贴板仍含不安全图片引用时才警告；后台 OSS 失败不等于粘贴缺图。
      const warnCount = windowRef._copyImageWarning || 0;
      if (!success.dataset.okText) success.dataset.okText = success.textContent || '已复制到剪贴板';
      success.textContent = warnCount
        ? `已复制，但 ${warnCount} 张图仍未准备好，粘贴后可能缺失，请点「重试上传」`
        : success.dataset.okText;
      success.classList.toggle('copy-success--warn', !!warnCount);
      success.style.display = 'block';
      setTimeout(() => { if (success) success.style.display = 'none'; }, timeoutMs);
    }
    showPasteHint(btn);
    return ok;
  };
}

export function wrapBackFeedback({
  windowRef = globalThis.window,
  documentRef = globalThis.document,
  successID = 'copySuccess',
} = {}) {
  if (!windowRef || !windowRef.goBack) return;
  const originalGoBack = windowRef.goBack;
  windowRef.goBack = function goBackWithFeedbackReset() {
    originalGoBack();
    if (typeof windowRef._resetCopyFeedback === 'function') {
      windowRef._resetCopyFeedback();
      return;
    }
    const success = documentRef.getElementById(successID);
    if (success) success.style.display = 'none';
  };
}
