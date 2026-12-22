const assetQuery = new URL(import.meta.url).search;
const { authFetch, feishuGrantURL } = await import('./auth-session.js' + assetQuery);
import { createImportProgressTracker } from './import-progress.js';
const { BASE, stripBuildVersionSearch } = await import('./site-base.js' + assetQuery);
const { EDITOR_EVENTS } = await import('./events.js' + assetQuery);

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FEISHU_DOCUMENT_HOST_SUFFIXES = ['feishu.cn', 'larkoffice.com', 'larksuite.com'];

// These are workflow work units, not a time estimate. Each phase advances only
// from a real server/client done÷total value; weights reflect the amount of
// independently verifiable work in that phase (bytes, ZIP entries, images, or
// parser/commit gates). Unknown totals deliberately hold still.
const SERVER_EXPORT_PHASES = [
  { id: 'resolve', weight: 1 },
  { id: 'create', weight: 1 },
  { id: 'export_wait', weight: 1 },
  { id: 'download', weight: 4 },
  { id: 'optimize', weight: 4 },
  { id: 'image_enumerate', weight: 2 },
  { id: 'image_upload', weight: 6 },
  { id: 'image_map', weight: 3 },
  { id: 'finalize', weight: 1 },
];
const SERVER_EXPORT_PHASE_IDS = SERVER_EXPORT_PHASES.map(phase => phase.id);
const FEISHU_IMPORT_PHASES = [
  ...SERVER_EXPORT_PHASES,
  { id: 'result-download', weight: 4 },
  { id: 'rules', weight: 1 },
  { id: 'parse', weight: 6 },
  { id: 'render', weight: 4 },
  { id: 'session', weight: 4 },
  { id: 'materialize', weight: 6 },
  { id: 'decode', weight: 6 },
  { id: 'refresh', weight: 3 },
  { id: 'copy-transfer', weight: 6 },
  { id: 'theme', weight: 1 },
  { id: 'preview-commit', weight: 2 },
  { id: 'copy-commit', weight: 3 },
];

const SERVER_PHASE_STATUS = {
  resolve: '正在确认飞书文档…',
  create: '正在创建 Word 导出任务…',
  export_wait: '飞书正在生成 Word…',
  download: '正在从飞书接收 Word…',
  optimize: '正在优化 Word 文档…',
  image_enumerate: '正在核对正文图片…',
  image_upload: '正在准备正文图片…',
  image_map: '正在写入图片索引…',
  finalize: 'Word 已生成，正在交给排版引擎…',
};

// 飞书导入的总进度：服务端导出各阶段 + 引擎排版各阶段，按真实 done÷total 加权（onChange 收快照，界面画进度条）。
export function createFeishuImportProgressTracker({ onChange = () => {} } = {}) {
  return createImportProgressTracker({
    phases: FEISHU_IMPORT_PHASES,
    onChange,
  });
}

// 服务端回的进度、结果地址已按这次请求带上 BASE（api/feishu_export_jobs.go 的 forRequest）。
function safeExportJobPath(value, fallback) {
  const path = String(value || '').trim();
  const rest = path.startsWith(BASE) ? path.slice(BASE.length) : '';
  if (/^api\/feishu\/docs\/export\/jobs\/[A-Za-z0-9_-]+(?:\/result)?$/.test(rest)) {
    return path;
  }
  return fallback;
}

export function parseFeishuMention(value) {
  const normalized = String(value || '').trimStart();
  if (!normalized.startsWith('@')) return null;
  return normalized.slice(1).trim();
}

function isOfficialFeishuDocumentHost(hostname) {
  const normalized = String(hostname || '').toLowerCase().replace(/\.$/, '');
  return FEISHU_DOCUMENT_HOST_SUFFIXES.some(suffix => (
    normalized === suffix || normalized.endsWith(`.${suffix}`)
  ));
}

export function parseFeishuDocumentUrl(value) {
  const raw = String(value || '').trim();
  if (!raw || /\s/.test(raw)) return null;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== 'https:'
    || parsed.username
    || parsed.password
    || parsed.port
    || !isOfficialFeishuDocumentHost(parsed.hostname)
  ) return null;
  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length !== 2) return null;
  const pathKind = String(segments[0] || '').toLowerCase();
  const type = pathKind === 'docs' ? 'doc' : pathKind;
  const token = String(segments[1] || '');
  if (
    !['doc', 'docx', 'wiki'].includes(type)
    || !/^[A-Za-z0-9_-]{4,128}$/.test(token)
  ) return null;
  return { token, type, title: '飞书文档', url: parsed.href };
}

function responseErrorMessage(payload, fallback) {
  if (payload?.code === 'feishu_login_required') return '飞书云文档功能需要用 FBIF 的飞书账号登录';
  if (payload?.code === 'feishu_grant_required') return '要先授权飞书';
  if (payload?.code === 'authentication_required') return '登录状态已失效，请重新登录';
  if (payload?.code === 'login_service_unavailable') return '登录服务暂时连不上，请稍后重试';
  if (payload?.code === 'feishu_export_timeout') return '飞书生成 Word 超时，请稍后重试';
  if (payload?.code === 'feishu_export_too_large') return '文档或图片过多，飞书无法导出，请精简后重试';
  if (payload?.code === 'feishu_document_permission_denied') return '当前账号没有导出这篇文档的权限';
  if (payload?.code === 'feishu_document_not_found') return '文档已删除或不存在';
  return payload?.error || fallback;
}

// 抛出的错误带上服务端 code，界面据此区分「飞书授权失效」等需要用户动作的情况。
function responseError(payload, fallback) {
  const error = new Error(responseErrorMessage(payload, fallback));
  if (payload?.code) error.code = String(payload.code);
  return error;
}

async function readError(response, fallback) {
  const payload = await response.json().catch(() => null);
  return responseError(payload, fallback);
}

function filenameFromDisposition(header, fallbackTitle) {
  const value = String(header || '');
  const encoded = value.match(/filename\*=UTF-8''([^;]+)/i);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      // Fall through to the safe title.
    }
  }
  const plain = value.match(/filename="?([^";]+)"?/i);
  if (plain && plain[1] && plain[1] !== 'feishu-document.docx') return plain[1].trim();
  const title = String(fallbackTitle || '飞书文档').trim().replace(/[\r\n/\\]/g, ' ');
  return `${title || '飞书文档'}.docx`;
}

function formatModifiedAt(raw) {
  if (!raw) return '';
  const value = new Date(raw);
  if (Number.isNaN(value.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(value);
}

function isFeishuCapable(user) {
  return user?.auth_mode === 'feishu' && user?.capabilities?.feishu_documents === true;
}

export async function readResponseBlobWithProgress(response, {
  BlobCtor = globalThis.Blob,
  onProgress = () => {},
} = {}) {
  const total = Number(response?.headers?.get?.('Content-Length')) || 0;
  const reader = response?.body?.getReader?.();
  if (!reader || typeof BlobCtor !== 'function') {
    const blob = await response.blob();
    onProgress({ loaded: blob.size, total: total || blob.size });
    return blob;
  }

  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value?.byteLength) continue;
    chunks.push(value);
    loaded += value.byteLength;
    onProgress({ loaded, total });
  }
  return new BlobCtor(chunks, {
    type: response.headers.get('Content-Type') || DOCX_MIME,
  });
}

// 飞书文档导入（红线 31）：导入框里打 `@关键词` 搜飞书云文档，或直接粘飞书文档链接；选中后服务端导出 Word、
// 引擎当上传的 Word 排。只走导出任务 + 长等待，不碰界面：搜索面板、选中的文档、出错提示都在 state() 里，
// 每变一次调 onChange，编辑器照它画。
//   handleFile(file, opts)  引擎的上传入口，排好返回 true
//   createProgressTracker() 总进度（createFeishuImportProgressTracker）
//   onImported()            排好了，导入框清空
//   onProgressHidden()      导入作废，收起进度条
export function createFeishuDocumentImport({
  windowRef = globalThis.window,
  user,
  fetchImpl,
  FileCtor = globalThis.File,
  BlobCtor = globalThis.Blob,
  AbortControllerCtor = globalThis.AbortController,
  createProgressTracker,
  handleFile,
  getAccountID = () => '',
  onArticleIntent = () => {},
  onImported = () => {},
  onProgressHidden = () => {},
  onChange = () => {},
  debounceMs = 240,
} = {}) {
  const capable = isFeishuCapable(user);
  let generation = 0;
  let timer = null;
  let destroyed = false;
  let activeExportController = null;
  let activeProgressTracker = null;
  let activeExportJobURL = '';
  // panel：null 不显示；{ kind:'message', title, detail, tone } | { kind:'results', query, documents, activeIndex }
  //        | { kind:'login', title, detail, linkText, href }
  // selection：null | { title, status }，选中后正在导出的那篇。
  let state = { capable, panel: null, selection: null };

  const doFetch = fetchImpl
    ? (url, options) => fetchImpl(url, options)
    : (url, options) => authFetch(url, options);

  function set(patch) {
    state = { ...state, ...patch };
    onChange(state);
  }

  function stale(ticket, accountID) {
    return destroyed || ticket !== generation || String(getAccountID() || '') !== accountID;
  }

  function hidePanel() {
    if (state.panel) set({ panel: null });
  }

  function message(title, detail = '', tone = '') {
    set({ panel: { kind: 'message', title, detail, tone } });
  }

  function login(title, detail, linkText, href) {
    set({ panel: { kind: 'login', title, detail, linkText, href } });
  }

  function currentReturnTo() {
    const location = windowRef?.location;
    const stripped = stripBuildVersionSearch(location?.search || '');
    return `${location?.pathname || BASE + 'mp/fbif'}${stripped.search}`;
  }

  // 不是用 FBIF 飞书登录的（账号密码、别家企业）：改用飞书登录，登录中心认完回到这页。
  function renderLocked(action = '搜索') {
    login(
      `${action}飞书文档需要用 FBIF 的飞书账号登录`,
      '仍可上传文件、粘贴正文和文章链接。',
      '改用飞书登录',
      `${BASE}auth/feishu/fbif/login?next=${encodeURIComponent(currentReturnTo())}`,
    );
  }

  // 还没授权飞书，或授权被撤销、知识库权限不够：去授权一次，之后服务端自动续期。
  function renderGrant(error) {
    const wiki = error?.code === 'feishu_wiki_access_denied';
    login(
      wiki ? '飞书拒绝访问这篇知识库文档' : '要先授权飞书',
      wiki ? error.message : '授权一次，之后自动续期。',
      wiki ? '重新授权飞书…' : '授权飞书…',
      feishuGrantURL(windowRef),
    );
  }

  function needsGrant(error) {
    return error?.code === 'feishu_grant_required' || error?.code === 'feishu_wiki_access_denied';
  }

  // 服务端每推进一个阶段就会提高 job 的 version，前端据此把真实 done/total
  // 折算进加权总进度。未知分母的阶段故意不动，不编造百分比。
  function updateServerProgress(tracker, status) {
    if (!tracker || !status) return;
    const phase = String(status.phase || '').trim();
    const phaseIndex = SERVER_EXPORT_PHASE_IDS.indexOf(phase);
    if (phaseIndex >= 0) {
      for (let index = 0; index < phaseIndex; index++) {
        tracker.completePhase(SERVER_EXPORT_PHASE_IDS[index]);
      }
      tracker.updatePhase(phase, status.done, status.total, {
        status: SERVER_PHASE_STATUS[phase] || '正在生成 Word…',
      });
    } else if (phase && phase !== 'queued') {
      // Tests and future API versions can expose a finer-grained phase. A
      // custom tracker may know it; the production tracker keeps the same
      // honest export_wait denominator when it does not.
      try {
        tracker.updatePhase(phase, status.done, status.total, {
          status: '飞书正在生成 Word…',
        });
      } catch {
        tracker.updatePhase('export_wait', status.done, status.total, {
          status: '飞书正在生成 Word…',
        });
      }
    } else {
      tracker.updatePhase('resolve', 0, 0, { status: '任务已创建，等待处理…' });
    }
    if (status.state === 'completed') {
      for (const id of SERVER_EXPORT_PHASE_IDS) {
        tracker.completePhase(id, {
          status: id === 'finalize' ? SERVER_PHASE_STATUS.finalize : undefined,
        });
      }
    }
  }

  async function cancelExportJob(jobURL) {
    if (!jobURL) return;
    try {
      await doFetch(jobURL, { method: 'DELETE' });
    } catch {
      // Best effort: the request AbortController already prevents stale UI
      // commits, while the server independently expires abandoned jobs.
    }
  }

  // 异步导出作业：创建后用 long-poll(?after=version&wait_ms) 等服务端推进，
  // 有新进度立刻返回，不是定时轮询——所以进度实时且不额外等待。
  async function startExportJob(document, controller, tracker, ticket, accountID) {
    const created = await doFetch(BASE + 'api/feishu/docs/export/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller?.signal,
      body: JSON.stringify({
        token: document.token,
        type: document.type,
        title: document.title,
        url: document.url || undefined,
      }),
    });
    if (!created.ok) throw await readError(created, '飞书文档导入失败');
    const initial = await created.json();
    if (stale(ticket, accountID)) return null;
    const jobID = String(initial.job_id || '');
    if (!/^[A-Za-z0-9_-]+$/.test(jobID)) throw new Error('飞书导出任务信息无效，请重试');
    const fallbackStatusURL = `${BASE}api/feishu/docs/export/jobs/${encodeURIComponent(jobID)}`;
    const statusURL = safeExportJobPath(initial.status_url, fallbackStatusURL);
    const resultURL = safeExportJobPath(initial.result_url, `${statusURL}/result`);
    activeExportJobURL = statusURL;
    let status = initial;
    for (;;) {
      if (stale(ticket, accountID)) return null;
      updateServerProgress(tracker, status);
      if (status.state === 'completed') break;
      if (status.state === 'failed' || status.state === 'canceled') {
        throw responseError(status, '飞书文档导入失败');
      }
      const after = Math.max(0, Number(status.version) || 0);
      const response = await doFetch(`${statusURL}?after=${after}&wait_ms=25000`, {
        method: 'GET',
        signal: controller?.signal,
      });
      if (!response.ok) throw await readError(response, '读取导入进度失败');
      status = await response.json();
    }
    if (stale(ticket, accountID)) return null;
    const result = await doFetch(safeExportJobPath(status.result_url, resultURL), {
      method: 'GET',
      signal: controller?.signal,
    });
    if (!result.ok) throw await readError(result, '获取 Word 文档失败');
    return result;
  }

  async function chooseDocument(document, ticket = ++generation) {
    const accountID = String(getAccountID() || '');
    if (activeExportController) activeExportController.abort();
    if (activeProgressTracker) activeProgressTracker.cancel('superseded');
    if (activeExportJobURL) void cancelExportJob(activeExportJobURL);
    const controller = typeof AbortControllerCtor === 'function' ? new AbortControllerCtor() : null;
    activeExportController = controller;
    const tracker = createProgressTracker();
    activeProgressTracker = tracker;
    activeExportJobURL = '';
    let completed = false;
    onArticleIntent({ source: 'feishu-doc-import', document });
    set({ panel: null, selection: { title: document?.title || '飞书文档', status: '正在从飞书生成 Word…' } });
    tracker.updatePhase('resolve', 0, 0, { status: '正在创建飞书导入任务…' });
    try {
      const response = await startExportJob(document, controller, tracker, ticket, accountID);
      if (!response) return false;
      if (stale(ticket, accountID)) return false;
      set({ selection: { ...state.selection, status: 'Word 已生成，正在接收正文…' } });
      const blob = await readResponseBlobWithProgress(response, {
        BlobCtor,
        onProgress({ loaded, total }) {
          if (stale(ticket, accountID)) return;
          tracker.updatePhase('result-download', loaded, total, {
            status: total > 0
              ? `正在接收 Word ${Math.round((loaded / total) * 100)}%`
              : `正在接收 Word ${Math.max(1, Math.round(loaded / 1024))} KB`,
          });
        },
      });
      if (stale(ticket, accountID)) return false;
      tracker.completePhase('result-download', { status: 'Word 已接收，正在解析…' });
      set({ selection: { ...state.selection, status: 'Word 已生成，正在排版…' } });
      const filename = filenameFromDisposition(response.headers.get('Content-Disposition'), document.title);
      const file = new FileCtor([blob], filename, { type: DOCX_MIME });
      if (stale(ticket, accountID)) return false;
      const rendered = await handleFile(file, {
        isRepost: false,
        source: 'feishu-doc-import',
        importProgress: tracker,
        activationDelayMs: 0,
        signal: controller?.signal,
        isStale: () => stale(ticket, accountID),
        sourceDocument: {
          token: document.token,
          type: document.type,
          title: document.title,
          url: document.url || '',
        },
      });
      if (stale(ticket, accountID)) return false;
      if (rendered !== true) {
        throw new Error('文档解析或排版失败，请检查文档后重试');
      }
      set({ selection: null });
      onImported();
      completed = true;
      return true;
    } catch (error) {
      if (stale(ticket, accountID)) return false;
      tracker.cancel('failed');
      if (activeProgressTracker === tracker) activeProgressTracker = null;
      onProgressHidden();
      set({ selection: null });
      if (needsGrant(error)) renderGrant(error);
      else message('导入失败', error?.message || '飞书文档导入失败', 'error');
      return false;
    } finally {
      if (activeExportController === controller) activeExportController = null;
      if (activeProgressTracker === tracker && completed) activeProgressTracker = null;
      if (completed) activeExportJobURL = '';
    }
  }

  async function search(query, ticket) {
    const accountID = String(getAccountID() || '');
    message('正在搜索飞书文档…', query, 'loading');
    try {
      const response = await doFetch(`${BASE}api/feishu/docs/search?q=${encodeURIComponent(query)}&limit=8`, {
        method: 'GET',
      });
      if (stale(ticket, accountID)) return;
      if (!response.ok) {
        throw await readError(response, '飞书文档搜索失败');
      }
      const payload = await response.json();
      if (stale(ticket, accountID)) return;
      const documents = (Array.isArray(payload.documents) ? payload.documents : []).map(document => ({
        ...document,
        modified_label: formatModifiedAt(document.modified_at),
      }));
      if (!documents.length) {
        message('没有找到对应文档', '请换一个文档名称或关键词。', 'empty');
        return;
      }
      set({ panel: { kind: 'results', query, documents, activeIndex: 0 } });
    } catch (error) {
      if (stale(ticket, accountID)) return;
      if (needsGrant(error)) renderGrant(error);
      else message('搜索失败', error?.message || '飞书文档搜索失败', 'error');
    }
  }

  function invalidate() {
    generation++;
    if (state.selection) set({ selection: null });
    if (activeProgressTracker) {
      activeProgressTracker.cancel('superseded');
      activeProgressTracker = null;
      // cancel() emits the tracker's last (<100) snapshot, so hide only after
      // that emission; otherwise a canceled import can make the bar reappear.
      onProgressHidden();
    }
    if (activeExportJobURL) {
      void cancelExportJob(activeExportJobURL);
      activeExportJobURL = '';
    }
    if (activeExportController) {
      activeExportController.abort();
      activeExportController = null;
    }
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  // 粘进来的是飞书文档链接：走飞书导入，返回 true；不是就返回 false，交给别的导入。
  function importValue(value) {
    const document = parseFeishuDocumentUrl(value);
    if (!document) return false;
    invalidate();
    if (!capable) {
      renderLocked('导入');
      return true;
    }
    void chooseDocument(document, ++generation);
    return true;
  }

  // 导入框里的字变了：`@` 开头就搜，别的收起面板。
  function input(value) {
    invalidate();
    const query = parseFeishuMention(value);
    if (query === null) {
      hidePanel();
      return;
    }
    if (!capable) {
      renderLocked();
      return;
    }
    if (!query) {
      message('搜索飞书云文档', '继续输入文档名称或关键词。', 'empty');
      return;
    }
    const ticket = generation;
    timer = setTimeout(() => {
      timer = null;
      search(query, ticket);
    }, debounceMs);
  }

  // 「飞书文档」入口：框空着就填上 `@` 开始搜（返回要填进框的字），框里已经是 `@…` 就接着搜。
  function openSearch(currentValue) {
    const value = String(currentValue || '');
    if (!value.trim()) return '@';
    if (parseFeishuMention(value) !== null) {
      input(value);
      return null;
    }
    message('搜索飞书云文档', '请先清空当前输入内容，再选择飞书文档。', 'empty');
    return null;
  }

  // 面板开着时的上下键、回车、Esc；接住了返回 true。
  function keydown(key) {
    const panel = state.panel;
    if (!panel) return false;
    if (key === 'Escape') {
      hidePanel();
      return true;
    }
    if (panel.kind !== 'results') return false;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      highlight(panel.activeIndex + (key === 'ArrowDown' ? 1 : -1));
      return true;
    }
    if (key === 'Enter') {
      choose(panel.activeIndex);
      return true;
    }
    return false;
  }

  function highlight(index) {
    const panel = state.panel;
    if (!panel || panel.kind !== 'results') return;
    const activeIndex = Math.max(0, Math.min(index, panel.documents.length - 1));
    if (activeIndex !== panel.activeIndex) set({ panel: { ...panel, activeIndex } });
  }

  function choose(index) {
    const panel = state.panel;
    const document = panel && panel.kind === 'results' ? panel.documents[index] : null;
    if (document) void chooseDocument(document, ++generation);
  }

  // 点了面板外面、或别的导入开始了：作废搜索和没排完的导入。
  function close() {
    invalidate();
    hidePanel();
  }

  // 取消正在导出的那篇，框里还是 `@…` 就接着搜。
  function cancelSelection(currentValue) {
    invalidate();
    if (parseFeishuMention(currentValue) !== null) input(currentValue);
  }

  function onExternalArticleInput(event) {
    if (event?.detail?.origin === 'feishu-doc-import') return;
    close();
  }

  windowRef?.addEventListener?.(EDITOR_EVENTS.inputStarted, onExternalArticleInput);

  return {
    state: () => state,
    input,
    openSearch,
    keydown,
    highlight,
    choose,
    close,
    cancelSelection,
    importValue,
    invalidate,
    destroy() {
      destroyed = true;
      invalidate();
      windowRef?.removeEventListener?.(EDITOR_EVENTS.inputStarted, onExternalArticleInput);
      set({ panel: null, selection: null });
    },
  };
}
