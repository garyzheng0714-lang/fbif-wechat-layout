// editor-session.js — 网页编辑器里的一篇稿：导入、预览、图片准备与上传、复制按钮、草稿快照。
// 排版本身（模板排正文、拼底部、复制层内联）都调内核 engine.js；这里只管界面和这一篇的状态。
// 模块按 engine.js 同一个规矩带版本号取。
const assetQuery = new URL(import.meta.url).search;

const kernel = await import('./engine.js' + assetQuery);
const {
  normalizeCopyHtml,
  footerForCards,
  mergeMoreArticleCards,
  normalizeFooterVisibilityOverride,
  normalizeArticleArtifactOverride,
  ruleConfigWithModules,
  autofillAuthorCardOverride,
  applyRepostTransform,
  footerEnabledFor,
  renderArticleInputWith,
  copyBodyHasMeaningfulContent,
} = kernel;
const { createRenderContext } = await import('./render-context.js' + assetQuery);
const { blockOverrideKey } = await import('./blocks/footer-panel.js' + assetQuery);
const { stripReadonlyOverride } = await import('./blocks/block-merge.js' + assetQuery);
const {
  parseDocx, normalizeClipboardTextForMarkdown, hasImageLikeLink, buildClipboardArticleBlocks,
} = await import('./parser.js' + assetQuery);
const { copyByClipboardApi, copyByClipboardEvent, copyText } = await import('./clipboard.js' + assetQuery);
const { EDITOR_EVENTS } = await import('./events.js' + assetQuery);
const { createCopySession } = await import('./copy-session.js' + assetQuery);
const { loadThemeCSS, applyThemeVars } = await import('./css-inline.js' + assetQuery);
const { normalizeWechatRichHtml } = await import('./wechat-normalize.js' + assetQuery);
const { articleText, fixHtmlLines, fixPlainText, locate: locateTextFix, sameFix, sourceFixRanges } = await import('./text-fixes.js' + assetQuery);
export { fixHtmlLines, locateTextFix };
const {
  loadCards: loadMoreArticlesCards,
  saveCards: saveMoreArticlesCards,
  compositePreviewDataUrl,
  ensureCompositeReady,
  ensureCopyCompositeDataUrl,
  makeFreshUploadCards,
  copySafeMoreArticleCard,
} = await import('./more-articles.js' + assetQuery);
const { mergeIntoFooter: mergeMoreArticlesIntoFooter } = await import('./more-articles-footer.js' + assetQuery);
const { BASE, sitePath } = await import('./site-base.js' + assetQuery);
const { materializeLazyImages, isMmbizUrl } = await import('./copy-images.js' + assetQuery);
const { uploadNonCdnImages, retryFailedImages } = await import('./uploader.js' + assetQuery);
const { normalizeArticleFooterProfileOverride, frontendEditableBlockIDs } = await import('./article-footer-defaults.js' + assetQuery);
const previewDomModule = await import('./preview-dom.js' + assetQuery);
const {
  commitPreparedPreviewContent,
  discardPreparedPreviewContent,
  renderPreviewContent,
  prepareConnectedPreviewContent,
  preparePreviewContent,
  validatePreparedPreview,
  updatePreviewFooter,
  adoptPreviewContent,
  collectReusableArticleImages,
  indexPreparedPreviewImages,
} = previewDomModule;
const previewImageLoaderModule = await import('./preview-image-loader.js' + assetQuery);
const {
  preloadLocalPreviewImages,
  refreshLocalPreviewImages,
} = previewImageLoaderModule;
const feishuDocReadyModule = await import('./feishu-doc-ready.js' + assetQuery);
const {
  finalizeFeishuArticlePreview,
  prepareFeishuArticlePreview,
} = feishuDocReadyModule;


// 把疑似内部技术细节的错误消息兜底成中文白话（守「绝不向用户暴露内部错误」契约）。
// 后端 doc-to-docx 等已尽量中文化，此处是最后一道防线：兜住后端漏网、解析器抛出的
// zip/Go/栈技术串。命中技术特征 → 通用中文兜底；否则原样透传。
const INTERNAL_ERR_RE = /LIBREOFFICE|CLOUDCONVERT|converter|multipart|EOF|zip keys|document\.xml|\bexec\b|\bPATH\b|undefined|\.go:|panic|\bnull\b|\bstack\b|\$\{|0x[0-9a-f]{2,}/i;
function sanitizeErrMsg(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return '处理失败，请重试';
  return INTERNAL_ERR_RE.test(s) ? '处理失败，请重试或更换文件' : s;
}

// ---- Legacy .doc (OLE2) → .docx bridge ----
// Sniff first 8 bytes for the OLE2 Compound Document magic. Detect by bytes,
// not filename: some files have `.doc` extension, others ship legacy binary
// content inside a `.docx`-named wrapper.
async function sniffIsOle2(file) {
  try {
    const buf = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    return buf.length >= 8 &&
      buf[0] === 0xD0 && buf[1] === 0xCF && buf[2] === 0x11 && buf[3] === 0xE0 &&
      buf[4] === 0xA1 && buf[5] === 0xB1 && buf[6] === 0x1A && buf[7] === 0xE1;
  } catch {
    return false;
  }
}

// Use XHR (not fetch) so we get upload+download byte-level progress events.
// Budget: 0-45% upload, 45-50% server processing, 50-95% download.
function convertDocToDocxFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.responseType = 'blob';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        const pct = Math.round((e.loaded / e.total) * 45);
        onProgress(pct, `上传中 ${pct}%`);
      }
    };
    xhr.upload.onload = () => { if (onProgress) onProgress(47, '服务器转换中...'); };
    xhr.onprogress = (e) => {
      if (e.lengthComputable && onProgress) {
        const pct = 50 + Math.round((e.loaded / e.total) * 45);
        onProgress(pct, `下载中 ${pct}%`);
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const newName = file.name.replace(/\.docx?$/i, '') + '.docx';
        resolve(new File([xhr.response], newName, {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        }));
      } else {
        let msg = '';
        try { msg = JSON.parse(xhr.responseText || '').error || ''; } catch {}
        reject(new Error('DOC 转换失败: ' + (msg ? sanitizeErrMsg(msg) : ('错误码 ' + xhr.status))));
      }
    };
    xhr.onerror = () => reject(new Error('DOC 转换失败: 网络错误'));
    xhr.open('POST', BASE + 'api/doc-to-docx');
    // 转换要登录：同源请求自动带上登录 cookie。
    const fd = new FormData();
    fd.append('file', file);
    xhr.send(fd);
  });
}

async function normalizeToDocx(file, onProgress) {
  if (await sniffIsOle2(file)) {
    if (onProgress) onProgress(0, '正在转换 DOC → DOCX...');
    return await convertDocToDocxFile(file, onProgress);
  }
  // A `.doc`-named file that isn't OLE2 is an unsupported legacy variant
  // (RTF / HTML / WordPerfect saved with the .doc extension). Reject it
  // here rather than letting it fall through to processMd, which would
  // feed binary bytes to the Markdown parser and produce garbage output.
  if (/\.doc$/i.test(file.name)) {
    throw new Error('不支持的 .doc 格式（非 Word OLE2 容器）。请在 Word 里"另存为 .docx"后重试。');
  }
  return file;
}

// Remote/server-cached images can paint top-down while bytes arrive, so keep
// their atomic fade. Local DOCX blob images are pre-decoded and moved into the
// preview as ready nodes; never hide those behind the remote loading class.
function hookPreviewImages(container) {
  if (!container) return;
  const imgs = typeof container.querySelectorAll === 'function'
    ? container.querySelectorAll('img')
    : container;
  for (const img of imgs) {
    const src = img.getAttribute('src') || '';
    if (src.startsWith('blob:')) continue;
    if (img.complete && img.naturalWidth > 0) continue;
    img.classList.add('wx-img-loading');
    const clear = () => {
      img.classList.remove('wx-img-loading');
      // 原图没有 class 就不留空属性，校对会拿预览和排版稿逐项比，多一个空属性也算手改过。
      if (!img.getAttribute('class')) img.removeAttribute('class');
    };
    img.addEventListener('load', clear, { once: true });
    img.addEventListener('error', clear, { once: true });
  }
}

// 校对里点了「改正」的几处（input.textFixes）套到排好的结果上：正文各行、标题（正文里没找到的才看标题）、
// 模板自己给的剪贴板内容（贴图）。sourceLines、sourceTitle 留着没改的原样，校对按它认是不是同一篇；
// appliedTextFixes 是真改上了的那几处。只在网页上走，接口排版（layoutArticleForCopy）没有这一步。
function withTextFixes(result, input) {
  const fixes = input && input.textFixes;
  if (!Array.isArray(fixes) || !fixes.length) return result;
  const sourceTitle = result.title || input.title || '';
  const body = fixHtmlLines(result.lines, fixes);
  const rest = fixes.filter((_, i) => !body.applied[i]);
  const title = fixPlainText(sourceTitle, rest);
  return {
    ...result,
    lines: body.lines,
    title: title.text,
    clipboard: result.clipboard && {
      ...result.clipboard,
      html: fixHtmlLines([result.clipboard.html], fixes).lines[0],
      text: fixPlainText(result.clipboard.text, fixes).text,
    },
    sourceLines: result.lines,
    sourceTitle,
    appliedTextFixes: fixes.filter((fix, i) => body.applied[i] || title.applied[rest.indexOf(fix)]),
  };
}

function moreArticleCardNeedsCopyComposite(card) {
  return !!(card && ((card.title && String(card.title).trim()) || card.cover_data_url));
}

async function copySafeMoreArticleCardForFooter(card) {
  if (moreArticleCardNeedsCopyComposite(card)) await ensureCopyCompositeDataUrl(card);
  return copySafeMoreArticleCard(card);
}

// Build a footer HTML that has the "更多文章" section replaced with the user's
// current card config. Preview can use OSS/proxy URLs; the WeChat copy layer
// must carry a local bitmap composite so title overlays survive T0 draft save.
async function buildFooterWithMoreArticles(ctx, baseFooterHtml, opts = {}) {
  if (!String(baseFooterHtml || '').trim()) return '';
  const transformed = footerForCards(ctx, baseFooterHtml, opts);
  const cards = loadMoreArticlesCards();
  const cardsForFooter = opts.copySafe
    ? await Promise.all(cards.map(copySafeMoreArticleCardForFooter))
    : await Promise.all(cards.map(async c => ({ ...c, final_url: await compositePreviewDataUrl(c) })));
  if (opts.copySafe && (!opts.canCommitCards || opts.canCommitCards())) saveMoreArticlesCards(cards);
  return mergeMoreArticleCards(transformed, cardsForFooter);
}

// 编辑器页面把界面交给 host：引擎只改 host 的界面状态（host.set），预览正文仍写进 host.contentArea，
// 界面怎么画由页面决定。返回编辑器要用的全部操作（导入、重排、复制、清空、存取草稿）。
//   host.contentArea   预览正文容器（引擎写 innerHTML，页面不渲染它里面）
//   host.previewScroll 预览滚动容器
//   host.get() / host.set(patch)  界面状态，字段见 initialChromeState()
export function initialChromeState() {
  return {
    view: 'empty',          // empty | article
    bodyOnly: false,        // 只排正文（粘贴纯文字、贴图）：不出页脚
    title: '',
    date: '',
    status: '',             // 图片准备、上传进度和失败数
    layoutNotice: '',       // 与上传状态独立，切稿时跟着正文一起换
    error: '',
    processing: false,
    progress: { visible: false, percent: 0, text: '正在排版...', complete: false },
    file: null,             // { name, size, ext }
    retry: { visible: false, busy: false },
    copy: { tone: 'idle', label: '复制全文', missing: 0, at: 0 },
    copying: false,
    input: { text: '', links: [] },
    footerEnabled: true,
    formats: [],
    templateId: '',
  };
}

export function initApp(initialTemplate, host) {
  let template = initialTemplate;
  // 这篇是不是转载：每个导入入口按文章设，重排、恢复草稿沿用，不跨文章漏。
  let _isRepost = false;
  // 复制渠道、底部都看当前模板（switchTemplate 会换）。
  function copiesToFoodTalksCms() { return kernel.copiesToFoodTalksCms(template); }
  function normalizeRich(html) { return normalizeCopyHtml(template, html); }
  // 这一次排版用的账号与规则（render-context.js）：从编辑器控制层写的页面全局和 host.engineConfig() 取，
  // 每次排版、拼底部当场取一份。overrides 里没写的作者方案用当前页面上的手选。
  function renderContext(overrides = {}) {
    return createRenderContext({
      pack: window._activeRulePack || null,
      rawRule: window._activeConfig || null,
      engineConfig: typeof host.engineConfig === 'function' ? host.engineConfig() : {},
      overrides: { articleFooterProfile: window._articleFooterProfileOverride || undefined, ...overrides },
    });
  }
  function loadBaseFooterHtml(ctx, opts) { return kernel.loadBaseFooterHtml(template, ctx, opts); }
  // 本篇底部区块覆盖按账号存在本机（底部区域面板同一个键）。读时剥掉规则里没标 frontend_editable 的块，剥过就写回。
  function hasBottomBlocksOverride(override) {
    return !!(override && typeof override === 'object' && !Array.isArray(override) && Object.keys(override).length);
  }
  function storeBottomBlocksOverride(accountId, override) {
    try {
      if (hasBottomBlocksOverride(override)) localStorage.setItem(blockOverrideKey(accountId), JSON.stringify(override));
      else localStorage.removeItem(blockOverrideKey(accountId));
    } catch {}
  }
  function readStoredBottomBlocksOverride(accountId) {
    let raw = {};
    try { raw = JSON.parse(localStorage.getItem(blockOverrideKey(accountId)) || 'null') || {}; } catch { raw = {}; }
    const cfg = ruleConfigWithModules(renderContext());
    const module = cfg && cfg.modules && cfg.modules.bottom_blocks;
    if (!module || typeof module !== 'object') return raw;
    const next = stripReadonlyOverride(raw, frontendEditableBlockIDs(module));
    if (JSON.stringify(next) !== JSON.stringify(raw)) storeBottomBlocksOverride(accountId, next);
    return next;
  }
  function writeBottomBlocksOverride(accountId, override) {
    const next = hasBottomBlocksOverride(override) ? override : {};
    storeBottomBlocksOverride(accountId, next);
  }
  // 这篇排版时的底部区块覆盖：本机存的那份，autofill 时再按作者补好系列作者名片。
  function articleBottomBlocksState(result, autofill) {
    const accountId = window._activeRulePack && window._activeRulePack.id;
    if (!accountId) return { accountId: '', override: undefined };
    const override = readStoredBottomBlocksOverride(accountId);
    if (!autofill) return { accountId, override };
    return autofillAuthorCardOverride(renderContext({ bottomBlocks: override }), result);
  }
  function inlineCopyHtml(sourceArtifact, themeCSS, config) { return kernel.inlineCopyHtml(template, sourceArtifact, themeCSS, config); }
  function withPasteTail(html) { return kernel.withPasteTail(template, html); }
  const contentArea = host.contentArea;
  const setChrome = patch => host.set(patch);
  const chrome = () => host.get();
  // 三个入口随当前预览切换，没有文章时是空操作。
  let updateFooter, getArticleImageSrcs, updateMoreArticles;
  bindPreviewActions({ visible: false });
  function applyTemplateShell(nextTemplate) {
    setChrome({ formats: nextTemplate.formats.slice(), templateId: nextTemplate.id });
    // 预览外观按模板挂在预览容器上（#contentArea[data-template=…]）；复制只取排版产物，不带这个属性。
    if (contentArea && contentArea.dataset) contentArea.dataset.template = nextTemplate.id;
  }
  applyTemplateShell(template);

  function setProgress(patch) {
    setChrome({ progress: { ...chrome().progress, ...patch } });
  }
  function setShellProgress(percent) {
    const value = Math.max(0, Math.min(100, Number(percent) || 0));
    setProgress({ percent: Math.round(value), complete: false });
  }
  function showError(msg) { setChrome({ error: String(msg || '') }); }
  function clearError() { setChrome({ error: '' }); }

  function displayFileExt(file) {
    const ext = String((file && file.name || '').split('.').pop() || '').toUpperCase();
    if (ext === 'DOCX') return 'DOC';
    if (ext === 'MARKDOWN') return 'MD';
    if (ext === 'TXT') return 'T';
    return ext ? ext.slice(0, 3) : 'T';
  }

  function clearUploadVisual() {
    setChrome({ file: null });
  }

  function showUploadFile(file) {
    if (!file) return;
    setChrome({ file: { name: file.name || '未命名文件', size: Number(file.size) || 0, ext: displayFileExt(file) } });
  }

  function resetImportEntry() {
    clearUploadVisual();
    setChrome({ processing: false, progress: { visible: false, percent: 0, text: '正在排版...', complete: false } });
  }

  // 左栏只报图片准备、上传的进度和失败数；「段落 N | 图片 N」这类统计不显示。
  function settledSidebarStatus(stats) {
    const text = String(stats || '').trim();
    return /^段落\s*(?:[:：]|\d)/.test(text) ? '' : text;
  }

  function showImportSummary(options = {}) {
    setChrome({ processing: false });
    if (!options.keepProgressVisible) setProgress({ visible: false });
  }

  function clonePlain(value) {
    if (value == null) return value;
    try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
  }

  function dispatchArticleEvent(name, detail = {}) {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }

  function isValidFile(f) {
    return template.formats.some(fmt => f.name.toLowerCase().endsWith(fmt));
  }

  function footerCheckboxChecked() {
    return !!chrome().footerEnabled;
  }

  function isFooterEnabledForCurrentArticle() {
    if (_articleBodyOnly) return false;
    return footerEnabledFor(
      renderContext(),
      _articleSession && Object.prototype.hasOwnProperty.call(_articleSession, 'footerVisibilityOverride')
        ? _articleSession.footerVisibilityOverride
        : window._footerVisibilityOverride,
      footerCheckboxChecked(),
    );
  }

  function isFooterEnabledForSession(session) {
    if (!session || session.bodyOnly) return false;
    return footerEnabledFor(renderContext(), session.footerVisibilityOverride, footerCheckboxChecked());
  }

  function renderPreviewFooter(contentArea, footerHtml) {
    const result = updatePreviewFooter(contentArea, footerHtml);
    const images = result.preservedArticle
      ? result.images
      : renderPreviewContent(contentArea, _articleHtml, footerHtml);
    hookPreviewImages(images);
    return result.preservedArticle;
  }

  function refreshFooterPreviewFromVisibility() {
    if (typeof updateFooter === 'function') {
      updateFooter('');
      return true;
    }
    if (!contentArea || !_articleHtml) return false;
    const enabled = isFooterEnabledForCurrentArticle();
    renderPreviewFooter(contentArea, enabled ? _footerHtml : '');
    markFailedImages(_failedSrcs);
    return true;
  }

  // Cache the latest parsed inputs so rerender() can re-run template.process*
  // with the new config without re-parsing the source file.
  // shape: { kind: 'docx'|'md'|'blocks', payload: <data>, isRepost, title?, articleId }
  let _lastRenderInput = null;
  // shape: { articleId, input, title, articleHtml, footerHtml, stats, articleMeta, articleFooterProfile, bottomBlocksOverride, bottomBlocksAccountId, sourceIsDocx, bodyOnly }
  let _articleSession = null;
  // 每次新导入/草稿恢复递增的稳定本篇编号：重排/改标题/校对修正沿用同一编号，不误判成换稿。
  let _articleSeq = 0;

  async function parseFileToArticleInput(file, isRepost, opts = {}) {
    const sourceIsDocx = file.name.toLowerCase().endsWith('.docx');
    const fallbackTitle = Object.prototype.hasOwnProperty.call(opts, 'title')
      ? String(opts.title || '')
      : file.name.replace(/\.\w+$/i, '');
    const displayName = opts.displayName ? String(opts.displayName) : '';
    const articleArtifactOverride = normalizeArticleArtifactOverride(opts.articleArtifactOverride);
    const articleId = ++_articleSeq;
    if (sourceIsDocx) {
      const importProgress = opts && opts.importProgress;
      const docxData = await parseDocx(file, {
        onProgress(done, total, status) {
          importProgress?.updatePhase('parse', done, total, {
            status: status || '正在解析 Word 正文…',
          });
        },
      });
      return { kind: 'docx', payload: docxData, isRepost, title: fallbackTitle, displayName, sourceIsDocx, articleArtifactOverride, articleId };
    }
    if (typeof template.processMd === 'function') {
      const text = await file.text();
      return { kind: 'md', payload: text, isRepost, title: fallbackTitle, displayName, sourceIsDocx: false, articleArtifactOverride, articleId };
    }
    throw new Error('此模板不支持该文件格式');
  }

  // 手改正文里已含校对。只在同篇校对底稿上计算两次选择的差异，
  // 只更新当前对应行中仍能确认的文字，不能去另一段重找已消失的错词。
  function applyManualFixChanges(lines, before, after, lost, order, changes) {
    if (order) {
      // 先在完整底稿上确定变动位置。原段已删时不能退到另一处同文。
      if (before.some((line, i) => line !== after[i] && !order.includes(i))) return null;
      before = order.map(i => before[i]);
      after = order.map(i => after[i]);
    }
    const text = html => {
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      return tpl.content.textContent;
    };
    const out = lines.slice();
    for (let i = 0; i < before.length; i++) {
      if (before[i] === after[i]) continue;
      if (lines.length !== before.length) return null;
      if (lost?.has(i)) {
        const line = patchProofParts(lost, i, before[i], after[i], lines[i], changes);
        if (!line) return null;
        out[i] = line;
        continue;
      }
      const wrong = text(before[i]), correct = text(after[i]);
      const live = text(lines[i]);
      const at = live.indexOf(wrong);
      if (!wrong || at === -1) return null;
      if (live !== wrong) {
        // 按整行检查跨标签的数字边界，并排除空格、引号或全半角不同的同文。
        const range = { start: at, end: at + wrong.length };
        const row = { text: live, ranges: [range] };
        if (!matchesProof({ row, range, old: wrong, start: at })) return null;
        const first = locateTextFix(live, wrong);
        if (!first || locateTextFix(live.slice(first.start + 1), wrong)) return null;
      }
      const change = fixHtmlLines([lines[i]], [{ wrong, correct }]);
      const expected = live.slice(0, at) + correct + live.slice(at + wrong.length);
      if (!change.applied[0] || text(change.lines[0]) !== expected) return null;
      out[i] = change.lines[0];
    }
    return out;
  }

  // 编辑中跟随实际段落。整页撤销会重建节点，只按那一步的顺序重新绑定。
  function bindProofRows(saved = [], lost = new Set(), order) {
    return new Map(Array.from(contentArea.children, (row, i) => [row, saved[i] ?? {
      sourceIndex: order ? order[i] : i, ...(lost.has(i) ? { lost: true } : { text: row.textContent }),
    }]));
  }

  // 每步保留各段在校对底稿中的行号，删段后的普通编辑也沿用这份对应关系。
  function proofOrder(rows, lines) {
    if (!rows || !lines) return null;
    const order = Array.from(rows.values(), row => row.sourceIndex);
    return order.length === lines.length && order.every((index, i) => index === i) ? null : order;
  }

  function proofRow(node) {
    while (node && node.parentNode !== contentArea) node = node.parentNode;
    return node;
  }

  // 换版后以新节点为底稿。只放行整笔数值和每个数字的原端点都还对应的金额。
  function editedProofAmounts(anchor, node, old, start) {
    if (!node || node.data === old) return [];
    // 纯尾部续写由 lostProofAmounts 检查。原节点段首插字后，仍要核对每个数字的端点。
    // proofNode 识别出的无编辑痕迹的整段写回可保留导语，不能覆盖先前的手填标记。
    const written = node !== anchor.node && !anchor.lost.length;
    if ((start === 0 || (start > 0 && written)) &&
        !/[0-9０-９]/.test(node.data.slice(0, start) + node.data.slice(start + old.length))) return [];
    const amounts = new Map(proofAmounts(node.data).map(n => [n.index, n[0]]));
    if (amounts.size && node === anchor.node) {
      const { span, digits, lost } = anchor;
      const offsets = new Map();
      if (span.startContainer === node) offsets.set(0, span.startOffset - 1);
      if (span.endContainer === node) offsets.set(old.length - 1, span.endOffset - 1);
      for (const { offset, range } of digits) {
        if (range.startContainer === node) offsets.set(offset - 1, range.startOffset - 1);
      }
      for (const n of proofAmounts(old)) {
        const at = offsets.get(n.index);
        if (lost.includes(n.index) || amounts.get(at) !== n[0]) continue;
        if (Array.from(n[0].matchAll(/[0-9０-９]/g)).every(d => offsets.get(n.index + d.index) === at + d.index)) {
          amounts.delete(at);
        }
      }
    }
    return [...amounts.keys()];
  }

  function manualProofRows(proof, previous = proof.rows) {
    const seen = new Set();
    const valid = new Set();
    const amounts = new Map();
    const rows = new Map(Array.from(contentArea.children, row =>
      [row, previous.get(row) ?? { text: row.textContent }]));
    proof.anchors.forEach((anchor, j) => {
      if (!anchor) return;
      const node = proofNode(anchor);
      if (node) seen.add(node);
      const old = proof.text[j];
      const start = node ? proofTextStart(anchor, node, old) : -1;
      // 首尾也是金额时，首尾锚点可能失效，仍须核对原节点和完整位置记录。
      const position = proof.positions[j];
      const same = node === anchor.node && node.data === position?.value;
      const lost = same || (start === 0 && node === anchor.node) ? lostProofAmounts(anchor, old) : anchor.lost;
      const edited = editedProofAmounts(anchor, node, old, start);
      if (start >= 0 && lost?.length === 0) {
        if (position && node.data === old) valid.add(node);
        if (!edited.length) return;
        // 正常续写保留可校对的原文前缀，手添的数字留给整段金额校验。
        if (same && !locateTextFix(node.data.slice(1), old)) {
          valid.add(node);
          amounts.set(node, { length: old.length });
        }
      }
      if (same && lost?.length) amounts.set(node, { length: position.old.length, lost });
      else if (!same && edited.length) amounts.set(node, { length: node.length, lost: edited });
      const row = proofRow(anchor.parent);
      if (rows.has(row)) rows.set(row, { ...rows.get(row), lost: true });
    });
    for (const [row, saved] of rows) {
      const changed = saved.text != null && saved.text !== row.textContent;
      if (!saved.lost && !changed) continue;
      const nodes = textNodes(row);
      // 相邻插入或整段重建时，新文本节点没有旧锚点。
      const added = changed ? nodes.filter(node => !seen.has(node) && /[0-9０-９]/.test(node.data)) : [];
      if (!saved.lost && !added.length) continue;
      for (const node of added) amounts.set(node, { length: node.length, lost: proofAmounts(node.data).map(n => n.index) });
      const parts = nodes.map(node => ({ value: node.data, valid: valid.has(node), ...amounts.get(node) }));
      rows.set(row, { ...saved, lost: true, parts });
    }
    return rows;
  }

  function checkedProofNodes(row, parts) {
    if (!row || !Array.isArray(parts)) return null;
    const nodes = textNodes(row);
    return nodes.length === parts.length && nodes.every((node, j) => node.data === parts[j]?.value) ? nodes : null;
  }

  function usableProofPart(part) {
    if (part.valid === true) return true;
    if (!Array.isArray(part.lost) || !part.lost.length || !Number.isInteger(part.length) ||
        part.length <= 0 || part.length > part.value.length) return false;
    const starts = new Set(proofAmounts(part.value.slice(0, part.length)).map(n => n.index));
    return part.lost.every(i => starts.has(i));
  }

  // 同段另一个节点被手改时，只按原有顺序核对节点，不在手填内容里找同文。
  function patchProofParts(lost, i, before, after, html, changes) {
    const parts = lost.get(i);
    if (!parts) return null;
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const nodes = checkedProofNodes(tpl.content, parts);
    const prev = textNodes(proofFragment(before));
    const next = textNodes(proofFragment(after));
    if (!nodes || nodes.length !== prev.length || prev.length !== next.length) return null;
    const layout = proofLayout(nodes);
    if (layout.size !== parts.length) return null;
    const updated = parts.slice();
    for (let j = 0; j < nodes.length; j++) {
      if (prev[j].data === next[j].data) continue;
      const part = parts[j];
      if (!usableProofPart(part)) return null;
      // 换版后的底稿可能已含续写，校对只允许改原节点中仍可确认的前缀。
      const old = part.value.slice(0, part.length);
      const tail = part.value.slice(old.length);
      let value = next[j].data;
      if (prev[j].data !== old) {
        if (prev[j].data !== part.value || !value.endsWith(tail)) return null;
        value = value.slice(0, value.length - tail.length);
      }
      let mapped = [];
      if (part.lost?.length) {
        if (!changes) return null;
        const { source, prev: prior, result } = changes;
        const patch = { i: j, old: prev[j].data, nextText: next[j].data, saved: [part] };
        if (!mapProofAmounts([patch], source, source.length, prior, result, prev, next, changes.order?.[i] ?? i)) return null;
        mapped = patch.mapped[0];
      }
      nodes[j].data = value + tail;
      updated[j] = { ...part, value: nodes[j].data, length: value.length, lost: mapped };
    }
    // 换版恢复使用的是按段保存的节点，仍须同时核对标签两边和手写续文。
    const text = parts.map(part => part.value.slice(0, part.length));
    const patches = [];
    const frame = parts.map((part, j) => {
      if (!usableProofPart(part)) return null;
      const { row, start } = layout.get(nodes[j]);
      const saved = { row: row.first, start, block: row.text, old: text[j], lost: part.lost || [] };
      if (updated[j] !== part) {
        const { value, length, lost } = updated[j];
        patches.push({ i: j, nextText: value.slice(0, length), saved: [saved], mapped: [lost] });
      }
      return saved;
    });
    if (!preservesProofPrices([frame], text, patches)) return null;
    lost.set(i, updated);
    return tpl.innerHTML;
  }

  function lostManualProofRows(rows, lines) {
    const lost = new Map();
    Array.from(rows.values()).forEach(({ lost: invalid, text, parts }, i) => {
      if (!invalid) return;
      // 已保存的失效行继续保护。整段改成新文字时仍可重新校对。
      if (parts?.some(usableProofPart)) lost.set(i, parts);
      else if (!lines || text == null || parts?.length > 1 || (lines[i] && locateTextFix(articleText([lines[i]]), text))) lost.set(i, null);
    });
    return lost;
  }

  function proofRowState(lost) {
    return { lostProofRows: [...lost.keys()], proofParts: Object.fromEntries(lost) };
  }

  async function renderArticleInput(input, edited) {
    const result = await renderArticleInputWith(template, renderContext(), input);
    const proof = input.articleId === _articleSession?.articleId && siteProofs.get(_articleSession);
    if (!edited) {
      const next = withTextFixes(result, input);
      // 只重填同文时没有手改历史，换版仍须带上原来失效的位置。
      return proof?.retyped ? { ...next, ...proofRowState(lostManualProofRows(proof.rows)) } : next;
    }
    const fresh = !edited.sourceLines && !input.textFixes?.length;
    const rows = proof && manualProofRows(proof);
    const lost = rows ? lostManualProofRows(rows, fresh ? result.lines : null)
      : new Map(edited.lostProofRows?.map(i => [i, null]));
    if (fresh) return lost.size ? { ...result, ...proofRowState(lost) } : result;
    const sourceLines = edited.sourceLines || edited.lines;
    if (!Array.isArray(sourceLines)) return null;
    const sourceTitle = edited.sourceTitle ?? edited.title ?? input.title ?? '';
    const reference = { lines: sourceLines, title: sourceTitle };
    const prior = withTextFixes(reference, { textFixes: edited.appliedTextFixes });
    const next = withTextFixes(reference, input);
    const order = rows ? proofOrder(rows, sourceLines) : edited.proofOrder;
    const lines = applyManualFixChanges(result.lines, prior.lines, next.lines, lost, order, { source: sourceLines, order, prev: prior, result: next });
    if (!lines) return null;
    return {
      ...result, lines,
      ...(order ? { proofOrder: order } : {}),
      ...(lost.size ? proofRowState(lost) : {}),
      title: prior.title !== next.title || next.title !== sourceTitle ? next.title : result.title,
      sourceTitle, sourceLines, appliedTextFixes: next.appliedTextFixes || [],
    };
  }

  // 全撤后校对服务读取的是已改正的预览，缓存也须按这份正文识别。
  // 重排和撤销仍使用改正前的底稿，避免把修正重复套到另一处。
  function proofResult(session) {
    const result = session.result;
    return result?.manualSource ? { ...result, ...result.manualSource } : result;
  }

  function prepareRestoredCheck(session, previous) {
    if (!session.input?.retainManualFixUndo) return;
    if (!session.result?.appliedTextFixes?.length) {
      session.input.retainManualFixUndo = false;
      return;
    }
    const { sourceLines, sourceTitle, ...result } = session.result;
    if (!sourceLines) return;
    // 仍在使用原稿的校对卡时，改正和换版都不触发重查。
    const prior = previous?.result;
    if (prior?.sourceLines && (session.bodyOnly || prior.sourceTitle === sourceTitle)
        && articleText(prior.sourceLines) === articleText(sourceLines)) return;
    session.result = { ...result, manualSource: { sourceLines, sourceTitle } };
  }

  // 全撤手改只恢复原输入，版式和本篇设置沿用当前选择。手改后才出现的校对
  // 可能失去原文字，不能让匹配器退回正文里另一处同词。
  function restoreManualOriginal(session, finish, afterDelete, snapshot) {
    const step = snapshot.blocks ? snapshot : null;
    // 分步只取历史正文，沿用本篇设置，原输入留到最后一步。
    const originalInput = step
      ? { kind: 'blocks', payload: { ...session.input.payload, blocks: step.blocks } }
      : session.originalInput;
    const previous = proofResult(session);
    const order = step?.order || afterDelete;
    const input = { ...session.input, kind: originalInput.kind, payload: originalInput.payload, textFixes: [] };
    const error = '原稿排版失败，已保留当前正文和撤销记录';
    const gate = renderCommitGate.capture();
    const preview = previewState();
    const current = () => !gate.stale() && _articleSession === session && samePreview(preview, previewState());
    const restore = raw => {
      if (!current()) return;
      // 分步快照已有两次选择共有的修正，原处可能已被手写覆盖。只定位新增项。
      const pending = step?.kept.length
        ? previous.appliedTextFixes.filter(fix => !step.kept.includes(fix))
        : previous.appliedTextFixes;
      const source = previous.sourceLines;
      if (source && pending?.length) {
        // 快照已含本步保留的校对。原段号仍取自底稿，比较原文时先对齐这些校对。
        const aligned = step?.kept.length ? fixHtmlLines(source, step.kept).lines : source;
        const editedText = articleText(aligned);
        const originalText = articleText(raw.lines);
        input.textFixes = pending.filter(fix => {
          const hit = lines => {
            const body = fixHtmlLines(lines, [fix]);
            // 未命中正文才可能属于标题。命中但原样未变的修正不能再挂回去。
            return body.applied[0] ? body.lines.findIndex((line, i) => line !== lines[i]) : null;
          };
          const from = hit(source), i = hit(raw.lines);
          const expected = order && i !== null ? order[i] : i;
          if (from === -1 || i === -1 || from !== expected) return false;
          const before = from === null ? previous.sourceTitle : articleText([aligned[from]]);
          const after = i === null ? (raw.title || input.title || '') : articleText([raw.lines[i]]);
          // 同一底稿的段号已核对时，手填价交由下方逐节点保护。底稿重建后仍需排除歧义。
          if (from !== i && !step?.order && before !== after) return false;
          if (step?.lost.has(i)) {
            // 先只验证这一项。多项共用同一快照，不能让尚未采纳的改动覆盖它。
            const parts = step.lost.get(i);
            const changed = parts && fixHtmlLines(raw.lines, [fix]).lines[i];
            if (!changed || !patchProofParts(new Map([[i, parts]]), i, raw.lines[i], changed, raw.lines[i], {
              source: raw.lines, prev: raw, result: { appliedTextFixes: [fix] },
            })) {
              if (from === i || step.order) step.kept.push(fix);
              return false;
            }
          }
          if (i === null && before !== after) return false;
          // 改法可能包含原词（如一百 → 一百元），只检查这次命中处，不能用别处的正字否决它。
          const spot = locateTextFix(after, fix.wrong, fix.evidence);
          if (!spot) return false;
          const at = after.lastIndexOf(fix.correct, spot.start);
          if (at >= 0 && at + fix.correct.length >= spot.end) return false;
          if (locateTextFix(fix.correct, fix.wrong) && !locateTextFix(fix.wrong, fix.correct)) {
            // 原词和补字间可能有空格、引号。归一化后等长的大小写或格式修正仍按原样处理。
            for (let from = 0; from <= spot.start;) {
              const match = locateTextFix(after.slice(from), fix.correct, fix.correct);
              if (!match || from + match.start > spot.start) break;
              if (from + match.end >= spot.end) return false;
              from += match.start + 1;
            }
          }
          // 同一底稿上的快照已按原段号核对。删段后才生成的底稿仍要求原句唯一。
          if (i === null || (before === after && (step?.order || (from === i && source.length === raw.lines.length)))) return true;
          // 增删整段可能让同文段占用原下标。改过本段时仍要求完整原句证据。
          const clue = before === after ? before : fix.evidence;
          if (!clue || !before.includes(clue) || !after.includes(clue)) return false;
          if (before !== after && (!clue.includes(fix.wrong) || locateTextFix(fix.wrong, clue))) return false;
          // 按内核的同句规则排除跨行拼接，从首字后继续查找重叠命中。
          const unique = (text, needle) => {
            const first = locateTextFix(text, needle, needle);
            return first && !locateTextFix(text.slice(first.start + 1), needle, needle);
          };
          if (!unique(editedText, clue) || !unique(originalText, clue) || (before !== after && !unique(clue, fix.wrong))) return false;
          if (step && before !== after) {
            // 手写数字跨出了证据范围。这一步保留原样，退回完整原数时仍沿用最新校对。
            const start = after.indexOf(clue);
            const range = { start, end: start + clue.length };
            const row = { text: after, ranges: [range] };
            if (!matchesProof({ row, range, old: clue, start })) {
              step.kept.push(fix);
              return false;
            }
          }
          return true;
        });
      }
      const result = withTextFixes(raw, input);
      // 分步快照已含保留项，全撤则从原稿重排。用最终采纳的校对同步节点原文和手填金额位置。
      if (snapshot.lost.size) {
        const prior = step ? raw : withTextFixes(raw, { textFixes: snapshot.kept });
        for (const [i, parts] of snapshot.lost) {
          if (!parts || !prior.lines[i] || !result.lines[i] || prior.lines[i] === result.lines[i]) continue;
          if (!patchProofParts(snapshot.lost, i, prior.lines[i], result.lines[i], prior.lines[i], {
            source: raw.lines, prev: prior, result,
          })) return failed();
        }
      }
      if (!step?.kept.length && !(step?.order && result.appliedTextFixes?.length)) return commit(result);
      // 保留原校对底稿，后续单撤和全撤不能拿已补过字的快照当原文。
      const { sourceLines, sourceTitle } = previous;
      const { lines, title, clipboard } = result;
      const appliedTextFixes = previous.appliedTextFixes.filter(fix =>
        step.kept.includes(fix) || result.appliedTextFixes?.includes(fix));
      input.textFixes = appliedTextFixes;
      commit({ ...raw, lines, title, clipboard, appliedTextFixes, manualSource: { sourceLines, sourceTitle },
        ...(order ? { proofOrder: order } : {}) });
    };
    const commit = result => {
      // 同文重输不单独入栈，全撤也要恢复这次手改前已失效的原文位置。
      if (snapshot.lost.size) result = { ...result, ...proofRowState(snapshot.lost) };
      input.retainManualFixUndo = !!result.appliedTextFixes?.length;
      const title = result.title || input.title || '';
      const next = {
        ...session, originalInput: step ? session.originalInput : null, input: { ...input, title }, result, title,
        templateId: template.id, clipboard: result.clipboard || null,
        articleHtml: articleHtmlForResult(result, session.bodyOnly),
        stats: formatRenderStats(result), footerHtml: _footerHtml, footerCopy: _footerCopy,
      };
      finish(() => {
        renderCommitGate.invalidate();
        if (chrome().error === error) clearError();
        activateArticleSession(next, {
          rerender: true, manualUndo: true, requiresWechatTransfer: _copyRequiresWechatImageTransfer,
          preparedImages: collectReusableArticleImages(contentArea), keepProgressVisible: _articleInputPending,
        });
      });
    };
    const failed = () => { if (current()) showError(error); };
    try {
      const raw = renderArticleInputWith(template, renderContext(), input);
      if (raw?.then) Promise.resolve(raw).then(restore).catch(failed);
      else restore(raw);
      return true;
    } catch {
      failed();
      return false;
    }
  }

  // 整页撤销只撤手改。快照记录当时的校对选择，恢复前按同篇的最新选择对齐，
  // 避免把后来已单撤的校对写回。若无法确认位置，不消费这条历史。
  function captureManualUndo() {
    const id = _articleSession?.articleId;
    if (!id || !_articleSession.result || !copiesToFoodTalksCms()) return;
    // 历史 HTML 可能已经带着当时的校对。只在该快照自己的底稿上还原，
    // 再用本篇最新的校对选择重排，不能先在旧版上按新版的段号写字。
    const { lines, sourceLines, appliedTextFixes = [], lostProofRows } = proofResult(_articleSession);
    // 入栈时正文已经改过，快照对应的是上一次提交的位置。
    const proof = siteProofs.get(_articleSession);
    const savedRows = proof ? lostManualProofRows(proof.rows) : new Map(lostProofRows?.map(i => [i, null]));
    // 删段时记录幸存节点的新位置，撤销闭包只保留数字。
    const live = proof && proof.rows.size > contentArea.childElementCount
      ? new Map(Array.from(contentArea.children, (row, i) => [row, i])) : null;
    const positions = live && Array.from(proof.rows.keys(), row => live.get(row));
    const savedOrder = proofOrder(proof?.rows, sourceLines || lines);
    const beforeDelete = (live || savedOrder) && (sourceLines || lines);
    return (html, finish, readBlocks) => {
      if (_articleSession?.articleId !== id || !_articleSession.result) return null;
      // 未换版时，原始节点与历史位置仍一一对应，由 syncSiteProofHistory 统一恢复。
      if (_articleSession.originalInput?.articleId !== id) return html;
      if (!finish) return null;
      // 换版前校对会按原稿重新生成相同的底稿。只有底稿已按删段后的正文重建，才换算行号。
      const source = proofResult(_articleSession).sourceLines;
      const shifted = beforeDelete && source && source !== beforeDelete &&
        (source.length !== beforeDelete.length || source.some((line, i) => line !== beforeDelete[i]));
      const afterDelete = shifted ? positions : null;
      const lost = new Map(savedRows);
      const body = readBlocks && proofFragment(html);
      const current = _articleSession.result.appliedTextFixes || [];
      const kept = current.filter(fix => appliedTextFixes.some(saved => sameFix(saved, fix)));
      if ((body || lost.size) && sourceLines && appliedTextFixes.length > kept.length) {
        // 两份结果都从快照底稿生成，只有后来单撤的校对所在行需要回退。
        const before = fixHtmlLines(sourceLines, appliedTextFixes).lines;
        const after = fixHtmlLines(sourceLines, kept).lines;
        const rows = [];
        for (const node of (body || proofFragment(html)).childNodes) {
          if (node.nodeType === 8 && node.nodeValue === 'fbif-preview-footer') break;
          if (node.nodeType === 1) rows.push(node);
        }
        // 失效行只撤可确认的节点，手写覆盖沿用快照。
        if (rows.length === (savedOrder || before).length) {
          rows.forEach((row, i) => {
            const index = savedOrder ? savedOrder[i] : i;
            if (before[index] === after[index]) return;
            const line = lost.has(i)
              ? patchProofParts(lost, i, before[index], after[index], row.outerHTML, {
                source: sourceLines, order: savedOrder, prev: { appliedTextFixes }, result: { appliedTextFixes: kept },
              })
              : applyManualFixChanges([row.outerHTML], [before[index]], [after[index]])?.[0];
            if (line) row.outerHTML = line;
          });
        }
      }
      if (!readBlocks) return restoreManualOriginal(_articleSession, finish, afterDelete, { lost, kept });
      // 快照已有保留项。只在原底稿上计算新增项的差量，不能把保留项生成的同文当作原词。
      if (source && kept.length && kept.length < current.length) {
        const before = fixHtmlLines(source, kept).lines;
        const order = shifted ? positions : savedOrder;
        const rows = Array.from(body.children);
        const ranges = sourceFixRanges(source, current);
        const next = current.filter(fix => {
          if (kept.includes(fix)) return true;
          const hit = ranges.find(range => sameFix(range.fix, fix));
          if (!hit) return false;
          const text = rows[order ? order.indexOf(hit.row) : hit.row]?.textContent;
          const old = articleText([before[hit.row]]);
          const range = { start: 0, end: old.length };
          return old && text?.startsWith(old) && matchesProof({ row: { text, ranges: [range] }, range, old, start: 0 });
        });
        if (next.length > kept.length) {
          const after = fixHtmlLines(source, next).lines;
          const lines = applyManualFixChanges(rows.map(row => row.outerHTML), before, after, lost, order, {
            source, order, prev: { appliedTextFixes: kept }, result: { appliedTextFixes: next },
          });
          if (!lines) return null;
          rows.forEach((row, i) => { if (row.outerHTML !== lines[i]) row.outerHTML = lines[i]; });
          kept.push(...next.filter(fix => !kept.includes(fix)));
        }
      }
      const blocks = readBlocks(body, _articleSession.bodyOnly);
      return blocks.length ? restoreManualOriginal(_articleSession, finish, afterDelete, {
        blocks, kept, lost, order: shifted ? null : savedOrder,
      }) : null;
    };
  }

  function formatRenderStats(result, elapsed) {
    const parts = [
      '段落: ' + result.lines.length,
      '图片: ' + result.imgN,
      '标题: ' + result.headingN,
    ];
    if (elapsed) parts.push('耗时: ' + elapsed + 's');
    return parts.join(' | ');
  }

  function articleHtmlForResult(result, bodyOnly) {
    return (copiesToFoodTalksCms() && !bodyOnly && Number.isInteger(result.siteFooterLineStart))
      ? formatArticleHtmlWithSiteFooterMarker(result.lines, result.siteFooterLineStart)
      : result.lines.join('\n');
  }

  async function buildArticleSession(input, result, options = {}) {
    const commitGate = options.commitGate || null;
    if (commitGate && commitGate.stale()) return null;
    if (options.resetArticleArtifacts) resetMoreArticlesForNewArticle();
    // 模板声明 bodyOnly（贴图）时只排正文；input.bodyOnly 是这次输入自己的（粘贴纯文本），切回文章模板照旧。
    const bodyOnly = !!input.bodyOnly || !!template.bodyOnly;
    const articleHtml = articleHtmlForResult(result, bodyOnly);
    const articleMeta = result.articleMeta || {};
    const footerVisibilityOverride = bodyOnly
      ? undefined
      : normalizeFooterVisibilityOverride(
        Object.prototype.hasOwnProperty.call(options, 'footerVisibilityOverride')
          ? options.footerVisibilityOverride
          : input.footerVisibilityOverride
      );
    const bottomBlocksState = bodyOnly
      ? { override: undefined, accountId: null }
      : articleBottomBlocksState(result, !!options.autofillAuthorCard);
    const isRepost = !!input.isRepost;
    let footerHtml = '';
    let footerCopy = '';
    let articleFooterProfile = null;
    if (!bodyOnly) {
      const footerCtx = renderContext({ bottomBlocks: bottomBlocksState.override, footerVisibility: footerVisibilityOverride });
      const { html: baseFooterHtml, isV2, articleFooterProfile: profile } = await loadBaseFooterHtml(footerCtx, {
        isRepost,
        articleMeta,
      });
      if (commitGate && commitGate.stale()) return null;
      articleFooterProfile = profile || null;
      footerHtml = await buildFooterWithMoreArticles(footerCtx, baseFooterHtml, { isRepost, isV2 });
      if (commitGate && commitGate.stale()) return null;
      footerCopy = await buildFooterWithMoreArticles(footerCtx, baseFooterHtml, {
        isRepost,
        isV2,
        copySafe: true,
        canCommitCards: () => !commitGate || !commitGate.stale(),
      });
      if (commitGate && commitGate.stale()) return null;
    }
    const elapsed = options.startedAt ? ((performance.now() - options.startedAt) / 1000).toFixed(1) : options.elapsed;
    const title = result.title || input.title || '';
    const articleArtifactOverride = normalizeArticleArtifactOverride(
      Object.prototype.hasOwnProperty.call(options, 'articleArtifactOverride')
        ? options.articleArtifactOverride
        : input.articleArtifactOverride
    );
    const articleFooterProfileOverride = normalizeArticleFooterProfileOverride(
      Object.prototype.hasOwnProperty.call(options, 'articleFooterProfileOverride')
        ? options.articleFooterProfileOverride
        : input.articleFooterProfileOverride
    );
    const articleId = input.articleId || ++_articleSeq;
    return {
      articleId,
      input: { ...input, articleId, title, footerVisibilityOverride, articleArtifactOverride, articleFooterProfileOverride },
      result,
      title,
      displayName: input.displayName || title,
      articleHtml,
      footerHtml,
      footerCopy,
      stats: options.stats || formatRenderStats(result, elapsed),
      articleMeta,
      articleFooterProfile,
      footerVisibilityOverride,
      articleArtifactOverride,
      articleFooterProfileOverride,
      bottomBlocksOverride: bottomBlocksState.override,
      bottomBlocksAccountId: bottomBlocksState.accountId,
      sourceIsDocx: !!input.sourceIsDocx,
      bodyOnly,
      // 模板自己给剪贴板内容（贴图）时，复制原样写它，不走文章复制链。
      clipboard: result.clipboard || null,
      templateId: template.id,
    };
  }

  function activateArticleSession(session, options = {}) {
    if (!session) return;
    const sameArticleRerender = !!(options && options.rerender)
      && copiesToFoodTalksCms()
      && _articleSession
      && _articleSession.articleId === session.articleId;
    const preserveUploadedMap = sameArticleRerender && _uploadedImageMap.size > 0;
    const preservedUploadedImageMap = preserveUploadedMap ? new Map(_uploadedImageMap) : null;
    const preservedLazyOriginMap = (sameArticleRerender && _lazyImageOriginMap.size > 0)
      ? new Map(_lazyImageOriginMap)
      : null;
    if (options && options.preserveEditedBody === true && copiesToFoodTalksCms() && contentArea) {
      const mergedArticleHtml = mergePreservedEditedBody(contentArea, session.articleHtml);
      if (mergedArticleHtml) session.articleHtml = mergedArticleHtml;
    }
    let nextArticleCopy = options.articleCopy != null ? stripPreviewMarkers(options.articleCopy) : undefined;
    if (preservedUploadedImageMap) {
      nextArticleCopy = replaceMappedSrcsInHtml(
        nextArticleCopy != null ? nextArticleCopy : stripPreviewMarkers(session.articleHtml),
        preservedUploadedImageMap,
      );
      if (session.footerCopy) {
        session.footerCopy = replaceMappedSrcsInHtml(session.footerCopy, preservedUploadedImageMap);
      }
    }
    prepareRestoredCheck(session, _articleSession);
    if (!options.manualUndo) _articleInputPending = false;
    _articleSession = session;
    _lastRenderInput = session.input || null;
    _isRepost = !!(_lastRenderInput && _lastRenderInput.isRepost);
    _sourceIsDocx = !!session.sourceIsDocx;
    _articleBodyOnly = !!session.bodyOnly;
    window._articleMeta = session.articleMeta || {};
    window._articleFooterProfile = session.articleFooterProfile || null;
    window._footerVisibilityOverride = normalizeFooterVisibilityOverride(session.footerVisibilityOverride);
    window._articleArtifactOverride = normalizeArticleArtifactOverride(session.articleArtifactOverride);
    window._articleFooterProfileOverride = normalizeArticleFooterProfileOverride(session.articleFooterProfileOverride);
    const accountId = session.bottomBlocksAccountId || (window._activeRulePack && window._activeRulePack.id);
    if (accountId && session.bottomBlocksOverride !== undefined) {
      writeBottomBlocksOverride(accountId, session.bottomBlocksOverride || {});
    }
    showPreview(session.title || '', session.articleHtml, session.footerHtml, session.stats, session.displayName || session.title || '', {
      keepPreview: options.keepPreview,
      bodyOnly: _articleBodyOnly,
      footerCopy: session.footerCopy,
      preparedImages: options.preparedImages,
      preparedPreview: options.preparedPreview,
      preparedClipboardArtifact: options.preparedClipboardArtifact,
      keepProgressVisible: options.keepProgressVisible,
      copyPrepared: options.copyPrepared,
      articleCopy: nextArticleCopy,
      requiresWechatTransfer: options.requiresWechatTransfer,
      uploadedImageMap: preservedUploadedImageMap || options.uploadedImageMap,
      lazyImageOriginMap: preservedLazyOriginMap || options.lazyImageOriginMap,
    });
    if (copiesToFoodTalksCms() && !options.preserveEditedBody && !options.keepPreview && contentArea?.ownerDocument?.createTreeWalker) {
      bindSiteProof(session);
    }
    if (options.manualUndo && _articleInputPending) {
      // 仍在等待下一篇导入，不能用旧预览的全撤结束这次等待。
      if (!_articleBodyOnly) dispatchArticleEvent(EDITOR_EVENTS.textReady);
      return;
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(EDITOR_EVENTS.sessionActivated, { detail: { session } }));
    }
    flushRerenderAfterInput(true);
  }

  function handleUploadFiles(files, opts) {
    const list = Array.from(files || []);
    if (list.length === 0) return;
    const valid = list.filter(isValidFile);
    if (valid.length === 0) {
      showError('请上传 ' + template.formats.join(' 或 ') + ' 文件');
      return;
    }
    const selected = valid[0];
    showUploadFile(selected);
    handleFile(selected, opts);
  }

  // 链接抓回的 Markdown、飞书文档导出的 Word 走和本地上传同一条路；转载稿不显示文件条。
  function handleExternalFile(file, opts) {
    if (opts && opts.isRepost) clearUploadVisual();
    if (opts && opts.source === 'feishu-doc-import') showUploadFile(file);
    return handleFile(file, opts);
  }

  function handleText(text, { links, ...opts } = {}) {
    const raw = String(text || '');
    const body = normalizeClipboardTextForMarkdown(raw);
    if (!body) return;
    clearUploadVisual();
    if (!hasImageLikeLink(body)) {
      handleBlocks(buildClipboardArticleBlocks(raw, { links }), { ...opts, isRepost: false, bodyOnly: true });
      return;
    }
    const file = new File([body], 'clipboard.md', { type: 'text/markdown' });
    handleFile(file, { ...opts, isRepost: false, title: '', displayName: '剪贴板正文' });
  }

  // URL-import structured-blocks entry point. Used when the server responds
  // to /api/fetch-article with {title, blocks} (preferred path — preserves
  // visual signals). Falls back to handleFile with a synthetic .md File
  // when the server returns {title, content} (Jina Reader fallback for
  // non-WeChat pages whose direct fetch has no body).
  async function handleBlocks(data, opts) {
    // 新输入是文章级意图边界：解析、旧文章上传、更多文章、复制、重试等
    // 所有在途回写都必须同时失效，不能只挡解析结果。
    copySession.resetForNewArticle();
    clearQueuedInputRerender();
    const inputCommit = articleInputGate.capture();
    _articleInputPending = true;
    // Repost flag 局部捕获（同 handleFile）：footer 链路用局部，不回读全局。
    const isRepost = !!(opts && opts.isRepost);
    _isRepost = isRepost;
    _convLog.length = 0;
    clearUploadVisual();
    dispatchArticleEvent(EDITOR_EVENTS.inputStarted, {
      source: 'blocks',
      origin: opts && opts.source || '',
      title: data && data.title || '',
      sourceName: data && data.source_name || '',
      provenance: data && data.provenance || null,
      isRepost,
    });
    logConv('info', '开始转化', { source: 'blocks', blocks: (data.blocks || []).length });
    clearError();
    setChrome({ processing: true });
    setProgress({ visible: true, percent: 70, text: '正在排版...', complete: false });
    try {
      const t0 = performance.now();
      if (typeof template.processBlocks !== 'function') {
        throw new Error('当前模板不支持 blocks 路径');
      }
      const bodyOnly = !!((opts && opts.bodyOnly) || (data && data.bodyOnly));
      // 粘贴纯文本只排正文、不生成页脚。规则服务还没确认时也必须立刻出预览，
      // 不能卡在 waitForActiveRuleConfigReady 上变成「框里有字、右侧空白」。
      if (!bodyOnly) await waitForActiveRuleConfigReady('blocks-upload');
      if (inputCommit.stale()) return false;
      const input = {
        kind: 'blocks',
        payload: data,
        isRepost,
        title: data.title,
        displayName: data.displayName || '',
        sourceIsDocx: false,
        bodyOnly,
        articleArtifactOverride: normalizeArticleArtifactOverride(opts && opts.articleArtifactOverride),
        articleId: ++_articleSeq,
      };
      const result = await renderArticleInput(input);
      if (inputCommit.stale()) return false;
      logConv('info', '结构化解析完成', { paragraphs: result.lines.length, images: result.imgN });

      const session = await buildArticleSession(input, result, {
        resetArticleArtifacts: true,
        startedAt: t0,
        autofillAuthorCard: true,
        commitGate: inputCommit,
      });
      if (!session || inputCommit.stale()) return false;
      const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
      session.stats = formatRenderStats(result, elapsed);
      logConv('info', '排版完成', { elapsed: elapsed + 's', headings: result.headingN });

      const activationDelayMs = Number.isFinite(Number(opts && opts.activationDelayMs))
        ? Math.max(0, Number(opts.activationDelayMs))
        : 0;
      const activate = () => {
        if (inputCommit.stale()) return;
        _articleInputPending = false;
        activateArticleSession(session);
      };
      setProgress({ percent: 100, text: '排版完成!', complete: true });
      setChrome({ processing: false });
      if (activationDelayMs > 0) setTimeout(activate, activationDelayMs);
      else activate();
      return true;
    } catch (err) {
      if (inputCommit.stale()) return false;
      _articleInputPending = false;
      logConv('error', '排版失败', { error: err.message });
      setChrome({ processing: false });
      setProgress({ visible: false });
      showError('排版失败: ' + sanitizeErrMsg(err.message));
      dispatchArticleEvent(EDITOR_EVENTS.inputFailed, { source: 'blocks', error: sanitizeErrMsg(err.message) });
      flushRerenderAfterInput();
      return false;
    }
  }

  // 跨渠道切账号 / 复用已有结构化输入直接按当前模板与规则排版（不重新解析 Word 或重抓原文）。
  // 立即记下 _lastRenderInput，避免用户在等待目标规则返回时再次切账号导致稿件丢失（红线 #25）。
  async function importArticleInput(rawInput, opts = {}) {
    if (!rawInput || !['blocks', 'docx', 'md'].includes(rawInput.kind)) return false;
    copySession.resetForNewArticle();
    if (_articlePreparationController) _articlePreparationController.abort();
    _articlePreparationController = null;
    clearQueuedInputRerender();
    const inputCommit = articleInputGate.capture();
    _articleInputPending = true;
    const isRepost = !!rawInput.isRepost;
    const bodyOnly = !!rawInput.bodyOnly;
    _isRepost = isRepost;
    _convLog.length = 0;
    if (opts && opts.file) setChrome({ file: opts.file });
    else clearUploadVisual();
    window._footerVisibilityOverride = undefined;
    window._articleArtifactOverride = undefined;
    window._articleFooterProfileOverride = undefined;

    const input = {
      kind: rawInput.kind,
      payload: rawInput.payload,
      isRepost,
      ...(rawInput.manualStrategy ? { manualStrategy: rawInput.manualStrategy } : {}),
      title: rawInput.title || '',
      displayName: rawInput.displayName || '',
      sourceIsDocx: rawInput.kind === 'docx' ? true : !!rawInput.sourceIsDocx,
      bodyOnly,
      ...(Array.isArray(rawInput.textFixes) && rawInput.textFixes.length > 0 ? { textFixes: rawInput.textFixes } : {}),
      articleId: ++_articleSeq,
    };
    // 转载首次换版之前，正文由编辑器持有。等新预览提交后再缓存输入，否则
    // 换版失败回滚或中途再切账号，会把等待期间撤销、手改的正文换回旧值。
    const reprintPreview = opts?.origin === 'reprint-variant-switch' ? previewState() : null;
    if (reprintPreview === null) _lastRenderInput = input;

    const payloadObj = input.payload && typeof input.payload === 'object' ? input.payload : null;
    dispatchArticleEvent(EDITOR_EVENTS.inputStarted, {
      source: input.kind === 'blocks' ? 'blocks' : 'file',
      origin: (opts && opts.origin) || 'channel-switch',
      title: input.title || (payloadObj && payloadObj.title) || '',
      file: (opts && opts.file && opts.file.name) || input.displayName || '',
      sourceName: (payloadObj && payloadObj.source_name) || '',
      provenance: (payloadObj && payloadObj.provenance) || null,
      isRepost,
    });
    logConv('info', '切换排版', { kind: input.kind, origin: (opts && opts.origin) || 'channel-switch' });
    clearError();
    setChrome({ processing: true });
    setProgress({ visible: true, percent: 70, text: '正在切换排版...', complete: false });
    try {
      const t0 = performance.now();
      // switchAccount 内部已先 await activeRule.hydrate 并处于 trackHydration 周期中；
      // 传入 rulesAlreadyReady=true 直接跳过 waitForActiveRuleConfigReady，避免自等死锁。
      if (!bodyOnly && !(opts && opts.rulesAlreadyReady)) await waitForActiveRuleConfigReady('channel-switch');
      if (inputCommit.stale()) return false;
      clearQueuedInputRerender();

      const result = await renderArticleInput(input);
      if (inputCommit.stale()) return false;
      const articleHtml = result.lines.join('\n');
      const preparedImagesPromise = input.kind === 'docx'
        ? preloadLocalPreviewImages(input.payload && input.payload.imgCache, { articleHtml })
        : Promise.resolve(new Map());

      const session = await buildArticleSession(input, result, {
        resetArticleArtifacts: true,
        startedAt: t0,
        autofillAuthorCard: true,
        commitGate: inputCommit,
      });
      if (!session || inputCommit.stale()) return false;
      const preparedImages = await preparedImagesPromise;
      if (inputCommit.stale()) return false;
      await refreshLocalPreviewImages(preparedImages);
      if (inputCommit.stale()) return false;

      if (reprintPreview !== null && !samePreview(reprintPreview, previewState())) {
        throw new Error('换版期间正文已变化，已保留当前内容，请重新切换版式');
      }

      const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
      session.stats = formatRenderStats(result, elapsed);
      logConv('info', '切换排版完成', { elapsed: elapsed + 's', headings: result.headingN });

      _articleInputPending = false;
      setChrome({ processing: false });
      setProgress({ percent: 100, text: '排版完成!', complete: true });
      activateArticleSession(session, { preparedImages });
      return true;
    } catch (err) {
      if (inputCommit.stale()) return false;
      _articleInputPending = false;
      logConv('error', '切换排版失败', { error: err.message });
      setChrome({ processing: false });
      setProgress({ visible: false });
      showError('排版失败: ' + sanitizeErrMsg(err.message));
      dispatchArticleEvent(EDITOR_EVENTS.inputFailed, { source: 'import', error: sanitizeErrMsg(err.message) });
      flushRerenderAfterInput();
      return false;
    }
  }

  // 规则在文件 / blocks 解析期间变更时，不能直接丢掉重排。
  // 先合并为一个待处理任务；当前输入激活（或失败）后立即消费。
  function queueRerenderAfterInput(options = {}) {
    _rerenderAfterInput = true;
    _rerenderAfterInputOptions = { ...(_rerenderAfterInputOptions || {}), ...options };
  }

  function clearQueuedInputRerender() {
    _rerenderAfterInput = false;
    _rerenderAfterInputOptions = null;
  }

  function flushRerenderAfterInput(justActivated = false) {
    if (!_rerenderAfterInput || _articleInputPending) return false;
    const options = _rerenderAfterInputOptions || {};
    clearQueuedInputRerender();
    Promise.resolve(_engineRerender(options, { justActivated })).catch(err => console.error('[engine] queued rerender failed:', err));
    return true;
  }

  // Re-render the current article session with the latest _activeConfig without
  // re-parsing the source file. Safe to call before any file is loaded.
  async function _engineRerender(options = {}, { justActivated = false, retried = false } = {}) {
    const detailedOutcome = options && options.__detailedOutcome === true;
    const outcome = (status, legacyValue, err) => detailedOutcome
      ? { status, ...(err ? { error: String(err && err.message || err) } : {}) }
      : legacyValue;
    if (_articleInputPending) {
      queueRerenderAfterInput(options);
      return outcome('deferred', false);
    }
    clearQueuedInputRerender();
    renderCommitGate.invalidate();
    const renderCommit = renderCommitGate.capture();
    const proofread = options.proofread;
    const cached = proofread ? proofread.input : (_articleSession && _articleSession.input) || _lastRenderInput;
    if (!cached) return outcome('noop', undefined);
    const articleArtifactOverride = Object.prototype.hasOwnProperty.call(options, 'articleArtifactOverride')
      ? normalizeArticleArtifactOverride(options.articleArtifactOverride)
      : cached.articleArtifactOverride;
    const articleFooterProfileOverride = Object.prototype.hasOwnProperty.call(options, 'articleFooterProfileOverride')
      ? normalizeArticleFooterProfileOverride(options.articleFooterProfileOverride)
      : cached.articleFooterProfileOverride;
    const hasInputOverrides = Object.prototype.hasOwnProperty.call(options, 'articleArtifactOverride')
      || Object.prototype.hasOwnProperty.call(options, 'articleFooterProfileOverride');
    let renderInput = hasInputOverrides
      ? { ...cached, articleArtifactOverride, articleFooterProfileOverride }
      : cached;
    // Use a local repost flag so we don't pollute the module-level _isRepost,
    // which handleFile / handleBlocks set per upload and other code paths read.
    try {
      const t0 = performance.now();
      // 新稿刚激活就消费队列时，界面可能还带着前稿的编辑标记，直接用刚提交的输入。
      // 导入失败时保留的仍是前稿，重排要在此刻读取它的最新正文。
      const siteRerender = typeof host.readSiteBody === 'function' && copiesToFoodTalksCms()
        && !!_articleSession && _articleSession.articleId === cached.articleId;
      let originalInput = siteRerender && _articleSession.originalInput?.articleId === cached.articleId
        ? _articleSession.originalInput : null;
      // 手改稿换版后，缓存的块已含校对。沿用换版的正文差量处理，不能再按原稿打补丁。
      const patchPreview = proofread?.edited && !originalInput;
      const body = siteRerender && !justActivated && (!proofread || originalInput)
        ? host.readSiteBody(cached.articleId) : undefined;
      const preview = siteRerender ? previewState() : null;
      if (body) {
        if (!body.reprint && !originalInput) originalInput = cached;
        const payload = cached.payload && typeof cached.payload === 'object' ? cached.payload : {};
        renderInput = {
          ...renderInput, kind: 'blocks', payload: { ...payload, blocks: body.blocks },
          ...(body.reprint ? { textFixes: body.textFixes || [] } : {}),
        };
      } else if (body === null && originalInput) {
        // 手动稿全撤时恢复原始格式和块，保留本篇后来选定的策略、页脚等配置。
        renderInput = { ...renderInput, kind: originalInput.kind, payload: originalInput.payload };
        originalInput = null;
      }
      const edited = body && !body.reprint ? proofResult(_articleSession) : null;
      const result = await renderArticleInput(renderInput, edited);
      if (renderCommit.stale()) return outcome('superseded', false);
      if (edited && !result) {
        // 位置无法确认时保留已提交的选择，下一次换版不能重试这次未落地的改动。
        if (_articleSession?.input === cached) {
          _articleSession.input = { ...cached, textFixes: edited.appliedTextFixes || [] };
          _lastRenderInput = _articleSession.input;
        }
        const message = '校对处的正文已变化，无法确认原位置，已保留当前预览';
        showError(message);
        return outcome('failed', false, message);
      }
      const session = await buildArticleSession(renderInput, result, {
        startedAt: t0,
        autofillAuthorCard: !!options.autofillAuthorCard,
        footerVisibilityOverride: Object.prototype.hasOwnProperty.call(options, 'footerVisibilityOverride')
          ? options.footerVisibilityOverride
          : renderInput.footerVisibilityOverride,
        articleArtifactOverride,
        articleFooterProfileOverride,
        commitGate: renderCommit,
      });
      if (!session || renderCommit.stale()) return outcome('superseded', false);
      if (originalInput) session.originalInput = originalInput;
      const reusableImages = renderInput.kind === 'docx' || (siteRerender && renderInput.sourceIsDocx)
        ? collectReusableArticleImages(contentArea)
        : new Map();
      await refreshLocalPreviewImages(reusableImages);
      if (renderCommit.stale()) return outcome('superseded', false);
      // 模板和图片等待期间仍能改字或撤销。用新正文再排一次，连续变化则放弃旧结果。
      if (!proofread && siteRerender && !samePreview(preview, previewState())) {
        return retried ? outcome('superseded', false) : _engineRerender(options, { retried: true });
      }
      if (proofread && (!samePreview(proofread.preview, previewState()) || (patchPreview && !patchEditedProof(session)))) {
        return outcome('superseded', false);
      }
      activateArticleSession(session, {
        keepPreview: patchPreview,
        preparedImages: reusableImages,
        rerender: true,
        ...(options && options.preserveEditedBody === true ? { preserveEditedBody: true } : {}),
      });
      return outcome('committed', true);
    } catch (err) {
      if (renderCommit.stale()) return outcome('superseded', false);
      console.error('[engine] rerender failed:', err);
      return outcome('failed', false, err);
    }
  }

  function onRulesReady(event) {
    if (event && event.detail && event.detail.failed) return;
    if (_articleInputPending || (_articleSession && _articleSession.input) || _lastRenderInput) {
      _engineRerender({ autofillAuthorCard: true });
    }
  }
  window.addEventListener(EDITOR_EVENTS.rulesReady, onRulesReady);
  function invalidatePendingArticleWork() {
    copySession.resetForNewArticle();
    if (_articlePreparationController) _articlePreparationController.abort();
    _articlePreparationController = null;
    _articleInputPending = false;
    clearQueuedInputRerender();
    _moreArticlesCopyJob = null;
    setChrome({ processing: false });
    setProgress({ visible: false, percent: 0, complete: false });
    resetRetryUploadUI();
  }
  async function switchTemplate(nextTemplate, options = {}) {
    if (!nextTemplate) return false;
    invalidatePendingArticleWork();
    template = nextTemplate;
    applyTemplateShell(template);
    if (options.rerender !== false) await _engineRerender();
    return true;
  }
  async function setFooterVisibilityOverride(next) {
    const normalized = normalizeFooterVisibilityOverride(next);
    window._footerVisibilityOverride = normalized;
    if (!_articleSession) return refreshFooterPreviewFromVisibility();
    _articleSession.footerVisibilityOverride = normalized;
    _articleSession.input = { ...(_articleSession.input || {}), footerVisibilityOverride: normalized };
    _lastRenderInput = _articleSession.input;
    await _engineRerender({ footerVisibilityOverride: normalized });
    return true;
  }
  async function setArticleArtifactOverride(next) {
    const normalized = normalizeArticleArtifactOverride(next);
    window._articleArtifactOverride = normalized;
    if (!_articleSession) return false;
    _articleSession.articleArtifactOverride = normalized;
    _articleSession.input = { ...(_articleSession.input || {}), articleArtifactOverride: normalized };
    _lastRenderInput = _articleSession.input;
    await _engineRerender({ articleArtifactOverride: normalized });
    return true;
  }
  // 作者规则手选覆盖（undefined=自动 / 'none'=通用默认 / '<profile_id>'）。与
  // setArticleArtifactOverride 同款：写会话与全局后走版本门重渲染（红线 #25）。
  async function setArticleFooterProfileOverride(next) {
    const normalized = normalizeArticleFooterProfileOverride(next);
    window._articleFooterProfileOverride = normalized;
    if (!_articleSession) return false;
    _articleSession.articleFooterProfileOverride = normalized;
    _articleSession.input = { ...(_articleSession.input || {}), articleFooterProfileOverride: normalized };
    _lastRenderInput = _articleSession.input;
    await _engineRerender({ articleFooterProfileOverride: normalized });
    return true;
  }
  async function setArticleStrategy(isRepost) {
    const nextIsRepost = !!isRepost;
    const manualStrategy = nextIsRepost ? 'repost' : 'original';
    _isRepost = nextIsRepost;
    if (!_articleSession && !_lastRenderInput) return false;
    if (_articleSession) {
      _articleSession.input = { ...(_articleSession.input || {}), isRepost: nextIsRepost, manualStrategy };
      _lastRenderInput = _articleSession.input;
    } else if (_lastRenderInput) {
      _lastRenderInput = { ..._lastRenderInput, isRepost: nextIsRepost, manualStrategy };
    }
    await _engineRerender();
    return true;
  }
  const setArticleRepost = setArticleStrategy;

  // 只在干净预览建立原文位置。编辑后的同文、同父节点和同序号都不能证明来源。
  const siteProofs = new WeakMap();
  const proofEdits = new WeakSet();
  const proofWrites = new WeakMap();
  let proofObserver;

  function recordProofChanges(records) {
    for (const change of records) {
      const { target, addedNodes, removedNodes, previousSibling, nextSibling } = change;
      if (change.type === 'characterData') {
        proofEdits.add(target);
        continue;
      }
      // 兼容编辑器整段纯文本回写。必须是一次变动中唯一文字节点一换一，
      // 且原文未在输入中改写。选区删除、拆分、行内标签里的同文都不继承。
      if (previousSibling || nextSibling || removedNodes.length !== 1 || addedNodes.length !== 1 ||
          !/^(P|H[1-6])$/.test(target.nodeName) || !target.classList.contains('ed-inline-editing')) continue;
      const old = removedNodes[0], next = addedNodes[0];
      if (old.nodeType === 3 && next.nodeType === 3 && old.data !== next.data && !proofEdits.has(old)) {
        proofWrites.set(old, next);
      }
    }
  }

  // 直接键入替换选区和删除都可能令 Range 坍缩。只在原生撤销确实恢复了
  // 同一节点的输入前原文时复原端点。连续退格按一组保存，重输另起一组。
  const proofNumbers = new WeakMap();
  const proofInputs = new WeakMap();
  function flushProofChanges(event) {
    if (proofObserver) recordProofChanges(proofObserver.takeRecords());
    if (!event) return;
    const block = event.target;
    if (event.inputType !== 'historyUndo') {
      if (event.type !== 'input') proofInputs.delete(block);
      return;
    }
    for (const { node, value, ends } of proofInputs.get(block)?.saved || []) {
      if (!block.contains(node) || node.data !== value) continue;
      for (const [range, start, end] of ends) {
        range.setStart(node, start);
        range.setEnd(node, end);
      }
    }
  }

  function beforeProofInput(event) {
    const block = event.target;
    if (block?.firstChild?.nodeType === 3) proofEdits.add(block.firstChild);
    if (event.inputType === 'historyUndo') return;
    const deleting = event.inputType?.startsWith('delete');
    if (!deleting && event.inputType !== 'insertText' && event.inputType !== 'insertReplacementText') {
      proofInputs.delete(block);
      return;
    }
    if (deleting && proofInputs.get(block)?.deleting) return;
    const saved = [];
    for (const node of textNodes(block)) {
      const ranges = proofNumbers.get(node);
      if (!ranges) continue;
      const ends = ranges.filter(r => r.startContainer === node && r.endContainer === node)
        .map(r => [r, r.startOffset, r.endOffset]);
      saved.push({ node, value: node.data, ends });
    }
    proofInputs.set(block, { deleting, saved });
  }

  function recheckInlineText(event) {
    const proof = siteProofs.get(_articleSession);
    if (!proof) return;
    flushProofChanges(event);
    const positions = proofPositions(proof);
    // 同文手改不入栈。下一次真实编辑只能保存复核后的位置。首个操作就是重输时，
    // 即使正文没有改动标记，也不能按干净原稿整页重排，抹掉已失效的位置。
    if (!proof.history.length && proof.positions.some((part, i) => part && (!positions[i] || positions[i].lost.length))) {
      proof.retyped = true;
    }
    proof.positions = positions;
    proof.rows = manualProofRows(proof);
  }

  function observeSiteProof() {
    const Observer = contentArea.ownerDocument.defaultView?.MutationObserver;
    if (!Observer || proofObserver) return;
    proofObserver = new Observer(recordProofChanges);
    proofObserver.observe(contentArea, { childList: true, characterData: true, subtree: true });
    contentArea.addEventListener('beforeinput', beforeProofInput, true);
    contentArea.addEventListener('paste', beforeProofInput, true);
    contentArea.addEventListener('input', flushProofChanges, true);
    contentArea.addEventListener('focusout', flushProofChanges, true);
    contentArea.addEventListener('fbif:recheck-inline-text', recheckInlineText);
  }

  // 校对提交和历史回放已核对过整组差异。从这次写入后重新跟踪该节点的手改。
  function writeProofText(node, old, nextText) {
    node.replaceData(0, old.length, nextText);
    flushProofChanges();
    proofEdits.delete(node);
  }

  function textNodes(root) {
    const walker = document.createTreeWalker(root, 4);
    const nodes = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
    return nodes;
  }

  // 在原文首字之后和末尾各记一个活边界。句首插入后又拆分节点时，即使首处恰好
  // 与原文一模一样，边界仍会跟着原字移动。末尾正常追加则不会移动边界。
  function proofAnchor(node, length = node.length, lost = []) {
    const span = node.ownerDocument.createRange?.();
    // 缺少可跟随编辑的范围时，仍可预览和复制。手改后的定位按失效处理。
    if (typeof span?.setStart !== 'function' || typeof span.setEnd !== 'function') return null;
    span.setStart(node, Math.min(1, length));
    span.setEnd(node, length);
    // 首尾未动时，中间的金额也可能已被删除再逐字输回。跟踪每个内部数字之后的位置。
    const digits = [];
    const original = node.data.slice(0, length);
    for (const { index: i } of original.matchAll(/[0-9０-９]/g)) {
      if (i === 0 || i === length - 1) continue;
      const range = node.ownerDocument.createRange();
      range.setStart(node, i + 1);
      range.setEnd(node, i + 1);
      digits.push({ range, offset: i + 1 });
    }
    if (/[0-9０-９]/.test(original)) proofNumbers.set(node, [span, ...digits.map(d => d.range)]);
    const parent = node.parentNode;
    const block = node.parentElement.closest('p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption');
    return {
      node, parent, single: parent.childNodes.length === 1, span, digits, lost,
      block, container: block?.parentNode, value: node.data, length,
    };
  }

  function proofNode(anchor) {
    if (!anchor || !contentArea.contains(anchor.parent)) return null;
    const { node, parent, span, block, container, value, length } = anchor;
    if (node.parentNode !== parent) {
      if (!anchor.single || parent.childNodes.length !== 1 || proofEdits.has(node)) return null;
      const next = proofWrites.get(node);
      return next && next.parentNode === parent && !proofEdits.has(next) ? next : null;
    }
    // 整段换序会把 Range 留在原容器。只恢复原段、原节点、原文均未变的端点。
    if (block && block.parentNode === container && block.contains(node) && span.startContainer === container &&
        span.endContainer === container && node.data === value && !proofEdits.has(node)) {
      span.setStart(node, Math.min(1, length));
      span.setEnd(node, length);
      for (const { range, offset } of anchor.digits) {
        range.setStart(node, offset);
        range.setEnd(node, offset);
      }
    }
    return node;
  }

  function proofAmounts(value) {
    return Array.from(value.matchAll(/[0-9０-９]+(?:[.．][0-9０-９]+|[,，][0-9０-９]{3}(?![0-9０-９]))*/g));
  }

  // 本节点仍以原文开头时，数字端点塌缩只让所在金额失效。首尾也是数字时，
  // 对应的端点是 span 本身。节点拆分、整体移位仍交给原有的保守校验。
  function lostProofAmounts(anchor, old) {
    const { span, digits, node, lost } = anchor;
    if (span.startContainer !== node || span.endContainer !== node ||
        span.startOffset > 1 || span.endOffset > old.length) return null;
    const missing = new Set();
    if (span.startOffset !== 1) missing.add(0);
    if (span.endOffset !== old.length) missing.add(old.length - 1);
    for (const { range, offset } of digits) {
      if (range.startContainer !== node) return null;
      if (range.startOffset !== offset) missing.add(offset - 1);
    }
    if (!missing.size) return lost;
    const invalid = new Set(lost);
    for (const amount of proofAmounts(old)) {
      const end = amount.index + amount[0].length;
      if (end === old.length && span.endOffset < amount.index) return null;
      for (let p = amount.index; p < end; p++) if (missing.delete(p)) invalid.add(amount.index);
    }
    return missing.size ? null : [...invalid];
  }

  // 校对卡已在原稿上确定每条建议实际替换的区间。先把这些区间平移到两版
  // 共有的校对结果上，再核对本次改动。单撤沿相反方向映射，行级回放使用行内坐标。
  function mapProofAmounts(patches, source, end, prev, result, oldNodes, newNodes, row = undefined) {
    const tracked = patches.filter(p => p.saved.some(part => part.lost.length));
    if (!tracked.length) return true;
    const before = prev.appliedTextFixes || [], after = result.appliedTextFixes || [];
    const undo = before.length > after.length;
    const base = undo ? after : before, all = undo ? before : after;
    if (base.some(fix => !all.some(item => sameFix(item, fix)))) return false;
    const ranges = sourceFixRanges(source, all)
      .filter(r => row === undefined ? r.row < end : r.row === row)
      // 映射从左向右读，与原稿写入逆序。起点相同时先计入左侧补字。
      .sort((a, b) => a.row - b.row || a.start - b.start || a.originalStart - b.originalStart);
    const raw = (undo ? newNodes : oldNodes).map(n => n.data).join('');
    const gaps = [];
    let shift = 0, cursor = 0, output = '';
    for (const range of ranges) {
      if (base.some(fix => sameFix(fix, range.fix))) {
        shift += range.text.length - (range.end - range.start);
        continue;
      }
      const offset = (row === undefined ? range.offset : 0) + shift;
      const start = offset + range.start;
      if (start < cursor || offset + range.end > raw.length) return false;
      gaps.push({ from: cursor, to: output.length, length: start - cursor });
      output += raw.slice(cursor, start) + range.text;
      cursor = offset + range.end;
    }
    if (output + raw.slice(cursor) !== (undo ? oldNodes : newNodes).map(n => n.data).join('')) return false;
    gaps.push({ from: cursor, to: output.length, length: raw.length - cursor });

    // 只保留完全落在不变区间内、平移后仍在原节点且边界完整的金额。
    let slot = 0, oldStart = 0, newStart = 0;
    for (const patch of tracked) {
      while (slot < patch.i) {
        oldStart += oldNodes[slot].length;
        newStart += newNodes[slot].length;
        slot++;
      }
      const amounts = new Map(proofAmounts(patch.nextText).map(n => [n.index, n[0]]));
      const moved = new Map();
      for (const { index, 0: value } of proofAmounts(patch.old)) {
        for (const { from, to, length } of gaps) {
          const offset = oldStart + index - (undo ? to : from);
          if (offset < 0 || offset + value.length > length) continue;
          const at = (undo ? from : to) + offset - newStart;
          if (amounts.get(at) === value) moved.set(index, at);
        }
      }
      patch.mapped = patch.saved.map(part => part.lost.map(start => moved.get(start)));
      if (patch.mapped.some(row => row.includes(undefined))) return false;
    }
    return true;
  }

  // 同一个段落内也可能有显式换行。回看上一个非空文本节点之前的标签，
  // 避免把上一行的编号拼到下一行的手填价上。不能用 textContent 判断换行。
  function afterProofBreak(node, block) {
    let cursor = node;
    while (cursor && cursor !== block) {
      if (!cursor.previousSibling) {
        cursor = cursor.parentNode;
        continue;
      }
      cursor = cursor.previousSibling;
      while (cursor.lastChild) cursor = cursor.lastChild;
      if (cursor.nodeName === 'BR') return true;
      if (cursor.nodeType === 3 && cursor.data) return false;
    }
    return false;
  }

  // 历史按 innerHTML 保存，相邻文本会合并，空节点会消失。按段拼回行内标签两侧的文字，
  // 但只在原锚点写回，绝不把同文的另一处当作候选。
  function proofLayout(nodes) {
    const slots = new Map();
    let block, row;
    for (const node of nodes) {
      if (node.previousSibling?.nodeType === 3) continue;
      const value = node.wholeText;
      if (!value) continue;
      const parent = node.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,li,td,th,figcaption,blockquote,section,div');
      if (!row || block !== parent || afterProofBreak(node, parent)) {
        block = parent;
        row = { text: '', ranges: [], first: slots.size };
      }
      slots.set(node, { slot: slots.size, value, row, start: row.text.length });
      row.text += value;
    }
    return slots;
  }

  // 标签边界不是金额边界。相邻节点补一个数字也能把手填的 10 拼成 110。
  // 当前稿和每一步历史各用自己的段落快照，先模拟所有改动，再比较手填处的完整数字。
  function preservesProofPrices(frames, text, patches) {
    const edits = new Map(patches.map(patch => [patch.i, patch]));
    return frames.every((frame, step) => {
      const rows = new Map();
      for (const { saved } of patches) {
        const { row, block } = saved[step];
        if (!rows.has(row)) rows.set(row, { block, parts: [] });
      }
      frame.forEach((part, i) => {
        if (part) rows.get(part.row)?.parts.push({ part, i });
      });
      for (const { block, parts } of rows.values()) {
        let before = '', after = '', end = 0;
        const points = [];
        const copy = stop => {
          const gap = block.slice(end, stop);
          // 片段之外的数字是后补的，也不能因相邻校对拼成新数。
          for (const n of gap.matchAll(/[0-9０-９]/g)) points.push([before.length + n.index, after.length + n.index]);
          before += gap;
          after += gap;
        };
        for (const { part, i } of parts.sort((a, b) => a.part.start - b.part.start)) {
          if (part.start < end || !block.startsWith(part.old, part.start)) return false;
          copy(part.start);
          const edit = edits.get(i);
          const mapped = edit?.mapped?.[step] || part.lost;
          part.lost.forEach((index, j) => points.push([before.length + index, after.length + mapped[j]]));
          before += text[i];
          after += edit ? edit.nextText : text[i];
          end = part.start + part.old.length;
        }
        copy(block.length);
        if (!points.length) continue;
        const left = proofAmounts(before), right = proofAmounts(after);
        let a = 0, b = 0;
        for (const [old, next] of points.sort((x, y) => x[0] - y[0])) {
          while (left[a] && left[a].index + left[a][0].length <= old) a++;
          while (right[b] && right[b].index + right[b][0].length <= next) b++;
          if (!left[a] || !right[b] || left[a].index > old || right[b].index > next ||
              left[a][0] !== right[b][0] || old - left[a].index !== next - right[b].index) return false;
        }
      }
      return true;
    });
  }

  function matchesProof(part) {
    const { row, range, old, start } = part;
    if (range.start === 0 && range.end === row.text.length) return true;
    // 原有链接等位置本来就可能同文。只要有一次命中跨出可确认的原文，就不能判定手写处。
    for (let at = row.text.indexOf(old); at >= 0; at = row.text.indexOf(old, at + 1)) {
      if (!row.ranges.some(r => r.start <= at && at + old.length <= r.end)) return false;
    }
    // 原数和手写数字可能隔着标签，也可能通过小数点或千分位连成新数。
    if (!/[0-9０-９]/.test(old)) return true;
    if (!row.numbers) row.numbers = proofAmounts(row.text);
    return !row.numbers.some(number => {
      const end = number.index + number[0].length;
      return number.index < start + old.length && end > start && (number.index < range.start || end > range.end);
    });
  }

  // 首字后的端点和末端须仍夹住原字。换版后可以在原文前补字，原节点内的同文不能冒充它。
  function proofTextStart(anchor, node, old) {
    if (node !== anchor.node) return node.data.indexOf(old);
    const { span } = anchor;
    const start = span.startOffset - 1;
    return start >= 0 && span.startContainer === node && span.endContainer === node &&
      span.endOffset === start + old.length && node.data.startsWith(old, start) ? start : -1;
  }

  function proofPositions(proof, nodes = textNodes(contentArea)) {
    const slots = proofLayout(nodes);
    const parts = proof.anchors.map((anchor, i) => {
      const node = proofNode(anchor);
      const part = slots.get(node);
      const old = proof.text[i];
      if (!part || !old || !node.data.startsWith(old)) return null;
      if (node === anchor.node) {
        part.lost = lostProofAmounts(anchor, old);
        if (!part.lost) return null;
      } else {
        // 原来的单文本父元素由 textContent 整体重建。重新跟踪前缀，不能把后补也算进原文。
        part.lost = anchor.lost;
        proof.anchors[i] = proofAnchor(node, old.length, part.lost);
      }
      part.old = old;
      part.index = i;
      return part;
    });
    // 只有在原稿和当前段落中都相连，才算连续原文。新添的字不属于这些区间。
    for (const { row, start, old, index } of slots.values()) {
      if (!old) continue;
      const last = row.ranges[row.ranges.length - 1];
      if (last && last.end === start && last.index + 1 === index) {
        last.end += old.length;
        last.index = index;
      } else {
        row.ranges.push({ start, end: start + old.length, index });
      }
      parts[index].range = row.ranges[row.ranges.length - 1];
    }
    return parts.map(part => {
      if (!part || !matchesProof(part)) return null;
      const { slot, value, old, start, row } = part;
      return { slot, value, old, start, row: row.first, block: row.text, lost: part.lost };
    });
  }

  function bindSiteProof(session) {
    observeSiteProof();
    const nodes = textNodes(contentArea);
    const lost = new Set(session.result?.lostProofRows);
    const rows = bindProofRows([], lost, session.result?.proofOrder);
    const valid = new Map();
    // 旧草稿只有失效行号，不能从所见同文反推哪些节点仍有效。
    for (const i of lost) {
      const row = contentArea.children[i];
      const parts = session.result.proofParts?.[i];
      const live = checkedProofNodes(row, parts);
      if (!live) continue;
      rows.get(row).parts = parts;
      live.forEach((node, j) => { if (usableProofPart(parts[j])) valid.set(node, parts[j]); });
    }
    const text = nodes.map(node => node.data.slice(0, valid.get(node)?.length));
    const anchors = nodes.map((node, j) => rows.get(proofRow(node))?.lost && !valid.has(node)
      ? null : proofAnchor(node, text[j].length, valid.get(node)?.lost));
    const proof = { rows, anchors, text, history: [], retyped: lost.size > 0 };
    proof.positions = proofPositions(proof, nodes);
    siteProofs.set(session, proof);
  }

  function proofFragment(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    return tpl.content;
  }

  // 新旧列表分别由内核在同一份原文上排好，只把差异写进仍可核对的原位置。
  // 不在手改稿里重新搜索同词。全批校验成功后才写入，任何一处失效都不提交。
  function patchEditedProof(next) {
    const proof = siteProofs.get(_articleSession);
    const prev = proofResult(_articleSession);
    const result = next.result;
    if (!proof || !prev?.lines || _articleSession.title !== next.title) return false;
    const source = prev.sourceLines || prev.lines;
    const target = result.sourceLines || result.lines;
    if (source.length !== target.length || source.some((line, i) => !sameLine(line, target[i]))) return false;
    if ((result.appliedTextFixes || []).length !== next.input.textFixes.length) return false;
    const end = !next.bodyOnly && Number.isInteger(result.siteFooterLineStart) ? result.siteFooterLineStart : source.length;
    if (prev.lines.slice(end).some((line, i) => !sameLine(line, result.lines[end + i]))) return false;
    const oldNodes = textNodes(proofFragment(prev.lines.slice(0, end).join('\n')));
    const newNodes = textNodes(proofFragment(result.lines.slice(0, end).join('\n')));
    if (oldNodes.length !== newNodes.length) return false;
    const positions = proofPositions(proof);
    const frames = [positions, ...proof.history.map(step => step.positions)];
    const patches = [];
    for (let i = 0; i < oldNodes.length; i++) {
      const old = oldNodes[i].data;
      const nextText = newNodes[i].data;
      if (old === nextText) continue;
      const node = proofNode(proof.anchors[i]);
      // 提交前确认每一步都能恢复该处，不能到 Ctrl+Z 消费历史时才发现位置有歧义。
      if (!node || proof.text[i] !== old || !positions[i] || !node.data.startsWith(old)) return false;
      const saved = frames.map(step => step[i]);
      if (saved.some(part => !part)) return false;
      patches.push({ i, node, old, nextText, saved });
    }
    if (!patches.length || !mapProofAmounts(patches, source, end, prev, result, oldNodes, newNodes)) return false;
    if (!preservesProofPrices(frames, proof.text, patches)) return false;
    for (const { i, node, old, nextText, saved, mapped } of patches) {
      writeProofText(node, old, nextText);
      proof.text[i] = nextText;
      // 快照保留各自失效的金额，坐标随当前校对平移。整撤时不再按字面重新配对。
      if (mapped) saved.forEach((part, j) => { part.lost = mapped[j]; });
      proof.anchors[i] = proofAnchor(node, nextText.length, saved[0].lost);
    }
    proof.positions = proofPositions(proof);
    proof.rows = manualProofRows(proof);
    // 撤掉最后一条校对后，旧手改快照仍需要这份底稿来还原当时的校对位置。
    if (!result.sourceLines) {
      result.sourceLines = source;
      result.sourceTitle = prev.sourceTitle ?? prev.title ?? next.title;
      result.appliedTextFixes = [];
    }
    siteProofs.set(next, proof);
    return true;
  }

  // 同一张图有两种写法：导入时预览换成了图片数据，重排出来的可能还是原地址。
  // 认是不是同一份稿子要按图认，只差写法不算改过正文，也不算原稿变了。
  function byImage(html) {
    return String(html || '').replace(/\bsrc=(["'])([^"']+)\1/g, (_, q, src) => {
      const key = uploadedImageMapKey(src);
      return `src=${q}${_lazyImageOriginMap.get(key) || key}${q}`;
    });
  }

  function sameLine(a, b) {
    return a === b || byImage(a) === byImage(b);
  }

  // 预览正文还是不是排出来的这份，没有手改过。
  function previewUnedited(articleHtml) {
    const shown = contentArea.innerHTML.split('<!--fbif-preview-footer-->')[0];
    return [String, byImage].some(normalize => {
      const [clean, body] = [articleHtml, shown].map(html => {
        const part = proofFragment(normalize(html));
        stripTransientEditorArtifacts(part);
        return part;
      });
      return clean.isEqualNode(body);
    });
  }

  // 等重排时配图刚加载完、定位高亮到时消失，都只动临时标记，不算改过正文。
  // 点进段落准备打字仍算，这时换掉整页会丢光标。
  function previewState() {
    return { html: contentArea.innerHTML, editing: contentArea.querySelector('.ed-inline-editing') };
  }

  function samePreview(before, now) {
    if (!before || before.editing !== now.editing) return false;
    if (before.html === now.html) return true;
    const [a, b] = [before, now].map(({ html }) => {
      const copy = proofFragment(html);
      stripTransientEditorArtifacts(copy);
      return copy;
    });
    return a.isEqualNode(b);
  }

  // 收到 edit 时 DOM 已改动，入栈的是上一次提交后的位置，与轻编辑的修改前快照对应。
  function syncSiteProofHistory(action) {
    const proof = siteProofs.get(_articleSession);
    if (!proof) return true;
    if (action === 'edit') {
      flushProofChanges();
      proof.history.push({ positions: proof.positions, rows: [...proof.rows.values()] });
      if (proof.history.length > 30) proof.history.shift();
      proof.positions = proofPositions(proof);
      proof.rows = manualProofRows(proof);
      return true;
    }
    if (_articleSession.originalInput?.articleId === _articleSession.articleId) {
      // 换版后快照属于旧版，已由 captureManualUndo 对齐，不能再按新版下标改写。
      proof.history.pop();
      proof.restored = previewState();
      return true;
    }
    const entry = proof.history[proof.history.length - 1];
    if (!entry) return false;
    const step = entry.positions;
    const nodes = textNodes(contentArea);
    const slots = proofLayout(nodes);
    const restored = step.map(saved => {
      const node = saved && nodes[saved.slot];
      const part = slots.get(node);
      return part && node.data === saved.value && part.start === saved.start && part.row.text === saved.block
        ? node : null;
    });
    // 只校验这一步与当前校对选择不同的位置。旁段手写不参与，也不在别处重找同词。
    const patches = [];
    for (let i = 0; i < step.length; i++) {
      if (!step[i] || step[i].old === proof.text[i]) continue;
      if (!restored[i]) return false;
      patches.push({ node: restored[i], old: step[i].old, nextText: proof.text[i] });
    }
    for (const { node, old, nextText } of patches) writeProofText(node, old, nextText);
    proof.history.pop();
    proof.anchors = restored.map((node, i) => node && proofAnchor(node, proof.text[i].length, step[i].lost));
    proof.positions = proofPositions(proof, nodes);
    proof.rows = manualProofRows(proof, bindProofRows(entry.rows));
    return true;
  }

  // 校对里改正、撤销：这篇要改的几处整份换掉，走版本门重排（红线 #25）。新导入的文章没有这份，自然清空。
  async function setTextFixes(fixes, options) {
    if (!_articleSession) return false;
    const textFixes = (Array.isArray(fixes) ? fixes : [])
      .map(fix => ({ wrong: String(fix.wrong || ''), correct: String(fix.correct || ''), evidence: String(fix.evidence || '') }));
    if (options && copiesToFoodTalksCms()) {
      if (_articleInputPending) return false;
      if (!options.bodyEdited && !samePreview(siteProofs.get(_articleSession)?.restored, previewState()) &&
          !previewUnedited(_articleSession.articleHtml)) return false;
      // 到版本门提交时才换列表，等待重排期间的打字也不能被覆盖。
      const edited = options.bodyEdited || !!siteProofs.get(_articleSession)?.retyped;
      const proofread = { input: { ..._articleSession.input, textFixes }, edited, preview: previewState() };
      return (await _engineRerender({ proofread })) === true;
    }
    _articleSession.input = { ...(_articleSession.input || {}), textFixes };
    _lastRenderInput = _articleSession.input;
    return (await _engineRerender()) === true;
  }
  async function handleFile(file, opts) {
    const importProgress = opts && opts.importProgress;
    const hasImportProgress = !!(
      importProgress
      && typeof importProgress.updatePhase === 'function'
      && typeof importProgress.completePhase === 'function'
    );
    copySession.resetForNewArticle();
    if (_articlePreparationController) _articlePreparationController.abort();
    const preparationController = typeof AbortController === 'function' ? new AbortController() : null;
    _articlePreparationController = preparationController;
    const externalSignal = opts && opts.signal;
    let externallyAborted = !!externalSignal?.aborted;
    const abortFromExternalIntent = () => {
      externallyAborted = true;
      preparationController?.abort();
    };
    externalSignal?.addEventListener?.('abort', abortFromExternalIntent, { once: true });
    if (externallyAborted) preparationController?.abort();
    clearQueuedInputRerender();
    const capturedInputCommit = articleInputGate.capture();
    // The Feishu chooser owns an outer latest-wins generation. Its signal and
    // stale callback must participate in every engine commit check, otherwise a
    // canceled @ import could still replace the preview after handoff.
    const inputCommit = {
      stale: () => (
        externallyAborted
        || !!opts?.isStale?.()
        || capturedInputCommit.stale()
      ),
    };
    _articleInputPending = true;
    // Repost flag 局部捕获：footer 选预设全程用此局部，绝不在 await 之后回读模块级 _isRepost
    // （并发导入交错会污染全局；codex re-review）。全局仍同步设置，供快照/renderBottomFooter 兜底。
    const isRepost = !!(opts && opts.isRepost);
    _isRepost = isRepost;
    _convLog.length = 0;
    dispatchArticleEvent(EDITOR_EVENTS.inputStarted, {
      source: 'file',
      origin: opts && opts.source || '',
      file: file && file.name || '',
      isRepost,
    });
    logConv('info', '开始转化', { file: file.name, size: (file.size / 1024).toFixed(1) + 'KB' });
    clearError();
    setChrome({ processing: true });
    if (!hasImportProgress) {
      // 本地上传的进度权重按真实耗时分配：解析很快，图片准备才是大头。
      // 先前解析阶段直接冲到 97%，把主要等待压进最后 1.5%，导致出现
      // 「1/13 图 → 98%」这种自相矛盾的读数。
      const legacyPercent = opts && opts.source === 'feishu-doc-import' ? 20 : 8;
      setProgress({ visible: true, percent: legacyPercent, text: '正在解析...', complete: false });
    }
    const superseded = () => {
      importProgress?.cancel?.('superseded');
      return false;
    };
    // 本地上传的图片准备进度：把真实 done/total 写进进度条，进度只前进、不倒退。
    // 图片准备（回填 40→75%）与像素确认（解码 75→95%）是导入的主要耗时，
    // 因此占进度条的主段；文案里的 done/total 与这里的百分比必须互相自洽。
    const LOCAL_PHASE_RANGE = { materialize: [40, 75], decode: [75, 95] };
    const reportLocalPreparationProgress = (text, done, total, phase = 'materialize') => {
      setProgress({ text });
      if (!(total > 0)) return;
      const [from, to] = LOCAL_PHASE_RANGE[phase] || LOCAL_PHASE_RANGE.materialize;
      setShellProgress(from + (Math.min(done, total) / total) * (to - from));
    };
    let preparedPreview = null;
    let stagedUploadedImageMap = null;
    let stagedLazyOriginMap = null;
    try {
      const t0 = performance.now();

      file = await normalizeToDocx(file, (pct, msg) => {
        if (inputCommit.stale()) return;
        if (!hasImportProgress) {
          setProgress({ text: msg });
          // .doc→.docx 转换自带 0–100 的进度，映射进总进度的 8→30 段，
          // 不能直传，否则转换一结束进度条就冲到满格再退回去。
          setShellProgress(8 + Math.max(0, Math.min(100, Number(pct) || 0)) * 0.22);
        }
      });
      if (inputCommit.stale()) return superseded();
      importProgress?.updatePhase?.('rules', 0, 1, { status: '正在确认排版规则…' });
      await waitForActiveRuleConfigReady('single-upload');
      if (inputCommit.stale()) return superseded();
      importProgress?.completePhase?.('rules', { status: '排版规则已确认' });
      if (!hasImportProgress) {
        setProgress({ percent: 35, text: '正在解析...' });
      } else {
        importProgress.updatePhase('parse', 0, 6, { status: '正在打开 Word 文档…' });
      }

      const input = await parseFileToArticleInput(file, isRepost, opts);
      if (inputCommit.stale()) return superseded();
      importProgress?.completePhase?.('parse', { status: 'Word 正文解析完成' });
      importProgress?.updatePhase?.('render', 0, 1, { status: '正在生成排版结构…' });
      const result = await renderArticleInput(input);
      if (inputCommit.stale()) return superseded();
      importProgress?.completePhase?.('render', { status: '排版结构已生成' });
      const articleHtml = result.lines.join('\n');
      const isFeishuDocument = opts && opts.source === 'feishu-doc-import';
      // 服务端剥图的 DOCX（飞书导出未走 OSS 镜像时、以及 .doc→docx 转换）正文里是
      // /api/doc-cache/* 占位。这类正文若直接进 DOM，浏览器会边下边画：先空洞、再
      // 半张图。必须先把占位回填成位图、在离屏 staging 里解码完，才整帧上屏。
      const hasDeferredPreviewImages = /\/api\/doc-cache\//.test(articleHtml);
      const needsAtomicPreview = isFeishuDocument || hasDeferredPreviewImages;
      let preparedClipboardArtifact = null;
      let requiresWechatTransfer = false;
      const preparedImagesPromise = input.kind === 'docx' && !needsAtomicPreview
        ? preloadLocalPreviewImages(input.payload && input.payload.imgCache, { articleHtml })
        : Promise.resolve(new Map());
      if (input.kind === 'docx') {
        logConv('info', 'DOCX解析完成', { paragraphs: result.lines.length, images: result.imgN });
        if (!hasImportProgress) {
          setProgress({ percent: 40, text: '正在准备图片...' });
        }
      } else if (input.kind === 'md') {
        logConv('info', 'Markdown解析完成', { paragraphs: result.lines.length, images: result.imgN });
      }

      // New input discards the prior article's per-article edits and restores
      // this rule's recommendation list.
      importProgress?.updatePhase?.('session', 0, 1, { status: '正在组装文章与底部模块…' });
      const session = await buildArticleSession(input, result, {
        resetArticleArtifacts: true,
        startedAt: t0,
        autofillAuthorCard: true,
        commitGate: inputCommit,
      });
      if (!session || inputCommit.stale()) return superseded();
      importProgress?.completePhase?.('session', { status: '文章结构已组装' });
      let preparedImages = await preparedImagesPromise;
      if (inputCommit.stale()) return superseded();
      if (needsAtomicPreview) {
        importProgress?.updatePhase?.('theme', 0, 1, { status: '正在准备立即复制所需样式…' });
        await loadThemeCSS();
        if (inputCommit.stale()) return superseded();
        importProgress?.completePhase?.('theme', { status: '复制样式已准备' });
        const ready = await prepareFeishuArticlePreview(session.articleHtml, {
          footerHtml: session.footerCopy,
          previewFooterHtml: isFooterEnabledForSession(session) ? session.footerHtml : '',
          materialize: materializeLazyImages,
          isStale: () => inputCommit.stale(),
          signal: preparationController && preparationController.signal,
          onProgress({ phase, done, total }) {
            if (inputCommit.stale()) return;
            const status = phase === 'materialize'
              ? '正在准备正文图片'
              : '正在准备右侧排版';
            const text = total > 0 ? `${status} ${done}/${total}…` : `${status}…`;
            importProgress?.updatePhase?.(phase, done, total, { status: text });
            // 本地上传没有飞书那套加权 tracker，但真实完成数同样要报给用户，
            // 不能在这里干等着只显示一句「正在准备图片...」。
            if (!hasImportProgress) reportLocalPreparationProgress(text, done, total);
          },
        });
        if (ready.stale || inputCommit.stale()) return superseded();
        session.articleHtml = ready.articleHtml;
        session.footerHtml = ready.previewFooterHtml;
        session.articleCopy = stripPreviewMarkers(ready.articleHtml);
        session.footerCopy = ready.footerCopy;
        // Create the final image nodes while they are already connected to an
        // invisible staging root. This gives Chromium one real request per
        // occurrence and keeps the previous article visible throughout.
        session.articleHtml = normalizeRich(session.articleHtml);
        session.footerHtml = normalizeRich(session.footerHtml);
        preparedPreview = prepareConnectedPreviewContent(
          session.articleHtml,
          isFooterEnabledForSession(session) ? session.footerHtml : '',
        );
        preparedImages = indexPreparedPreviewImages(preparedPreview);
        importProgress?.completePhase?.('materialize', { status: '正文图片已准备' });
        const stagedImageRefs = preparedPreview.images
          .map(image => image.getAttribute('src') || '')
          .filter(Boolean);
        const stagedDecode = await refreshLocalPreviewImages(preparedImages, {
          concurrency: 6,
          refs: stagedImageRefs,
          report: true,
          signal: preparationController && preparationController.signal,
          onProgress(done, total) {
            if (inputCommit.stale()) return;
            const text = total > 0
              ? `正在确认图片像素 ${done}/${total}…`
              : '正在确认图片像素…';
            importProgress?.updatePhase?.('decode', done, total, { status: text });
            if (!hasImportProgress) reportLocalPreparationProgress(text, done, total, 'decode');
          },
        });
        if (inputCommit.stale()) return superseded();
        if (stagedDecode.failedSrcs.length > 0) {
          throw new Error(`飞书文档有 ${stagedDecode.failedSrcs.length} 张图片无法显示，已保留当前预览，请重试`);
        }
        preparedImages = stagedDecode.images;
        const stagedValidation = validatePreparedPreview(preparedPreview);
        if (stagedValidation.ready !== stagedValidation.total) {
          throw new Error(`飞书文档有 ${stagedValidation.total - stagedValidation.ready} 张图片尚未准备完成，已保留当前预览，请重试`);
        }
        importProgress?.completePhase?.('decode', { status: '显示图片像素已确认' });
        if (ready.replacements.size > 0 && session.input?.payload?.imgCache) {
          const imgCache = Object.fromEntries(
            Object.entries(session.input.payload.imgCache).map(([key, value]) => [
              key,
              ready.replacements.get(value) || value,
            ]),
          );
          session.input = {
            ...session.input,
            payload: { ...session.input.payload, imgCache },
          };
        }
        importProgress?.updatePhase?.('copy-transfer', 0, 0, {
          status: '正在准备可立即复制的图片版本…',
        });
        // 复制层同步准备只给飞书导入：它导入后往往立刻复制进公众号后台。
        // .doc 转换走后台 _uploadPromise 回填 + 复制按钮挡回（规则 9），
        // 不在导入时同步等上传，避免把 .doc 导入拖慢。
        const transferMmbiz = !!template.transferMmbiz;
        requiresWechatTransfer = transferMmbiz;
        const needsCopyTransfer = isFeishuDocument && !(window._skipUpload && input.sourceIsDocx && !transferMmbiz);
        if (copiesToFoodTalksCms() && ready.replacements.size > 0) stagedLazyOriginMap = new Map(ready.replacements);
        if (needsCopyTransfer) {
          const copyReady = await uploadNonCdnImages(session.articleCopy, session.footerCopy, {
            transferMmbiz,
            signal: preparationController && preparationController.signal,
            onProgress(done, total) {
              if (inputCommit.stale()) return;
              importProgress?.updatePhase?.('copy-transfer', done, total, {
                status: total > 0
                  ? `正在准备可立即复制的图片版本 ${done}/${total}…`
                  : '正在准备可立即复制的图片版本…',
              });
            },
            onLog(...args) {
              if (!inputCommit.stale()) logConv(...args);
            },
          });
          if (inputCommit.stale()) return superseded();
          if (copyReady.failed > 0) {
            // 公众号允许 bitmap data: 作为立即可复制的安全降级；OSS 增强失败
            // 不能反过来阻断导入。网站残留 mmbiz、blob/本地引用等不安全形态
            // 会由 prepareClipboardArtifact 的最终产物检查统一 fail closed。
            logConv('warn', '部分图片未完成可选 CDN 增强，继续做最终复制安全校验', {
              failed: copyReady.failed,
              transferMmbiz,
            });
          }
          if (copiesToFoodTalksCms() && copyReady.replacements) {
            const nextMap = new Map();
            for (const [from, to] of copyReady.replacements.entries()) {
              nextMap.set(from, to);
            }
            if (ready.replacements) {
              for (const [origSrc, dataUrl] of ready.replacements.entries()) {
                if (copyReady.replacements.has(dataUrl)) {
                  nextMap.set(origSrc, copyReady.replacements.get(dataUrl));
                }
              }
            }
            if (nextMap.size > 0) stagedUploadedImageMap = nextMap;
          }
          if (copiesToFoodTalksCms() && copyReady.materializedReplacements?.size > 0) {
            stagedLazyOriginMap = new Map([...(stagedLazyOriginMap || []), ...copyReady.materializedReplacements]);
          }
          session.articleCopy = copyReady.articleCopy;
          session.footerCopy = copyReady.footerCopy;
        }
        // 网站渠道 .doc 转换未做同步上传时仍留有 data: 位图，不得标 copyPrepared=true，
        // 必须交给 showPreview 后台上传并在上传中/失败时拦截复制。
        session.copyPrepared = needsCopyTransfer || !requiresWechatTransfer;
        importProgress?.completePhase?.('copy-transfer', { status: '可立即复制的图片版本已准备' });
        session.articleCopy = normalizeRich(session.articleCopy);
        session.footerCopy = normalizeRich(session.footerCopy);

        const finalizedPreview = await finalizeFeishuArticlePreview({
          ...ready,
          articleHtml: session.articleHtml,
          previewFooterHtml: session.footerHtml,
          footerCopy: session.footerCopy,
          preparedImages,
        }, {
          refresh: refreshLocalPreviewImages,
          isStale: () => inputCommit.stale(),
          signal: preparationController && preparationController.signal,
          onProgress({ done, total }) {
            if (inputCommit.stale()) return;
            importProgress?.updatePhase?.('refresh', done, total, {
              status: total > 0
                ? `正在做显示前的最后图片校验 ${done}/${total}…`
                : '正在做显示前的最后图片校验…',
            });
          }
        });
        if (finalizedPreview.stale || inputCommit.stale()) return superseded();
        preparedImages = finalizedPreview.preparedImages;
        importProgress?.completePhase?.('refresh', { status: '全部显示图片最终校验完成' });

        const previewValidation = validatePreparedPreview(preparedPreview);
        if (previewValidation.ready !== previewValidation.total) {
          throw new Error(`仍有 ${previewValidation.total - previewValidation.ready} 张图片尚未显示，已保留当前预览，请重试`);
        }
        if (session.copyPrepared) {
          preparedClipboardArtifact = await prepareClipboardArtifact(
            session.articleCopy,
            session.footerCopy,
            {
              includeFooter: isFooterEnabledForSession(session),
              requiresWechatTransfer,
              signal: preparationController && preparationController.signal,
            },
          );
        }
        if (inputCommit.stale()) return superseded();
      } else {
        await refreshLocalPreviewImages(preparedImages);
      }
      if (inputCommit.stale()) return superseded();
      const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
      session.stats = formatRenderStats(result, elapsed);
      logConv('info', '排版完成', { elapsed: elapsed + 's', headings: result.headingN });

      // 排好了就放开导入卡，下一篇可以接着拖、接着贴。
      setChrome({ processing: false });
      const activationDelayMs = Number.isFinite(Number(opts && opts.activationDelayMs))
        ? Math.max(0, Number(opts.activationDelayMs))
        : 0;
      const activate = () => {
        if (inputCommit.stale()) return;
        _articleInputPending = false;
        const uploadedImageMap = stagedUploadedImageMap;
        const lazyImageOriginMap = stagedLazyOriginMap;
        stagedUploadedImageMap = null;
        stagedLazyOriginMap = null;
        activateArticleSession(session, {
          preparedImages,
          preparedPreview,
          preparedClipboardArtifact,
          keepProgressVisible: hasImportProgress,
          copyPrepared: !!session.copyPrepared,
          articleCopy: session.articleCopy,
          requiresWechatTransfer,
          uploadedImageMap,
          lazyImageOriginMap,
        });
      };
      if (hasImportProgress) {
        activate();
        if (inputCommit.stale()) return superseded();
        const sourceArtifact = _articleCopy + '\n' + (isFooterEnabledForCurrentArticle() ? _footerCopy : '');
        if (!matchingPreparedClipboardArtifact(sourceArtifact)) {
          throw new Error('复制内容尚未完成最终确认，已停止完成进度，请重试');
        }
        importProgress.completePhase('preview-commit', { status: '右侧排版已显示' });
        importProgress.completePhase('copy-commit', { status: '复制内容已准备' });
        if (!importProgress.commit({ status: '排版完成，可以立即复制' })) {
          throw new Error('总进度校验未通过，请重试');
        }
        const committedTracker = importProgress;
        setTimeout(() => {
          if (committedTracker.snapshot?.().committed && chrome().progress.percent === 100) {
            setProgress({ visible: false });
          }
        }, 700);
      } else {
        setProgress({ percent: 100, text: '排版完成!', complete: true });
        if (activationDelayMs > 0) setTimeout(activate, activationDelayMs);
        else activate();
      }
      return true;
    } catch (err) {
      if (inputCommit.stale()) return false;
      importProgress?.cancel?.('failed');
      _articleInputPending = false;
      logConv('error', '排版失败', { error: err.message });
      setChrome({ processing: false });
      setProgress({ visible: false });
      showError('排版失败: ' + sanitizeErrMsg(err.message));
      dispatchArticleEvent(EDITOR_EVENTS.inputFailed, { source: 'file', error: sanitizeErrMsg(err.message) });
      flushRerenderAfterInput();
      return false;
    } finally {
      stagedUploadedImageMap = null;
      stagedLazyOriginMap = null;
      discardPreparedPreviewContent(preparedPreview);
      externalSignal?.removeEventListener?.('abort', abortFromExternalIntent);
      const stillOwnsPreparation = _articlePreparationController === preparationController;
      if (stillOwnsPreparation && inputCommit.stale()) {
        _articleInputPending = false;
        setChrome({ processing: false });
        flushRerenderAfterInput();
      }
      if (stillOwnsPreparation) {
        _articlePreparationController = null;
      }
    }
  }

  // Dual-layer rendering:
  //   Display layer (_articleHtml) — CSS classes, rendered by browser via <link> to wx-theme.css
  //   Copy layer (_articleCopy)   — classes inlined to style="" via css-inline.js, images on CDN
  let _articleHtml = '';
  let _articleCopy = '';
  let _footerHtml = '';
  let _footerCopy = '';
  let _uploadPromise = null;
  let _uploadDone = false;
  let _failedSrcs = [];
  let _uploadedImageMap = new Map();
  let _lazyImageOriginMap = new Map();
  let _copyFlashBase = null;
  let _lastCopyAt = 0;
  let _copyingCount = 0;
  let _clipboardWriteChain = Promise.resolve();
  let _sourceIsDocx = false;
  let _articleBodyOnly = false;
  let _copyRequiresWechatImageTransfer = false;
  let _moreArticlesCopyJob = null;
  // 复制层竞态守卫（架构体检 S2：旧 _footerCopyGen/_moreArticlesCopySeq 两个裸计数器
  // 收敛为版本门，语义不变——footerCopyGate = _footerCopy 写权版本（慢速旧上传只有在
  // 版本未变时才允许回写）；moreArticlesGate = 更多文章合成任务版本。契约与「文章级
  // 重置必须全部作废」由 copy-session.js + tests/copy-session.test.mjs 守护）。
  const copySession = createCopySession();
  const {
    articleInputGate,
    renderCommitGate,
    articleResultGate,
    footerCopyGate,
    moreArticlesGate,
    moreArticlesPreviewGate,
    copyActionGate,
    retryGate,
  } = copySession;
  let _articleInputPending = false;
  let _articlePreparationController = null;
  let _rerenderAfterInput = false;
  let _rerenderAfterInputOptions = null;
  let _lastCopiedHtml = '';
  // 复制要的样式表读不到时报错、这次不复制（见 css-inline.js），返回空。
  async function themeCSSForCopy() {
    try {
      return await loadThemeCSS();
    } catch (error) {
      _lastCopiedHtml = '';
      showError(error.message);
      return '';
    }
  }
  let _copyArtifactUnavailableReason = '';
  let _preparedClipboardArtifact = null;

  function decodeBasicHtmlEntities(value) {
    return String(value || '')
      .replace(/&amp;/g, '&')
      .replace(/&#38;/g, '&')
      .replace(/&#x26;/gi, '&');
  }

  function encodeBasicHtmlAmp(value) {
    return decodeBasicHtmlEntities(value).replace(/&/g, '&amp;');
  }

  // data: 位图用紧凑双哈希指纹作映射键，既避免把几百 KB base64 写进 sessionStorage 顶爆 4MB 降级线，
  // 又能在飞书同步导入或恢复草稿后精确把预览 DOM 里的 data: 图替换成已上传的 OSS 地址。
  function dataImageMapKey(src) {
    const value = String(src || '');
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= code + (i & 0xff);
      h2 = Math.imul(h2, 0x01000193) >>> 0;
    }
    return `data-fp:${value.length}:${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
  }

  function uploadedImageMapKey(src) {
    const raw = String(src || '').trim();
    if (!raw) return '';
    if (/^data:/i.test(raw)) return dataImageMapKey(raw);
    return decodeBasicHtmlEntities(raw);
  }

  function isSafeUploadedTargetUrl(url) {
    const s = decodeBasicHtmlEntities(String(url || '').trim());
    return /^https?:\/\//i.test(s) && !isMmbizUrl(s) && !isUnsafeCopyImageRef(s, 'src', true);
  }

  function recordLazyImageOrigins(materializedReplacements) {
    // 公众号渠道物理隔离：不记录也不持久化来源指纹映射。
    if (!copiesToFoodTalksCms() || !materializedReplacements) return;
    const entries = materializedReplacements instanceof Map
      ? Array.from(materializedReplacements.entries())
      : (typeof materializedReplacements === 'object' ? Object.entries(materializedReplacements) : []);
    for (const [rawOrig, rawTarget] of entries) {
      const origKey = uploadedImageMapKey(rawOrig);
      const targetStr = String(rawTarget || '').trim();
      if (!origKey || !targetStr || origKey.startsWith('data-fp:')) continue;
      const dataKey = targetStr.startsWith('data-fp:')
        ? targetStr
        : (/^data:/i.test(targetStr) ? dataImageMapKey(targetStr) : '');
      if (!dataKey || origKey === dataKey) continue;
      _lazyImageOriginMap.set(origKey, dataKey);
      if (_uploadedImageMap.has(dataKey)) {
        _uploadedImageMap.set(origKey, _uploadedImageMap.get(dataKey));
      }
    }
  }

  function mergeUploadedImageMap(replacements) {
    // 公众号渠道物理隔离：不记录也不持久化 uploaded_image_map。
    if (!copiesToFoodTalksCms() || !replacements) return;
    const entries = replacements instanceof Map
      ? Array.from(replacements.entries())
      : (typeof replacements === 'object' ? Object.entries(replacements) : []);
    if (!entries.length) return;
    const incoming = new Map();
    for (const [k, v] of entries) {
      const from = uploadedImageMapKey(k);
      const to = decodeBasicHtmlEntities(String(v || '').trim());
      if (!from || !to || from === to || !isSafeUploadedTargetUrl(to)) continue;
      incoming.set(from, to);
      _uploadedImageMap.set(from, to);
    }
    if (!incoming.size) return;
    for (const [existingFrom, existingTo] of Array.from(_uploadedImageMap.entries())) {
      const nextKey = uploadedImageMapKey(existingTo);
      if (nextKey && incoming.has(nextKey)) {
        _uploadedImageMap.set(existingFrom, incoming.get(nextKey));
      }
    }
    // 首轮失败后通过重试上传或刷新续传才拿到 data-fp -> OSS 时，同步补齐原 blob/本地素材键，
    // 防止预览 DOM 仍挂原 src 导致轻编辑复制误拦。
    for (const [origKey, dataKey] of _lazyImageOriginMap.entries()) {
      if (_uploadedImageMap.has(dataKey)) {
        _uploadedImageMap.set(origKey, _uploadedImageMap.get(dataKey));
      }
    }
  }

  function lookupUploadedImageUrl(src, map = _uploadedImageMap) {
    if (!map || !map.size) return null;
    const key = uploadedImageMapKey(src);
    if (!key) return null;
    if (map.has(key)) return map.get(key);
    const dataKey = _lazyImageOriginMap.get(key);
    return dataKey && map.has(dataKey) ? map.get(dataKey) : null;
  }

  function replaceMappedSrcsInHtml(html, map = _uploadedImageMap) {
    if (!map || !map.size) return String(html || '');
    return String(html || '').replace(/\b(src|poster)=(["'])([^"']+)\2/gi, (whole, attr, q, val) => {
      const mapped = lookupUploadedImageUrl(val, map);
      if (!mapped) return whole;
      return `${attr}=${q}${encodeBasicHtmlAmp(mapped)}${q}`;
    });
  }

  const SITE_FOOTER_START_MARKER = 'fbif-site-footer-start';

  function stripPreviewMarkers(html) {
    return String(html || '')
      .replace(/<!--fbif-preview-footer-->/g, '')
      .replace(/<!--fbif-site-footer-start-->/g, '');
  }

  function formatArticleHtmlWithSiteFooterMarker(lines, siteFooterLineStart) {
    const list = Array.isArray(lines) ? lines : [];
    const raw = list.join('\n');
    if (!Number.isInteger(siteFooterLineStart) || siteFooterLineStart < 0 || siteFooterLineStart > list.length) {
      return raw;
    }
    const before = list.slice(0, siteFooterLineStart).join('\n');
    const after = list.slice(siteFooterLineStart).join('\n');
    if (before && after) return `${before}\n<!--${SITE_FOOTER_START_MARKER}-->${after}`;
    if (before) return `${before}<!--${SITE_FOOTER_START_MARKER}-->`;
    if (after) return `<!--${SITE_FOOTER_START_MARKER}-->${after}`;
    return '';
  }

  function escapeTextForHtml(text) {
    return String(text || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function serializeFragmentNodes(root) {
    let out = '';
    for (const node of Array.from(root.childNodes || [])) {
      if (node.nodeType === 1) out += node.outerHTML || '';
      else if (node.nodeType === 3) out += escapeTextForHtml(node.nodeValue);
      else if (node.nodeType === 8 && node.nodeValue !== 'fbif-preview-footer' && node.nodeValue !== SITE_FOOTER_START_MARKER) {
        out += `<!--${node.nodeValue || ''}-->`;
      }
    }
    return out;
  }

  function clearFailedImageMark(img) {
    if (!img) return;
    const outline = String(img.style?.outline || '').toLowerCase();
    if (!outline || outline.includes('#ff4d4f') || outline.includes('rgb(255, 77, 79)')) {
      img.style?.removeProperty?.('outline');
    }
    if (String(img.style?.outlineOffset || '').trim() === '-3px') {
      img.style?.removeProperty?.('outline-offset');
    }
    if (typeof img.getAttribute === 'function' && !String(img.getAttribute('style') || '').trim()) {
      img.removeAttribute('style');
    }
    if (typeof img.getAttribute === 'function' && img.getAttribute('title') === '上传失败 — 点击"重试上传"') {
      img.removeAttribute('title');
    }
  }

  function stripTransientEditorArtifacts(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    for (const el of Array.from(root.querySelectorAll('[contenteditable], .ed-inline-editing, .ed-inline-hover, .ed-site-flash, .wx-img-loading'))) {
      el.removeAttribute('contenteditable');
      el.classList.remove('ed-inline-editing', 'ed-inline-hover', 'ed-site-flash', 'wx-img-loading');
      if (!String(el.getAttribute('class') || '').trim()) el.removeAttribute('class');
    }
    for (const img of Array.from(root.querySelectorAll('img'))) {
      clearFailedImageMark(img);
    }
  }

  function hasSiteFooterMarker(root) {
    for (const node of Array.from(root?.childNodes || [])) {
      if (node.nodeType === 8 && node.nodeValue === SITE_FOOTER_START_MARKER) return true;
    }
    return false;
  }

  function isSiteFooterBoundaryNode(node, { explicitMarkerOnly = false } = {}) {
    if (!node) return false;
    if (node.nodeType === 8 && (node.nodeValue === SITE_FOOTER_START_MARKER || node.nodeValue === 'fbif-preview-footer')) {
      return true;
    }
    if (explicitMarkerOnly || node.nodeType !== 1) return false;
    if (node.hasAttribute?.('data-block-id') || node.classList?.contains?.('ft-footer')) return true;
    if (typeof node.querySelector === 'function' && node.querySelector('[data-block-id], .ft-footer')) return true;
    return false;
  }

  function isBlankSpacerNode(node) {
    if (!node || node.nodeType !== 1 || String(node.tagName || '').toUpperCase() !== 'P') return false;
    if (typeof node.querySelector === 'function' && node.querySelector('img, video, audio, iframe, table, hr, svg')) return false;
    return !String(node.textContent || '').replace(/[\s\u00a0\u200b\u200c\u200d\ufeff]+/g, '');
  }

  function mergePreservedEditedBody(currentContainer, nextArticleHtml) {
    if (!currentContainer || typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return '';
    }
    const curTpl = document.createElement('template');
    curTpl.innerHTML = String(currentContainer.innerHTML || '');
    const curRoot = curTpl.content;
    stripTransientEditorArtifacts(curRoot);
    const curExplicit = hasSiteFooterMarker(curRoot);
    const curBodyNodes = [];
    for (const node of Array.from(curRoot.childNodes || [])) {
      if (isSiteFooterBoundaryNode(node, { explicitMarkerOnly: curExplicit })) break;
      curBodyNodes.push(node);
    }
    const serializeNode = node => {
      if (node.nodeType === 1) return node.outerHTML || '';
      if (node.nodeType === 3) return escapeTextForHtml(node.nodeValue);
      if (node.nodeType === 8 && node.nodeValue !== 'fbif-preview-footer' && node.nodeValue !== SITE_FOOTER_START_MARKER) {
        return `<!--${node.nodeValue || ''}-->`;
      }
      return '';
    };
    const rawBodyHtml = curBodyNodes.map(serializeNode).join('');
    if (!copyBodyHasMeaningfulContent(rawBodyHtml)) return '';

    const nextTpl = document.createElement('template');
    nextTpl.innerHTML = String(nextArticleHtml || '');
    const nextRoot = nextTpl.content;
    const nextExplicit = hasSiteFooterMarker(nextRoot);
    const nextBodyNodes = [];
    const nextFooterNodes = [];
    let inFooter = false;
    for (const node of Array.from(nextRoot.childNodes || [])) {
      if (!inFooter && isSiteFooterBoundaryNode(node, { explicitMarkerOnly: nextExplicit })) {
        inFooter = true;
        if (node.nodeType === 8) continue;
      }
      if (!inFooter) {
        nextBodyNodes.push(node);
        continue;
      }
      if (node.nodeType === 8 && (node.nodeValue === 'fbif-preview-footer' || node.nodeValue === SITE_FOOTER_START_MARKER)) {
        continue;
      }
      nextFooterNodes.push(node);
    }

    const lastSignificant = nodes => {
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const n = nodes[i];
        if (n.nodeType === 3 && !String(n.nodeValue || '').trim()) continue;
        if (n.nodeType === 8) continue;
        return { node: n, index: i };
      }
      return null;
    };
    const curLast = lastSignificant(curBodyNodes);
    const nextLast = lastSignificant(nextBodyNodes);
    const hasNextFooter = nextFooterNodes.some(n => (
      n.nodeType === 1 || (n.nodeType === 3 && String(n.nodeValue || '').trim())
    ));

    const finalBodyNodes = curBodyNodes.slice();
    if (hasNextFooter && nextLast && isBlankSpacerNode(nextLast.node) && (!curLast || !isBlankSpacerNode(curLast.node))) {
      finalBodyNodes.push(nextLast.node);
    } else if (!hasNextFooter && curLast && isBlankSpacerNode(curLast.node) && (!nextLast || !isBlankSpacerNode(nextLast.node))) {
      finalBodyNodes.splice(curLast.index);
    }

    const editedBodyHtml = finalBodyNodes.map(serializeNode).join('').replace(/\s+$/, '');
    const nextFooterHtml = nextFooterNodes.map(serializeNode).join('').replace(/^\s+/, '');
    const keepMarker = curExplicit || nextExplicit;
    if (keepMarker) {
      return nextFooterHtml
        ? `${editedBodyHtml}\n<!--${SITE_FOOTER_START_MARKER}-->${nextFooterHtml}`
        : `${editedBodyHtml}<!--${SITE_FOOTER_START_MARKER}-->`;
    }
    return nextFooterHtml ? `${editedBodyHtml}\n${nextFooterHtml}` : editedBodyHtml;
  }

  function sanitizeEditedCopyHtml(source, { applyImageMap = false } = {}) {
    const isElementSource = typeof source !== 'string' && source && typeof source.innerHTML === 'string';
    const livePlainText = isElementSource ? String(source.innerText || source.textContent || '') : '';
    const rawHtml = typeof source === 'string'
      ? source
      : (isElementSource ? source.innerHTML : '');
    let working = stripPreviewMarkers(rawHtml);
    if (applyImageMap && _uploadedImageMap.size) {
      working = replaceMappedSrcsInHtml(working);
    }
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return { html: working, plainText: isElementSource ? livePlainText : working.replace(/<[^>]+>/g, '') };
    }
    // 用惰性 <template> 解析清洗，避免真实浏览器离屏 DOM 触发重复拉图。
    const tpl = document.createElement('template');
    tpl.innerHTML = working;
    const root = tpl.content;
    stripTransientEditorArtifacts(root);
    for (const img of Array.from(root.querySelectorAll('img'))) {
      clearFailedImageMark(img);
      if (applyImageMap && _uploadedImageMap.size) {
        const curSrc = img.getAttribute('src') || '';
        const mapped = lookupUploadedImageUrl(curSrc);
        if (mapped) img.setAttribute('src', mapped);
      }
    }
    if (applyImageMap && _uploadedImageMap.size) {
      for (const video of Array.from(root.querySelectorAll('video[poster]'))) {
        const curPoster = video.getAttribute('poster') || '';
        const mapped = lookupUploadedImageUrl(curPoster);
        if (mapped) video.setAttribute('poster', mapped);
      }
    }
    let html = serializeFragmentNodes(root);
    if (applyImageMap && _uploadedImageMap.size) {
      html = replaceMappedSrcsInHtml(html);
    }
    const plainText = isElementSource ? livePlainText : String(root.textContent || '');
    return { html, plainText };
  }

  function findWechatImageSrcs(html) {
    const urls = [];
    const re = /<img\b[^>]*\bsrc=(["'])(https?:\/\/[^"']+)\1/gi;
    let m;
    while ((m = re.exec(String(html || ''))) !== null) {
      if (isMmbizUrl(decodeBasicHtmlEntities(m[2]))) urls.push(m[2]);
    }
    return urls;
  }

  function isUnsafeCopyImageRef(value, attr, requiresWechatTransfer) {
    const src = String(value || '').trim();
    if (!src) return false;
    if (/^data:/i.test(src)) {
      // 公众号渠道 <img src> 里的 base64 位图是安全形态：微信编辑器粘贴时会
      // 立即本地转存（DOCX 正文图长期依赖的契约）。svg 微信不转存；imgurl
      // 是图片链接卡片的服务端校验属性、粘贴时不会被改写——这两类留在剪贴
      // 板都会在保存草稿时丢内容，必须继续判为不安全。
      if (attr === 'src' && !requiresWechatTransfer
        && /^data:image\/(?:png|jpe?g|gif|webp)[;,]/i.test(src)) return false;
      return true;
    }
    if (/^blob:/i.test(src)) return true;
    // 本站的图：按站点根写的、挂在 /layout/ 下的都算（sitePath），没换成 BASE 的老数据也拦。
    if (/^\/(?:assets\/|api\/doc-cache\/|api\/image-proxy(?:\?|$))/i.test(sitePath(src) || src)) return true;
    if (/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(src)) return true;
    return false;
  }

  function findUnsafeCopyImageRefs(html, requiresWechatTransfer) {
    const refs = [];
    const seen = new Set();
    const re = /\b(src|imgurl)=(["'])([^"']+)\2/gi;
    let m;
    while ((m = re.exec(String(html || ''))) !== null) {
      const attr = m[1].toLowerCase();
      const ref = m[3];
      if (!isUnsafeCopyImageRef(ref, attr, requiresWechatTransfer) || seen.has(ref)) continue;
      seen.add(ref);
      refs.push(ref);
    }
    return refs;
  }

  function filterFailedImageRefsInHtml(failedSrcs, html) {
    const present = new Set();
    const attrRe = /\b(?:src|imgurl)=(["'])([^"']+)\1/gi;
    let match;
    while ((match = attrRe.exec(String(html || ''))) !== null) present.add(match[2]);
    const refs = [];
    const seen = new Set();
    for (const value of Array.isArray(failedSrcs) ? failedSrcs : []) {
      const ref = String(value || '').trim();
      if (!ref || seen.has(ref) || !present.has(ref)) continue;
      seen.add(ref);
      refs.push(ref);
    }
    return refs;
  }

  function reconcileFailedImageRefs(failedSrcs = _failedSrcs) {
    const includeFooter = !_articleBodyOnly && isFooterEnabledForCurrentArticle();
    const currentCopyHtml = _articleCopy + '\n' + (includeFooter ? _footerCopy : '');
    _failedSrcs = filterFailedImageRefsInHtml(failedSrcs, currentCopyHtml);
    return _failedSrcs;
  }

  function markFailedImages(failedSrcs) {
    if (!contentArea) return;
    const refs = Array.isArray(failedSrcs) ? failedSrcs : [];
    const failedDataKeys = new Set();
    for (const fs of refs) {
      const raw = String(fs || '').trim();
      if (/^data:/i.test(raw)) failedDataKeys.add(dataImageMapKey(raw));
    }
    const imgs = contentArea.querySelectorAll('img');
    imgs.forEach(img => {
      const src = img.getAttribute('src') || '';
      const decodedSrc = decodeBasicHtmlEntities(src);
      const mappedDataKey = _lazyImageOriginMap.get(uploadedImageMapKey(src));
      const isFailed = (mappedDataKey && failedDataKeys.has(mappedDataKey)) || refs.some(fs => {
        const decodedFs = decodeBasicHtmlEntities(fs);
        return src === fs
          || decodedSrc === decodedFs
          || src.includes(fs.substring(0, 60))
          || decodedSrc.includes(decodedFs.substring(0, 60));
      });
      if (isFailed) {
        img.style.outline = '3px solid #ff4d4f';
        img.style.outlineOffset = '-3px';
        img.title = '上传失败 — 点击"重试上传"';
      } else {
        clearFailedImageMark(img);
      }
    });
  }

  function resetRetryUploadUI() {
    setChrome({ retry: { visible: false, busy: false } });
  }

  function cardsNeedComposite(cards) {
    return cards.some(c => (c.title && c.title.trim()) || c.cover_data_url);
  }

  function copySafeFooterAfterImagePreparation(footerCopy) {
    if (copiesToFoodTalksCms()) return footerCopy;
    const cards = loadMoreArticlesCards();
    if (!cards || cards.length === 0) return footerCopy;
    const copySafeCards = cards.map(copySafeMoreArticleCard);
    return normalizeWechatRichHtml(mergeMoreArticlesIntoFooter(footerCopy, copySafeCards));
  }

  // 新文章导入：把「更多文章」卡片重置为规则默认列表 + 作废上一篇在途的预热 job——两步必须原子。
  // 只清卡片不作废 job，旧 job 会在卡片重置之后、showPreview 之前的窗口（两个 await + setTimeout）
  // 里 resolve，此时 moreArticlesGate 未作废 → 回写校验照样通过 → saveMoreArticlesCards 把上一篇卡片写回存储，
  // 下一篇 loadMoreArticlesCards 读到旧卡片（跨文章污染；codex re-review #3）。
  function resetMoreArticlesForNewArticle() {
    saveMoreArticlesCards(makeFreshUploadCards());
    moreArticlesGate.invalidate();
    _moreArticlesCopyJob = null;
    _preparedClipboardArtifact = null;
    dispatchArticleEvent(EDITOR_EVENTS.moreArticlesReset);
  }

  function prepareMoreArticlesForCopy(reason) {
    if (copiesToFoodTalksCms()) return Promise.resolve(false);
    if (_moreArticlesCopyJob) return _moreArticlesCopyJob;
    const cards = loadMoreArticlesCards();
    if (!cardsNeedComposite(cards)) return Promise.resolve(false);
    moreArticlesGate.invalidate();
    const gate = moreArticlesGate.capture();
    _moreArticlesCopyJob = ensureCompositeReady(cards).then(async uploaded => {
      if (gate.stale()) return false;
      saveMoreArticlesCards(uploaded);
      const rp = _lastRenderInput && _lastRenderInput.isRepost != null ? _lastRenderInput.isRepost : _isRepost;
      const footerCtx = renderContext({
        bottomBlocks: _articleSession && _articleSession.bottomBlocksOverride,
        footerVisibility: _articleSession && _articleSession.footerVisibilityOverride,
      });
      const { html: base0, isV2 } = await loadBaseFooterHtml(footerCtx, {
        isRepost: rp,
        articleMeta: _articleSession && _articleSession.articleMeta,
      });
      const baseFooter = normalizeWechatRichHtml(isV2 ? base0 : applyRepostTransform(footerCtx, base0, rp));
      if (gate.stale()) return false;
      const copySafeCards = uploaded.map(copySafeMoreArticleCard);
      const mergedFooter = normalizeWechatRichHtml(mergeMoreArticlesIntoFooter(baseFooter, copySafeCards));
      if (gate.stale()) return false;
      // Rebuilding from the base footer reintroduces same-origin assets such as
      // the Bobo card. Materialize them again before this path becomes the
      // authoritative copy footer; bitmap data remains immediately safe even
      // when the optional OSS enhancement is unavailable.
      const materializedFooter = await materializeLazyImages('', mergedFooter, {
        onLog(...args) {
          if (!gate.stale()) logConv(...args);
        },
      });
      if (gate.stale()) return false;
      const pendingFailedRefs = (_failedSrcs || []).concat(materializedFooter.failedSrcs || []);
      _footerCopy = materializedFooter.footerCopy;
      _preparedClipboardArtifact = null;
      footerCopyGate.invalidate();
      reconcileFailedImageRefs(pendingFailedRefs);
      if (!_failedSrcs.length) {
        resetRetryUploadUI();
        markFailedImages([]);
      }
      logConv('info', '更多文章图片已后台准备完成', { reason });
      return true;
    }).catch(err => {
      if (!gate.stale()) logConv('warn', '更多文章后台准备失败，继续使用当前预览版', { error: err.message, reason });
      return false;
    }).finally(() => {
      if (!gate.stale()) _moreArticlesCopyJob = null;
    });
    return _moreArticlesCopyJob;
  }

  function showPreview(title, articleContent, footerContent, stats, importTitle = title, opts = {}) {
    const bodyOnly = !!(opts && opts.bodyOnly);
    // 渲染新文章 → 复位上一篇的复制状态，避免显示陈旧的「已复制」。
    resetCopyFeedback();
    _copyArtifactUnavailableReason = '';
    _articleHtml = normalizeRich(articleContent);
    _articleCopy = normalizeRich(stripPreviewMarkers((opts && opts.articleCopy) || _articleHtml));
    _footerHtml = bodyOnly ? '' : normalizeRich(footerContent);
    _footerCopy = bodyOnly ? '' : normalizeRich((opts && opts.footerCopy) || footerContent);
    _preparedClipboardArtifact = opts?.preparedClipboardArtifact || null;
    _failedSrcs = [];
    _uploadedImageMap = new Map();
    _lazyImageOriginMap = new Map();
    recordLazyImageOrigins(opts && opts.lazyImageOriginMap);
    mergeUploadedImageMap(opts && opts.uploadedImageMap);
    _copyRequiresWechatImageTransfer = !!opts?.requiresWechatTransfer;
    // 文章级重置：作废全部在途异步回写（footer 写权 + 更多文章预热 job）。
    // 新文章导入路径已在更早的 resetMoreArticlesForNewArticle() 原子作废（codex re-review #3）；
    // 此处再作废对新稿无害、对 rerender 必要（同篇换配置时丢弃旧预热并重建）。
    copySession.resetForPreviewCommit();
    _moreArticlesCopyJob = null;

    setChrome({ view: 'article', layoutNotice: _articleSession?.result?.layoutNotice || '', bodyOnly, title: bodyOnly ? '' : title });

    if (window._activeConfig) applyThemeVars(contentArea, window._activeConfig.config);
    if (!opts?.keepPreview) {
      const renderedImages = opts?.preparedPreview
        ? commitPreparedPreviewContent(contentArea, opts.preparedPreview)
        : renderPreviewContent(
          contentArea,
          _articleHtml,
          bodyOnly ? '' : _footerHtml,
          { preparedImages: opts && opts.preparedImages },
        );
      hookPreviewImages(renderedImages);
    }
    showImportSummary({
      keepProgressVisible: !!(opts && opts.keepProgressVisible),
    });
    setChrome({ status: settledSidebarStatus(stats) });

    resetRetryUploadUI();

    bindPreviewActions({ visible: true, bodyOnly });
    dispatchArticleEvent(bodyOnly ? EDITOR_EVENTS.textReady : EDITOR_EVENTS.previewed, { title, stats });

    // Background: upload non-mmbiz images to WeChat CDN for the copy layer
    _uploadDone = false;
    _uploadPromise = null;
    const setStatus = status => setChrome({ status });
    const stableStats = settledSidebarStatus(stats);

    if (bodyOnly) {
      _uploadDone = true;
      setStatus(stableStats);
      return;
    }
    if (opts && opts.copyPrepared) {
      _uploadDone = true;
      setStatus(stableStats);
      return;
    }
    startBackgroundImagePreparation({ stableStats });
    prepareMoreArticlesForCopy('preview');
  }

  // 新稿和恢复的草稿都要接上当前预览，空稿不能沿用上一篇的编辑回调。
  function bindPreviewActions({ visible, bodyOnly }) {
    if (!visible) {
      updateFooter = null;
      getArticleImageSrcs = () => [];
      updateMoreArticles = async () => false;
      return;
    }
    updateFooter = function(newHtml) {
      if (bodyOnly) {
        renderPreviewFooter(contentArea, '');
        return;
      }
      if (typeof newHtml === 'string' && newHtml !== '') {
        _footerHtml = normalizeRich(newHtml);
        _footerCopy = _footerHtml;
        _preparedClipboardArtifact = null;
        footerCopyGate.invalidate();
        if (_articleSession) _articleSession.footerHtml = _footerHtml;
        // 预览层可能含 data: 合成图 / 本地素材引用；立即重建复制安全层，
        // 不让预览形态直接留在剪贴板层（保存草稿消失回归的旁路之一）。
        moreArticlesGate.invalidate();
        _moreArticlesCopyJob = null;
        prepareMoreArticlesForCopy('footer-edit');
      }
      const enabled = isFooterEnabledForCurrentArticle();
      renderPreviewFooter(contentArea, enabled ? _footerHtml : '');
      markFailedImages(_failedSrcs);
    };

    // Expose the article's image URLs so the sidebar's cover-picker modal
    // can offer them as thumbnails. Footer images are intentionally excluded
    // — we only want images from the uploaded article, not the FBIF footer
    // assets (QR code, avatar, etc).
    getArticleImageSrcs = function() {
      const markerIdx = _articleHtml.indexOf(`<!--${SITE_FOOTER_START_MARKER}-->`);
      const bodyOnlyHtml = markerIdx >= 0 ? _articleHtml.slice(0, markerIdx) : _articleHtml;
      const srcs = [];
      const seen = new Set();
      const re = /<img\b[^>]*?\bsrc=["']([^"']+)["']/gi;
      let m;
      while ((m = re.exec(bodyOnlyHtml)) !== null) {
        const src = m[1];
        if (!src || seen.has(src)) continue;
        seen.add(src);
        srcs.push(src);
      }
      return srcs;
    };

    // Re-render the "更多文章" section after the user edits card config.
    // Uses fast preview data URLs; real OSS URLs are swapped in at copy time.
    updateMoreArticles = async function(cardsOverride) {
      if (bodyOnly) return false;
      if (cardsOverride) saveMoreArticlesCards(cardsOverride);
      moreArticlesPreviewGate.invalidate();
      const previewGate = moreArticlesPreviewGate.capture();
      moreArticlesGate.invalidate();
      _moreArticlesCopyJob = null;
      const rp = _lastRenderInput && _lastRenderInput.isRepost != null ? _lastRenderInput.isRepost : _isRepost;
      const footerCtx = renderContext({
        bottomBlocks: _articleSession && _articleSession.bottomBlocksOverride,
        footerVisibility: _articleSession && _articleSession.footerVisibilityOverride,
      });
      const { html: base, isV2 } = await loadBaseFooterHtml(footerCtx, {
        isRepost: rp,
        articleMeta: _articleSession && _articleSession.articleMeta,
      });
      const merged = await buildFooterWithMoreArticles(footerCtx, base, { isRepost: rp, isV2 });
      if (previewGate.stale()) return false;
      const copySafeMerged = await buildFooterWithMoreArticles(footerCtx, base, {
        isRepost: rp,
        isV2,
        copySafe: true,
        canCommitCards: () => !previewGate.stale(),
      });
      if (previewGate.stale()) return false;
      _footerHtml = merged;
      _footerCopy = copySafeMerged;
      _preparedClipboardArtifact = null;
      footerCopyGate.invalidate();
      if (_articleSession) {
        _articleSession.footerHtml = merged;
        _articleSession.footerCopy = copySafeMerged;
      }
      const enabled = isFooterEnabledForCurrentArticle();
      renderPreviewFooter(contentArea, enabled ? _footerHtml : '');
      markFailedImages(_failedSrcs);
      prepareMoreArticlesForCopy('edit');
      return true;
    };
  }

  function collectUntransferredSiteImageRefs() {
    const transferMmbiz = _copyRequiresWechatImageTransfer || !!template.transferMmbiz;
    if (!transferMmbiz) return [];
    const includeFooter = !_articleBodyOnly && isFooterEnabledForCurrentArticle();
    const currentCopyHtml = _articleCopy + '\n' + (includeFooter ? _footerCopy : '');
    return Array.from(new Set([
      ...findWechatImageSrcs(currentCopyHtml),
      ...findUnsafeCopyImageRefs(currentCopyHtml, true),
    ]));
  }

  function startBackgroundImagePreparation({ stableStats = '' } = {}) {
    const setStatus = status => setChrome({ status });
    const articleResult = articleResultGate.capture();
    const transferMmbiz = !!template.transferMmbiz;
    const skipUploadForThisFile = !transferMmbiz && !!window._skipUpload && _sourceIsDocx;

    if (skipUploadForThisFile) {
      const footerWriteGate = footerCopyGate.capture();
      _uploadPromise = materializeLazyImages(_articleCopy, _footerCopy, {
        onProgress(done, total) {
          if (articleResult.stale()) return;
          if (total > 0) setStatus('准备图片 (' + done + '/' + total + ')...');
        },
        onLog(...args) {
          if (!articleResult.stale()) logConv(...args);
        },
      }).then(result => {
        if (articleResult.stale()) return false;
        _articleCopy = result.articleCopy;
        if (!footerWriteGate.stale()) _footerCopy = copySafeFooterAfterImagePreparation(result.footerCopy);
        reconcileFailedImageRefs(result.failedSrcs || []);
        _uploadDone = true;
        const failedCount = _failedSrcs.length;
        if (failedCount > 0) {
          setStatus(failedCount + '张图片准备失败');
          markFailedImages(_failedSrcs);
        } else {
          setStatus(stableStats);
          markFailedImages([]);
          resetRetryUploadUI();
        }
        return true;
      });
      logConv('info', 'DOCX 跳过上传：仅准备本地图片，不上传');
      return;
    }

    // 网站渠道（foodtalks-site）：mmbiz 图必须转存到自有 CDN，否则粘进
    // foodtalks.cn 会触发微信防盗链占位图。公众号渠道保持 mmbiz 直用。
    // 渠道能力由模板声明 transferMmbiz 标志，不比对模板 id。
    _copyRequiresWechatImageTransfer = transferMmbiz;
    const initialUntransferred = transferMmbiz ? collectUntransferredSiteImageRefs() : [];
    if (transferMmbiz && initialUntransferred.length > 0) {
      setStatus('准备图片 (0/' + initialUntransferred.length + ')...');
    }
    const footerWriteGate = footerCopyGate.capture();
    _uploadPromise = uploadNonCdnImages(_articleCopy, _footerCopy, {
      transferMmbiz,
      onPrepareProgress(done, total) {
        if (articleResult.stale()) return;
        if (total > 0) setStatus('准备图片 (' + done + '/' + total + ')...');
      },
      onProgress(done, total) {
        if (articleResult.stale()) return;
        setStatus((transferMmbiz ? '转存图片 (' : '上传图片 (') + done + '/' + total + ')...');
      },
      onLog(...args) {
        if (!articleResult.stale()) logConv(...args);
      },
      onMaterialized(result) {
        if (articleResult.stale()) return;
        recordLazyImageOrigins(result.materializedReplacements);
        mergeUploadedImageMap(result.replacements);
        _articleCopy = result.articleCopy;
        if (!footerWriteGate.stale()) _footerCopy = copySafeFooterAfterImagePreparation(result.footerCopy);
        reconcileFailedImageRefs(result.failedSrcs || []);
      },
    }).then(result => {
      if (articleResult.stale()) return false;
      recordLazyImageOrigins(result.materializedReplacements);
      mergeUploadedImageMap(result.replacements);
      _articleCopy = result.articleCopy;
      if (!footerWriteGate.stale()) _footerCopy = copySafeFooterAfterImagePreparation(result.footerCopy);
      const finalFailed = transferMmbiz
        ? Array.from(new Set([...(result.failedSrcs || []), ...collectUntransferredSiteImageRefs()]))
        : (result.failedSrcs || []);
      reconcileFailedImageRefs(finalFailed);
      _uploadDone = true;
      const failedCount = _failedSrcs.length;
      if (failedCount > 0) {
        setStatus(failedCount + '张图片上传失败');
        markFailedImages(_failedSrcs);
        setChrome({ retry: { visible: true, busy: false } });
      } else {
        setStatus('');
        markFailedImages([]);
        resetRetryUploadUI();
      }
      return true;
    });
  }

  async function retryUpload() {
    const missingBeforeRetry = collectUntransferredSiteImageRefs();
    if (missingBeforeRetry.length > 0) {
      reconcileFailedImageRefs([...(_failedSrcs || []), ...missingBeforeRetry]);
    } else {
      reconcileFailedImageRefs();
    }
    if (!_failedSrcs.length) {
      resetRetryUploadUI();
      return true;
    }
    retryGate.invalidate();
    const retryCommit = retryGate.capture();
    const setStatus = status => setChrome({ status });
    setChrome({ retry: { visible: true, busy: true } });

    const articleResult = articleResultGate.capture();
    const footerWriteGate = footerCopyGate.capture();
    try {
      const result = await retryFailedImages(_articleCopy, _footerCopy, _failedSrcs, {
        onPrepareProgress(done, total) {
          if (articleResult.stale() || retryCommit.stale()) return;
          if (total > 0) setStatus('准备重试图片 (' + done + '/' + total + ')...');
        },
        onProgress(done, total) {
          if (articleResult.stale() || retryCommit.stale()) return;
          setStatus('重试上传 (' + done + '/' + total + ')...');
        },
        onLog(...args) {
          if (!articleResult.stale() && !retryCommit.stale()) logConv(...args);
        },
      });
      if (articleResult.stale() || retryCommit.stale()) return false;
      recordLazyImageOrigins(result.materializedReplacements);
      mergeUploadedImageMap(result.replacements);
      _articleCopy = result.articleCopy;
      if (!footerWriteGate.stale()) _footerCopy = copySafeFooterAfterImagePreparation(result.footerCopy);
      const nextFailed = Array.from(new Set([
        ...(Array.isArray(result.failedSrcs) ? result.failedSrcs : []),
        ...collectUntransferredSiteImageRefs(),
      ]));
      reconcileFailedImageRefs(nextFailed);
      _uploadDone = true;

      const failedCount = _failedSrcs.length;
      if (failedCount > 0) {
        setStatus(failedCount + '张图片仍然失败');
        markFailedImages(_failedSrcs);
        setChrome({ retry: { visible: true, busy: false } });
      } else {
        setStatus('');
        markFailedImages([]);
        setChrome({ retry: { visible: false, busy: false } });
      }
      return true;
    } catch (err) {
      if (articleResult.stale() || retryCommit.stale()) return false;
      setStatus('重试上传失败');
      logConv('error', '重试上传失败', { error: err.message });
      return false;
    } finally {
      if (!articleResult.stale() && !retryCommit.stale() && chrome().retry.busy) {
        setChrome({ retry: { ...chrome().retry, busy: false } });
      }
    }
  }

  const _convLog = [];
  function logConv(level, msg, detail) {
    const entry = { time: new Date().toISOString(), level, msg };
    if (detail) entry.detail = detail;
    _convLog.push(entry);
    const prefix = level === 'error' ? '❌' : level === 'warn' ? '⚠️' : '✅';
    console.log('[排版日志] ' + prefix + ' ' + msg, detail || '');
  }

  async function waitForActiveRuleConfigReady(reason) {
    const p = typeof window !== 'undefined' && window._activeRuleReadyPromise;
    if (p && typeof p.then === 'function' && window._activeRuleReady !== true) {
      await p;
    }
    const state = typeof window !== 'undefined' && window._activeRuleState;
    if (state && state !== 'resolved') {
      logConv('error', '规则尚未由服务端确认，已停止生成最终排版', { reason, state });
      throw new Error('排版规则尚未加载成功，请点击顶部“重试加载”后再导入。');
    }
  }

  // ---- Copy (with CSS inlining) ----
  // 复制按钮的反馈只写界面状态：tone 定颜色（idle/success/warning/danger/pending），label 是按钮上的字，
  // missing 是粘贴后可能缺的图数，at 只在真实复制成功/告警时单调递增。状态保持到下一次动作才复位。
  function setCopyFeedback(tone, label, missing = 0) {
    _copyFlashBase = null;
    const prevAt = Number(chrome().copy?.at || 0);
    const at = (tone === 'success' || tone === 'warning')
      ? (_lastCopyAt = Math.max(Date.now(), _lastCopyAt + 1, prevAt + 1))
      : (tone === 'idle' ? 0 : prevAt);
    setChrome({ copy: { tone, label, missing, at } });
  }
  function resetCopyFeedback() {
    setCopyFeedback('idle', '复制全文');
  }
  // 挡回复制时按钮短暂换字，到点（或 until 兑现）再回到原来的非闪屏基态；
  // 绝不把 pending/danger 拍成回退基态，也不改写成功时间戳 at（防止 1.6s 后误弹假「已复制正文」）。
  function flashCopyFeedback(tone, label, copyAction, { ms = 0, until = null } = {}) {
    if (!_copyFlashBase) {
      const cur = chrome().copy || { tone: 'idle', label: '复制全文', missing: 0, at: 0 };
      _copyFlashBase = (cur.tone !== 'pending' && cur.tone !== 'danger')
        ? { ...cur }
        : { tone: 'idle', label: '复制全文', missing: 0, at: Number(cur.at || 0) };
    }
    const preservedAt = Number(_copyFlashBase.at || 0);
    setChrome({ copy: { tone, label, missing: 0, at: preservedAt } });
    const restore = () => {
      if (copyAction.stale()) return;
      const target = _copyFlashBase || { tone: 'idle', label: '复制全文', missing: 0, at: preservedAt };
      _copyFlashBase = null;
      setChrome({ copy: target });
    };
    if (until) until.then(restore, restore);
    else setTimeout(restore, ms);
  }
  function clearCopyFlashToIdle(copyAction) {
    if (copyAction && copyAction.stale()) return;
    const cur = chrome().copy;
    const preservedAt = Number(_copyFlashBase?.at ?? cur?.at ?? 0);
    const hadFlash = !!_copyFlashBase;
    _copyFlashBase = null;
    if (hadFlash || (cur && (cur.tone === 'pending' || cur.tone === 'danger'))) {
      setChrome({
        copy: { tone: 'idle', label: '复制全文', missing: 0, at: preservedAt },
      });
    }
  }
  function restoreCopyFlashIfNeeded(copyAction) {
    if (copyAction && copyAction.stale()) return;
    if (_copyFlashBase) {
      const target = _copyFlashBase;
      _copyFlashBase = null;
      setChrome({ copy: target });
      return;
    }
    const cur = chrome().copy;
    if (cur && cur.tone === 'pending') {
      setChrome({
        copy: { tone: 'idle', label: '复制全文', missing: 0, at: Number(cur.at || 0) },
      });
    }
  }
  // 剪贴板写入串行队列：前一次写入未结束前新点击排队等待；排队期间若被更新的点击作废，直接跳过不发底层写入，
  // 确保并发连点合并且晚落盘的旧请求绝不覆盖新剪贴板内容。
  async function runSerializedClipboardWrite(copyAction, writeFn) {
    const prev = _clipboardWriteChain;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    _clipboardWriteChain = prev.then(() => gate, () => gate);
    await prev;
    try {
      if (copyAction.stale()) return { stale: true, ok: false, method: '' };
      return await writeFn();
    } finally {
      release();
    }
  }
  async function writeRichClipboard(copyAction, html, plainText) {
    return runSerializedClipboardWrite(copyAction, async () => {
      let ok = false;
      let method = '';
      try {
        ok = await copyByClipboardApi(html, plainText);
        if (ok) method = 'ClipboardAPI';
      } catch {}
      if (copyAction.stale()) return { stale: true, ok: false, method: '' };
      if (!ok) {
        try {
          ok = await copyByClipboardEvent(html, plainText);
          if (ok) method = 'ClipboardEvent';
        } catch {}
      }
      if (copyAction.stale()) return { stale: true, ok: false, method: '' };
      return { stale: false, ok, method };
    });
  }

  function copyArtifactFingerprint(html) {
    const source = String(html || '');
    let hash = 0x811c9dc5;
    for (let i = 0; i < source.length; i++) {
      hash ^= source.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function copyPreparationFingerprint(sourceArtifact, config) {
    return copyArtifactFingerprint([
      sourceArtifact,
      JSON.stringify(config || {}),
      copiesToFoodTalksCms() ? 'website' : 'wechat',
    ].join('\n'));
  }

  async function prepareClipboardArtifact(articleCopy, footerCopy, {
    includeFooter,
    requiresWechatTransfer,
    signal,
  } = {}) {
    if (!copyBodyHasMeaningfulContent(articleCopy)) {
      throw new Error('当前正文复制产物为空，已保留当前预览，请检查飞书文档后重试');
    }
    if (signal?.aborted) throw signal.reason || new DOMException('The operation was aborted', 'AbortError');
    const sourceArtifact = String(articleCopy || '') + '\n' + (includeFooter ? String(footerCopy || '') : '');
    const pendingWechatSrcs = requiresWechatTransfer ? findWechatImageSrcs(sourceArtifact) : [];
    if (pendingWechatSrcs.length > 0) {
      throw new Error(`仍有 ${pendingWechatSrcs.length} 张微信图片未完成转存，已保留当前预览，请重试`);
    }
    const config = (window._activeConfig && window._activeConfig.config) || {};
    const themeCSS = await loadThemeCSS();
    if (signal?.aborted) throw signal.reason || new DOMException('The operation was aborted', 'AbortError');
    let html = inlineCopyHtml(sourceArtifact, themeCSS, config);
    const unsafeCopyRefs = findUnsafeCopyImageRefs(html, requiresWechatTransfer);
    if (unsafeCopyRefs.length > 0) {
      throw new Error(`仍有 ${unsafeCopyRefs.length} 张图片未准备为可复制版本，已保留当前预览，请重试`);
    }
    html = withPasteTail(html);
    return {
      html,
      sourceHash: copyArtifactFingerprint(sourceArtifact),
      preparationHash: copyPreparationFingerprint(sourceArtifact, config),
      unsafeCopyRefs,
    };
  }

  function matchingPreparedClipboardArtifact(sourceArtifact) {
    const prepared = _preparedClipboardArtifact;
    if (!prepared?.html) return null;
    const config = (window._activeConfig && window._activeConfig.config) || {};
    if (prepared.sourceHash !== copyArtifactFingerprint(sourceArtifact)) return null;
    if (prepared.preparationHash !== copyPreparationFingerprint(sourceArtifact, config)) return null;
    return prepared;
  }

  // 模板自己给的剪贴板内容（贴图）：原样写 text/html 与 text/plain，不内联主题、不归一化、不加光标段。
  async function copyTemplateClipboard(payload, copyAction) {
    const html = String(payload.html || '');
    const text = String(payload.text || '');
    if (!text.trim()) {
      _lastCopiedHtml = '';
      logConv('error', '复制已阻止：正文为空');
      showError('当前正文为空，请重新导入后再复制。');
      setCopyFeedback('danger', '请重新导入');
      return false;
    }
    const written = await writeRichClipboard(copyAction, html, text);
    if (written.stale || copyAction.stale()) return false;
    const { ok, method } = written;
    _lastCopiedHtml = ok ? html : '';
    logConv(ok ? 'info' : 'error', ok ? '复制完成' : '复制失败', {
      method,
      htmlSize: (html.length / 1024).toFixed(1) + 'KB',
      textChars: text.length,
      channel: (template && template.id) || 'unknown',
    });
    if (ok) setCopyFeedback('success', '已复制');
    else setCopyFeedback('danger', '复制失败');
    return ok;
  }

  // 手改稿重排后，整页撤销可把编辑标记清零，但复制缓存仍是换版时的正文。
  // 只对这篇手改稿读取实时正文。底部仍用独立的复制产物，图片沿用本篇上传映射。
  function currentCopyBody() {
    const session = _articleSession;
    if (!session?.articleId || session.originalInput?.articleId !== session.articleId ||
        !copiesToFoodTalksCms() || typeof contentArea?.innerHTML !== 'string' || chrome().view !== 'article') return _articleCopy;
    const body = contentArea.innerHTML.split('<!--fbif-preview-footer-->', 1)[0];
    return sanitizeEditedCopyHtml(body, { applyImageMap: true }).html;
  }

  async function copyContentNow() {
    copyActionGate.invalidate();
    const copyAction = copyActionGate.capture();
    let flashed = false;
    try {
      const content = contentArea;

      if (window._activeRuleState && window._activeRuleState !== 'resolved') {
        _lastCopiedHtml = '';
        logConv('error', '复制已阻止：排版规则尚未由服务端确认', { state: window._activeRuleState });
        showError('排版规则尚未加载成功，请点击顶部“重试加载”后再复制。');
        setCopyFeedback('danger', '规则未就绪');
        return false;
      }

      if (_copyArtifactUnavailableReason) {
        _lastCopiedHtml = '';
        logConv('error', '复制已阻止：恢复会话缺少安全复制产物', { reason: 'degraded-session' });
        showError(_copyArtifactUnavailableReason);
        setCopyFeedback('danger', '请重新导入');
        return false;
      }

      const templateClipboard = _articleSession && _articleSession.clipboard;
      if (templateClipboard) return await copyTemplateClipboard(templateClipboard, copyAction);

      const enabled = isFooterEnabledForCurrentArticle();
      const copyBody = currentCopyBody();
      if (!copyBodyHasMeaningfulContent(copyBody)) {
        _lastCopiedHtml = '';
        logConv('error', '复制已阻止：正文复制产物为空');
        showError('当前正文复制产物为空，请重新导入后再复制。');
        setCopyFeedback('danger', '请重新导入');
        return false;
      }
      const sourceArtifact = copyBody + '\n' + (enabled ? _footerCopy : '');
      const artifactHash = copyArtifactFingerprint(sourceArtifact);
      const preparedArtifact = (
        typeof _preparedClipboardArtifact !== 'undefined'
        && _preparedClipboardArtifact?.html
        && _preparedClipboardArtifact.sourceHash === artifactHash
      ) ? _preparedClipboardArtifact : null;
      if (!preparedArtifact && !_articleBodyOnly) prepareMoreArticlesForCopy('copy-click');
      let html = preparedArtifact?.html || sourceArtifact;
      const pendingWechatSrcs = _copyRequiresWechatImageTransfer ? findWechatImageSrcs(html) : [];
      if (pendingWechatSrcs.length > 0) {
        const waiting = _uploadPromise && !_uploadDone;
        logConv(waiting ? 'warn' : 'error', waiting
          ? '网站图片仍在转存，请稍后再复制'
          : '仍有微信图床图片未转存，已阻止复制', {
          count: pendingWechatSrcs.length,
          first: pendingWechatSrcs[0].slice(0, 80),
        });
        flashed = true;
        flashCopyFeedback(waiting ? 'pending' : 'danger', waiting ? '图片准备中' : '图片需重试', copyAction, { ms: 1600 });
        return false;
      }

      // 服务端剥离图片的 DOCX（飞书云文档导入、.doc 转换）先用 /api/doc-cache/* 占位，
      // 真正能粘进公众号的位图由后台 materialize 回填。回填期间点复制，写进剪贴板的是
      // 站内相对地址——微信后台取不到，草稿里就是空图。后台还在跑时立刻挡回：按钮照旧
      // 瞬时反馈（复制速度契约不变），只是不再交付一份注定缺图的剪贴板；准备完成后按钮
      // 自动恢复。网站渠道（_copyRequiresWechatImageTransfer）在上传失败结束后同样阻断
      // 残留 data:/blob:/本地占位图，保持与轻编辑复制口一致，避免撤销就放行破图。
      const unsafeRefsBeforeCopy = findUnsafeCopyImageRefs(html, _copyRequiresWechatImageTransfer);
      if (unsafeRefsBeforeCopy.length > 0) {
        const waiting = !!(_uploadPromise && !_uploadDone);
        if (waiting) {
          logConv('warn', '图片仍在准备，已阻止复制缺图产物', {
            count: unsafeRefsBeforeCopy.length,
            first: unsafeRefsBeforeCopy[0].slice(0, 80),
          });
          flashed = true;
          flashCopyFeedback('pending', '图片准备中', copyAction, { until: _uploadPromise });
          return false;
        }
        if (_copyRequiresWechatImageTransfer) {
          _lastCopiedHtml = '';
          logConv('error', '仍有未转存的本地或临时图片，已阻止复制', {
            count: unsafeRefsBeforeCopy.length,
            first: unsafeRefsBeforeCopy[0].slice(0, 80),
          });
          flashed = true;
          flashCopyFeedback('danger', '图片需重试', copyAction, { ms: 1600 });
          return false;
        }
      }

      if (!preparedArtifact) {
        // Inline CSS classes → style attributes for WeChat compatibility
        const config = (window._activeConfig && window._activeConfig.config) || {};
        const themeCSS = await themeCSSForCopy();
        if (!themeCSS || copyAction.stale()) return false;
        const currentArtifact = currentCopyBody() + '\n' + (isFooterEnabledForCurrentArticle() ? _footerCopy : '');
        if (copyArtifactFingerprint(currentArtifact) !== artifactHash) {
          _lastCopiedHtml = '';
          logConv('warn', '复制已取消：排版产物在复制期间更新', { artifactHash });
          showError('排版内容刚刚更新，请再次点击复制。');
          resetCopyFeedback();
          return false;
        }
        html = withPasteTail(inlineCopyHtml(html, themeCSS, config));
      }
      const unsafeCopyRefs = findUnsafeCopyImageRefs(html, _copyRequiresWechatImageTransfer);

      const plainText = content.textContent || '';

      const written = await writeRichClipboard(copyAction, html, plainText);
      if (written.stale || copyAction.stale()) return false;
      const { ok, method } = written;
      _lastCopiedHtml = ok ? html : '';
      const imgCount = (html.match(/<img[\s>]/gi) || []).length;
      // 告警只以已写入剪贴板的最终 HTML 为真值。OSS 上传是后台增强；
      // 公众号 <img src> 中的位图 data: 仍会被微信粘贴转存，不得误报为缺图。
      const failedImgCount = ok ? unsafeCopyRefs.length : 0;
      logConv(ok ? (failedImgCount ? 'warn' : 'info') : 'error',
        ok ? (failedImgCount ? '复制完成，但有图片无法安全粘贴' : '复制完成') : '复制失败', {
          method,
          htmlSize: (html.length / 1024).toFixed(1) + 'KB',
          textChars: plainText.length,
          imgCount,
          failedImgs: failedImgCount || undefined,
          channel: (template && template.id) || 'unknown',
          ruleRevision: (window._activeConfig && (window._activeConfig.revision || window._activeConfig.version)) || undefined,
          artifactHash,
        });

      if (!ok) setCopyFeedback('danger', '复制失败');
      else if (failedImgCount) setCopyFeedback('warning', '已复制，' + failedImgCount + ' 张图缺失', failedImgCount);
      else setCopyFeedback('success', '已复制');
      return ok;
    } finally {
      if (!flashed) restoreCopyFlashIfNeeded(copyAction);
    }
  }

  async function copyHTMLSourceNow() {
    copyActionGate.invalidate();
    const copyAction = copyActionGate.capture();
    try {
      if (!copiesToFoodTalksCms()) {
        showError('复制 HTML 仅用于网站排版。');
        return false;
      }
      if (window._activeRuleState && window._activeRuleState !== 'resolved') {
        _lastCopiedHtml = '';
        showError('排版规则尚未加载成功，请点击顶部“重试加载”后再复制。');
        return false;
      }
      if (_copyArtifactUnavailableReason) {
        _lastCopiedHtml = '';
        showError(_copyArtifactUnavailableReason);
        return false;
      }

      if (!_articleBodyOnly) prepareMoreArticlesForCopy('copy-html-click');
      const copyBody = currentCopyBody();
      if (!copyBodyHasMeaningfulContent(copyBody)) {
        _lastCopiedHtml = '';
        showError('当前正文复制产物为空，请重新导入后再复制。');
        return false;
      }

      const enabled = isFooterEnabledForCurrentArticle();
      const sourceArtifact = copyBody + '\n' + (enabled ? _footerCopy : '');
      const artifactHash = copyArtifactFingerprint(sourceArtifact);
      const pendingWechatSrcs = _copyRequiresWechatImageTransfer ? findWechatImageSrcs(sourceArtifact) : [];
      if (pendingWechatSrcs.length > 0) {
        _lastCopiedHtml = '';
        showError(_uploadPromise && !_uploadDone
          ? '网站图片仍在转存，请稍后再复制 HTML。'
          : '仍有微信图床图片未转存，请先重试上传。');
        return false;
      }

      // 与 copyContent 同一条红线：站内占位地址出了这个页面就取不到，
      // HTML 源码同样不能在图片回填完成前或网站图转存失败时交付。
      if (findUnsafeCopyImageRefs(sourceArtifact, _copyRequiresWechatImageTransfer).length > 0) {
        const waiting = !!(_uploadPromise && !_uploadDone);
        if (waiting || _copyRequiresWechatImageTransfer) {
          _lastCopiedHtml = '';
          showError(waiting
            ? '图片仍在准备，请等状态条显示准备完成后再复制 HTML。'
            : '仍有未转存的本地或临时图片，请先重试上传。');
          return false;
        }
      }

      const config = (window._activeConfig && window._activeConfig.config) || {};
      const themeCSS = await themeCSSForCopy();
      if (!themeCSS || copyAction.stale()) return false;
      const currentArtifact = currentCopyBody() + '\n' + (isFooterEnabledForCurrentArticle() ? _footerCopy : '');
      if (copyArtifactFingerprint(currentArtifact) !== artifactHash) {
        _lastCopiedHtml = '';
        showError('排版内容刚刚更新，请再次点击复制 HTML。');
        return false;
      }

      const html = inlineCopyHtml(sourceArtifact, themeCSS, config);
      const written = await runSerializedClipboardWrite(copyAction, async () => ({
        stale: false,
        ok: await copyText(html),
        method: 'Text',
      }));
      if (written.stale || copyAction.stale()) return false;
      const ok = written.ok;
      _lastCopiedHtml = ok ? html : '';
      logConv(ok ? 'info' : 'error', ok ? 'HTML 源码复制完成' : 'HTML 源码复制失败', {
        htmlSize: (html.length / 1024).toFixed(1) + 'KB',
        channel: (template && template.id) || 'unknown',
        ruleRevision: (window._activeConfig && (window._activeConfig.revision || window._activeConfig.version)) || undefined,
        artifactHash,
      });
      if (ok) setCopyFeedback('success', '已复制 HTML');
      else setCopyFeedback('danger', '复制失败');
      return ok;
    } finally {
      restoreCopyFlashIfNeeded(copyAction);
    }
  }

  async function copyEditedContentNow(source, options = {}) {
    copyActionGate.invalidate();
    const copyAction = copyActionGate.capture();
    const reprintMode = !!(options && options.reprint);

    if (!reprintMode) {
      if (window._activeRuleState && window._activeRuleState !== 'resolved') {
        _lastCopiedHtml = '';
        const message = '排版规则尚未加载成功，请点击顶部“重试加载”后再复制。';
        logConv('error', '复制已阻止：排版规则尚未由服务端确认', { state: window._activeRuleState, edited: true });
        showError(message);
        setCopyFeedback('danger', '规则未就绪');
        return { ok: false, blocked: true, reason: 'rule_not_ready', message };
      }

      if (_copyArtifactUnavailableReason) {
        _lastCopiedHtml = '';
        const message = _copyArtifactUnavailableReason;
        logConv('error', '复制已阻止：恢复会话缺少安全复制产物', { reason: 'degraded-session', edited: true });
        showError(message);
        setCopyFeedback('danger', '请重新导入');
        return { ok: false, blocked: true, reason: 'degraded_session', message };
      }
    }

    const sanitized = sanitizeEditedCopyHtml(source, { applyImageMap: _uploadedImageMap.size > 0 });
    let html = sanitized.html;
    const plainText = sanitized.plainText;

    if (!copyBodyHasMeaningfulContent(html)) {
      _lastCopiedHtml = '';
      const message = '当前正文内容为空，无法复制。';
      logConv('error', '复制已阻止：编辑正文为空', { reprintMode });
      if (reprintMode) restoreCopyFlashIfNeeded(copyAction);
      else clearCopyFlashToIdle(copyAction);
      return { ok: false, blocked: true, reason: 'empty_body', message };
    }

    const requiresWechatTransfer = reprintMode
      ? true
      : (_copyRequiresWechatImageTransfer || !!template.transferMmbiz);
    const pendingWechatSrcs = requiresWechatTransfer ? findWechatImageSrcs(html) : [];
    if (pendingWechatSrcs.length > 0) {
      _lastCopiedHtml = '';
      const waiting = !!(_uploadPromise && !_uploadDone);
      const message = waiting
        ? '网站图片仍在转存，请稍后再复制'
        : (reprintMode ? '仍有微信图床图片未转存，暂不可复制' : '仍有微信图床图片未转存，请先重试上传');
      logConv(waiting ? 'warn' : 'error', waiting
        ? '网站图片仍在转存，请稍后再复制'
        : '仍有微信图床图片未转存，已阻止复制', {
        count: pendingWechatSrcs.length,
        first: pendingWechatSrcs[0].slice(0, 80),
        edited: true,
        reprintMode,
      });
      if (!reprintMode) {
        flashCopyFeedback(waiting ? 'pending' : 'danger', waiting ? '图片准备中' : '图片需重试', copyAction, { ms: 1600 });
      }
      return { ok: false, blocked: true, reason: waiting ? 'uploading' : 'wechat_images_untransferred', message };
    }

    const unsafeCopyRefs = findUnsafeCopyImageRefs(html, requiresWechatTransfer);
    if (unsafeCopyRefs.length > 0) {
      _lastCopiedHtml = '';
      const waiting = !!(_uploadPromise && !_uploadDone);
      const message = waiting
        ? '图片仍在准备，请稍后再复制'
        : '仍有未转存的本地或临时图片，请先重试上传';
      logConv(waiting ? 'warn' : 'error', waiting
        ? '图片仍在准备，已阻止复制缺图产物'
        : '仍有未转存的本地或临时图片，已阻止复制', {
        count: unsafeCopyRefs.length,
        first: unsafeCopyRefs[0].slice(0, 80),
        edited: true,
        reprintMode,
      });
      if (!reprintMode) {
        flashCopyFeedback(
          waiting ? 'pending' : 'danger',
          waiting ? '图片准备中' : '图片需重试',
          copyAction,
          waiting ? { until: _uploadPromise } : { ms: 1600 },
        );
      }
      return { ok: false, blocked: true, reason: waiting ? 'preparing_images' : 'unsafe_image_refs', message };
    }

    if (!reprintMode) {
      const config = (window._activeConfig && window._activeConfig.config) || {};
      const themeCSS = await themeCSSForCopy();
      if (copyAction.stale()) return { ok: false, blocked: true, reason: 'stale', message: '' };
      if (!themeCSS) {
        clearCopyFlashToIdle(copyAction);
        return { ok: false, blocked: true, reason: 'style_unavailable', message: '排版样式未就绪，请重试' };
      }
      html = withPasteTail(inlineCopyHtml(html, themeCSS, config));
    }

    const written = await writeRichClipboard(copyAction, html, plainText);
    if (written.stale || copyAction.stale()) return { ok: false, blocked: true, reason: 'stale', message: '' };
    const { ok, method } = written;

    _lastCopiedHtml = ok ? html : '';
    const imgCount = (html.match(/<img[\s>]/gi) || []).length;
    logConv(ok ? 'info' : 'error', ok ? '编辑正文复制完成' : '编辑正文复制失败', {
      method,
      htmlSize: (html.length / 1024).toFixed(1) + 'KB',
      textChars: plainText.length,
      imgCount,
      edited: true,
      reprintMode,
      channel: (template && template.id) || 'unknown',
    });
    if (reprintMode) restoreCopyFlashIfNeeded(copyAction);
    else clearCopyFlashToIdle(copyAction);
    return {
      ok,
      blocked: false,
      reason: ok ? 'copied' : 'clipboard_failed',
      message: ok ? '' : '复制失败，请重试',
    };
  }

  // 复制进行中页面不许离开、不许清空（hasUnsavedWork 读 copying）；并发连点按计数收口。
  function trackCopying(run) {
    _copyingCount += 1;
    setChrome({ copying: true });
    try {
      return Promise.resolve(run()).finally(() => {
        _copyingCount = Math.max(0, _copyingCount - 1);
        if (_copyingCount === 0) setChrome({ copying: false });
      });
    } catch (error) {
      _copyingCount = Math.max(0, _copyingCount - 1);
      if (_copyingCount === 0) setChrome({ copying: false });
      throw error;
    }
  }
  const copyContent = () => trackCopying(copyContentNow);
  const copyEditedContent = (source, options) => trackCopying(() => copyEditedContentNow(source, options));
  const copyHTMLSource = () => trackCopying(copyHTMLSourceNow);

  function hasUnsavedWork() {
    const state = chrome();
    return !!(
      state.copying
      || _articleInputPending
      || (_uploadPromise && !_uploadDone)
      || state.processing
      || state.view !== 'empty'
      || String(state.input && state.input.text || '').trim()
    );
  }

  function clearArticle() {
    copySession.resetForNewArticle();
    _articleInputPending = false;
    clearQueuedInputRerender();
    _moreArticlesCopyJob = null;
    _articleHtml = '';
    _articleCopy = '';
    _footerHtml = '';
    _footerCopy = '';
    _preparedClipboardArtifact = null;
    _lastCopiedHtml = '';
    _failedSrcs = [];
    _uploadPromise = null;
    _uploadDone = false;
    _copyArtifactUnavailableReason = '';
    _uploadedImageMap = new Map();
    _lazyImageOriginMap = new Map();
    _articleBodyOnly = false;
    _articleSession = null;
    resetRetryUploadUI();
    window._articleMeta = {};
    window._articleFooterProfile = null;
    window._footerVisibilityOverride = undefined;
    window._articleArtifactOverride = undefined;
    _lastRenderInput = null;
    bindPreviewActions({ visible: false });
    resetImportEntry();
    resetCopyFeedback();
    if (contentArea) contentArea.innerHTML = '';
    setChrome({ view: 'empty', bodyOnly: false, title: '', status: '', layoutNotice: '', error: '' });
    dispatchArticleEvent(EDITOR_EVENTS.cleared);
  }

  function updateThemePreview(config) {
    if (contentArea) applyThemeVars(contentArea, config);
  }

  // ---- Session snapshot（草稿：刷新、换账号、换编辑器后接着用） ----
  // 引擎里的复制产物（_articleCopy 等）是复制的真相，预览 DOM 是预览的真相，两样都要存，
  // 否则恢复后会出现「预览有、复制空」或反过来。dom 一栏沿用旧字段名，旧草稿照样能恢复。
  function captureSnapshot() {
    const state = chrome();
    const hasPreview = state.view !== 'empty';
    const session = clonePlain(_articleSession);
    // 卸载时活锚点可能已脱离预览，取最近一次提交的记录。
    const proof = siteProofs.get(_articleSession);
    if (session?.result && proof) {
      const lost = lostManualProofRows(proof.rows);
      if (lost.size) Object.assign(session.result, proofRowState(lost));
      else {
        delete session.result.lostProofRows;
        delete session.result.proofParts;
      }
    }
    return {
      schema_version: 1,
      timestamp: Date.now(),
      closure_state: {
        article_html: _articleHtml,
        article_copy: currentCopyBody(),
        footer_html: _footerHtml,
        footer_copy: _footerCopy,
        copy_unavailable_reason: _copyArtifactUnavailableReason,
        is_repost: _isRepost,
        source_is_docx: _sourceIsDocx,
        article_body_only: _articleBodyOnly,
        copy_requires_wechat_image_transfer: _copyRequiresWechatImageTransfer,
        failed_srcs: _failedSrcs ? _failedSrcs.slice() : [],
        ...(copiesToFoodTalksCms() ? {
          uploaded_image_map: Object.fromEntries(_uploadedImageMap),
          lazy_image_origin_map: Object.fromEntries(_lazyImageOriginMap),
        } : {}),
        upload_done: _uploadDone,
        // 手改稿另存了原始输入。当前输入与会话共用时只写一份，避免三次序列化 Word 图片缓存。
        last_render_input: _articleSession?.originalInput && _articleSession.input === _lastRenderInput
          ? null : clonePlain(_lastRenderInput),
        article_session: session,
      },
      dom: {
        content_area_html: contentArea ? contentArea.innerHTML : '',
        content_area_style: contentArea ? (contentArea.getAttribute('style') || '') : '',
        title_input_value: state.title || '',
        article_title_text: state.title || '',
        date_text: state.date || '',
        preview_visible: hasPreview,
        empty_visible: !hasPreview,
        footer_visible: hasPreview && !state.bodyOnly,
        has_preview_class: hasPreview,
        article_text_preview: hasPreview && !!state.bodyOnly,
        stats_text: state.status || '',
        preview_scroll_top: (host.previewScroll && host.previewScroll.scrollTop) || 0,
        import_input_value: (state.input && state.input.text) || '',
        import_input_links: (state.input && Array.isArray(state.input.links)) ? state.input.links.slice() : [],
      },
    };
  }

  function restoredImportInputValue(dom, closureState) {
    if (Object.prototype.hasOwnProperty.call(dom, 'import_input_value')) {
      return dom.import_input_value || '';
    }
    const input = (closureState && (closureState.last_render_input || (closureState.article_session || {}).input)) || null;
    if (
      input &&
      input.kind === 'md' &&
      !input.isRepost &&
      !input.sourceIsDocx &&
      !input.title &&
      typeof input.payload === 'string'
    ) {
      return input.payload;
    }
    return '';
  }

  function restoreSnapshot(snap) {
    if (!snap || snap.schema_version !== 1) return false;
    const cs = snap.closure_state || {};
    const dom = snap.dom || {};
    // 旧版的纯文字结果已不再生成；这种草稿不恢复，当没有草稿。
    if (cs.plain_text_copy != null || dom.plain_text_preview) return false;
    _articleHtml = cs.article_html || '';
    _articleCopy = cs.article_copy || '';
    _footerHtml = cs.footer_html || '';
    _footerCopy = copySafeFooterAfterImagePreparation(cs.footer_copy || '');
    copySession.resetForNewArticle();
    _articleInputPending = false;
    clearQueuedInputRerender();
    const restoredCopyMissing = !!dom.preview_visible && !String(_articleCopy || '').trim();
    _copyArtifactUnavailableReason = String(
      cs.copy_unavailable_reason
        || snap.degraded_reason
        || ((snap.degraded || restoredCopyMissing) ? '文章内容过大，仅恢复了预览。请重新导入后再复制。' : '')
    );
    _isRepost = !!cs.is_repost;
    _sourceIsDocx = !!cs.source_is_docx;
    _articleBodyOnly = !!cs.article_body_only || !!dom.article_text_preview;
    _copyRequiresWechatImageTransfer = !!cs.copy_requires_wechat_image_transfer || (copiesToFoodTalksCms() && !!template.transferMmbiz);
    _failedSrcs = cs.failed_srcs || [];
    _uploadedImageMap = new Map();
    _lazyImageOriginMap = new Map();
    if (copiesToFoodTalksCms()) {
      recordLazyImageOrigins(cs.lazy_image_origin_map);
      mergeUploadedImageMap(cs.uploaded_image_map);
    }
    _uploadDone = !!cs.upload_done;
    _uploadPromise = null;
    _moreArticlesCopyJob = null;
    _articleSession = cs.article_session || null;
    _lastRenderInput = cs.last_render_input || (_articleSession?.originalInput && _articleSession.input) || null;
    window._articleMeta = (_articleSession && _articleSession.articleMeta) || {};
    window._articleFooterProfile = (_articleSession && _articleSession.articleFooterProfile) || null;
    window._footerVisibilityOverride = normalizeFooterVisibilityOverride(_articleSession && _articleSession.footerVisibilityOverride);
    window._articleArtifactOverride = normalizeArticleArtifactOverride(_articleSession && _articleSession.articleArtifactOverride);
    if (!_articleSession && _lastRenderInput) {
      _articleSession = {
        input: _lastRenderInput,
        title: dom.title_input_value || dom.article_title_text || '',
        articleHtml: _articleHtml,
        footerHtml: _footerHtml,
        stats: dom.stats_text || '',
        sourceIsDocx: _sourceIsDocx,
        bodyOnly: _articleBodyOnly,
      };
    }
    if (_articleSession) {
      if (Object.prototype.hasOwnProperty.call(_articleSession, 'uploadedImageMap')) {
        delete _articleSession.uploadedImageMap;
      }
      prepareRestoredCheck(_articleSession);
      const restoredId = Number(_articleSession.articleId || (_articleSession.input && _articleSession.input.articleId) || 0) || ++_articleSeq;
      if (restoredId > _articleSeq) _articleSeq = restoredId;
      _articleSession.articleId = restoredId;
      if (_articleSession.input) _articleSession.input.articleId = restoredId;
    }
    reconcileFailedImageRefs();
    if (contentArea) {
      contentArea.innerHTML = dom.content_area_html || '';
      adoptPreviewContent(contentArea, _articleBodyOnly || !isFooterEnabledForCurrentArticle() ? '' : _footerHtml);
      if (dom.content_area_style) contentArea.setAttribute('style', dom.content_area_style);
      else contentArea.removeAttribute('style');
    }
    if (_articleSession?.result && copiesToFoodTalksCms() && contentArea?.ownerDocument?.createTreeWalker) {
      bindSiteProof(_articleSession);
    }
    bindPreviewActions({ visible: !!dom.preview_visible, bodyOnly: _articleBodyOnly });
    resetImportEntry();
    resetRetryUploadUI();
    resetCopyFeedback();
    const restoredDate = dom.date_text || '';
    setChrome({
      view: dom.preview_visible ? 'article' : 'empty',
      bodyOnly: !!dom.article_text_preview,
      title: dom.article_title_text || dom.title_input_value || '',
      ...(restoredDate ? { date: restoredDate } : {}),
      status: settledSidebarStatus(dom.stats_text || ''),
      layoutNotice: _articleSession?.result?.layoutNotice || '',
      error: '',
      input: {
        text: restoredImportInputValue(dom, cs),
        links: Array.isArray(dom.import_input_links) ? dom.import_input_links.slice() : [],
      },
    });
    if (host.previewScroll) host.previewScroll.scrollTop = dom.preview_scroll_top || 0;
    if (dom.article_text_preview) {
      dispatchArticleEvent(EDITOR_EVENTS.textReady, { snapshot: snap });
    } else {
      dispatchArticleEvent(EDITOR_EVENTS.restored, { snapshot: snap });
    }
    if (_copyArtifactUnavailableReason) showError(_copyArtifactUnavailableReason);
    // 草稿是别的模板排的（例如另一个标签页把载体切成了贴图）：按现在的模板从原文重排，预览、复制与载体一致。
    const needsTemplateRerender = !!(_articleSession && _articleSession.templateId && _articleSession.templateId !== template.id);
    if (needsTemplateRerender) {
      Promise.resolve(_engineRerender()).catch(err => console.error('[engine] restore rerender failed:', err));
    } else if (!_copyArtifactUnavailableReason && !_articleBodyOnly && dom.preview_visible) {
      const includeFooter = isFooterEnabledForCurrentArticle();
      const currentCopyHtml = _articleCopy + '\n' + (includeFooter ? _footerCopy : '');
      const transferMmbiz = _copyRequiresWechatImageTransfer || !!template.transferMmbiz;
      const skipUpload = !transferMmbiz && !!window._skipUpload && _sourceIsDocx;
      const pendingWechat = transferMmbiz ? findWechatImageSrcs(currentCopyHtml) : [];
      const pendingUnsafe = findUnsafeCopyImageRefs(currentCopyHtml, transferMmbiz);
      const hasPendingData = !skipUpload && /<img\b[^>]*\bsrc=(["'])data:image\//i.test(currentCopyHtml);
      const hasPendingUpload = pendingWechat.length > 0 || pendingUnsafe.length > 0 || hasPendingData;

      if (!_uploadDone) {
        if (hasPendingUpload) {
          if (_failedSrcs.length > 0) markFailedImages(_failedSrcs);
          startBackgroundImagePreparation({ stableStats: settledSidebarStatus(dom.stats_text || '') });
        } else {
          _uploadDone = true;
          markFailedImages([]);
          resetRetryUploadUI();
        }
      } else {
        const missingRefs = transferMmbiz
          ? Array.from(new Set([..._failedSrcs, ...pendingWechat, ...pendingUnsafe]))
          : _failedSrcs;
        reconcileFailedImageRefs(missingRefs);
        if (_failedSrcs.length > 0) {
          markFailedImages(_failedSrcs);
          setChrome({ retry: { visible: true, busy: false } });
        } else {
          markFailedImages([]);
          resetRetryUploadUI();
        }
      }
    }
    return true;
  }

  return {
    // 导入
    handleText,
    handleBlocks,
    handleFile: handleExternalFile,
    importArticleInput,
    uploadFiles: files => handleUploadFiles(files, { isRepost: false }),
    // 重排与覆盖
    rerender: options => _engineRerender(options),
    rerenderWithStatus: (options = {}) => _engineRerender({ ...options, __detailedOutcome: true }),
    switchTemplate,
    setFooterVisibilityOverride,
    setArticleArtifactOverride,
    setArticleFooterProfileOverride,
    setArticleStrategy,
    setArticleRepost,
    setTextFixes,
    captureManualUndo,
    updateThemePreview,
    getArticleSession: () => _articleSession,
    getLastRenderInput: () => _lastRenderInput,
    invalidatePendingWork: invalidatePendingArticleWork,
    // 页脚与更多文章（预览出来以后才有）
    updateFooter: html => (typeof updateFooter === 'function' ? updateFooter(html) : undefined),
    updateMoreArticles: cards => updateMoreArticles(cards),
    getArticleImageSrcs: () => getArticleImageSrcs(),
    // 复制、重试、清空
    copyContent,
    copyEditedContent,
    syncSiteProofHistory,
    syncFailedImageMarks: () => markFailedImages(_failedSrcs),
    copyHTMLSource,
    retryUpload,
    clearArticle,
    hasUnsavedWork,
    getClipboardHtml: () => _lastCopiedHtml,
    getConvLog: () => JSON.parse(JSON.stringify(_convLog)),
    // 草稿
    captureSnapshot,
    restoreSnapshot,
    // 离开编辑器：作废在途工作、不再听规则就绪
    destroy() {
      if (proofObserver) {
        proofObserver.disconnect();
        contentArea.removeEventListener('beforeinput', beforeProofInput, true);
        contentArea.removeEventListener('paste', beforeProofInput, true);
        contentArea.removeEventListener('input', flushProofChanges, true);
        contentArea.removeEventListener('focusout', flushProofChanges, true);
        contentArea.removeEventListener('fbif:recheck-inline-text', recheckInlineText);
      }
      window.removeEventListener(EDITOR_EVENTS.rulesReady, onRulesReady);
      invalidatePendingArticleWork();
    },
  };
}
