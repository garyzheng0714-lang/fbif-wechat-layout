// 左栏「AI 校对」卡：文章一排好就自动查错别字和风险（POST /api/article-check，与发布流水线同一套提示词和模型），
// 结果列在卡里、在预览里画波浪线，点「改正」把这一处换掉并重排，复制出去的就是改过的。卡片本身由编辑器照 state() 画。
//
// 2026-11-17 审核群里 Dudu：「可以在排版工具的页面加上这个错别字或者风险核查吗？这样在排版公众号的时候就可以
// 直接先修改了。」用户：「prompt这些都用一样的，模型也是」。
//
// 这篇是不是查过，只看没改过的标题和正文（引擎留在 session.result.sourceLines）：点了改正、换了规则重排都不重查；
// 改了哪几处记在引擎的 input.textFixes，新导入一篇自然清空。预览里的线用 CSS Custom Highlight 画，不动预览的
// DOM，所以不会进复制的内容：红波浪线是还没改的确定错误，橙波浪线是要核对的，灰虚线是待核的（展开那一栏才画）。

const assetQuery = new URL(import.meta.url).search;
const { authFetch } = await import('./auth-session.js' + assetQuery);
const { BASE } = await import('./site-base.js' + assetQuery);
const { articleText, fixHtmlLines, fixPlainText, locate, sameFix } = await import('./text-fixes.js' + assetQuery);
const { EDITOR_EVENTS } = await import('./events.js' + assetQuery);

const ENDPOINT = BASE + 'api/article-check';
// 几个等待（毫秒）。start：导入后紧跟着的规则重排、连着粘贴，只查最后一次；retries：断网、发版重启自己再试两次；
// gap：服务端没等就回了也不连着问。
const TIMING = { start: 1500, retries: [2000, 5000], gap: 1000 };
const GIVE_UP_AFTER = 12 * 60 * 1000;
const BLOCK_TAGS = 'p,div,section,h1,h2,h3,h4,h5,h6,li,td,th,blockquote,figcaption';
const FOOTER_MARKER = 'fbif-preview-footer';
const ERROR_TEXT = '校对没完成';

// 这篇没改过的标题和正文；贴图、粘贴的纯文字没有标题。
export function sessionSource(session) {
  if (!session) return null;
  const result = session.result || {};
  const lines = result.sourceLines || result.lines || [session.articleHtml || ''];
  const title = session.bodyOnly ? '' : String(result.sourceTitle != null ? result.sourceTitle : (session.title || ''));
  const text = articleText(lines);
  return text ? { title, text, lines } : null;
}

// 预览里的文字和每个字所在的节点：标题在前，正文到页脚标记为止；换了段、遇到 <br> 算换行。
function readPreview(titleEl, contentEl) {
  let text = '';
  const nodes = [];
  const offsets = [];
  const roots = [];
  if (titleEl) roots.push(titleEl);
  for (const child of (contentEl ? contentEl.childNodes : [])) {
    if (child.nodeType === 8 && child.nodeValue === FOOTER_MARKER) break;
    roots.push(child);
  }
  const breakLine = () => { text += '\n'; nodes.push(null); offsets.push(0); };
  let lastBlock = null;
  const take = node => {
    if (node.nodeType === 3) {
      const block = node.parentElement && node.parentElement.closest(BLOCK_TAGS);
      if (block !== lastBlock && text) breakLine();
      lastBlock = block;
      for (let i = 0; i < node.nodeValue.length; i++) { text += node.nodeValue[i]; nodes.push(node); offsets.push(i); }
    } else if (node.nodeType === 1) {
      if (node.tagName === 'BR') breakLine();
      node.childNodes.forEach(take);
    }
  };
  roots.forEach(root => { if (text) breakLine(); lastBlock = null; take(root); });
  return { text, nodes, offsets };
}

// 「AI 校对」卡的逻辑：自动开查、重试、改正与撤销、在预览里画线；卡片怎么画交给编辑器，照 state() 画，每变一次调 onChange。
// state()：null 不出卡；否则 { status, error, busy, fixes:[{ wrong, correct, evidence, spot, done, fixable }],
//   issues:[{ reason, evidence, block }], notes:[同 issues], openCount }。status：checking | verifying | done | failed。
// titleEl / contentEl 给函数（预览换了节点也找得到），只读它们的字、不改 DOM。
export function createArticleCheck({
  getTitleEl = () => null,
  getContentEl = () => null,
  getSession,
  getSiteDraft,
  setTextFixes,
  onChange = () => {},
  fetchImpl = authFetch,
  windowRef = window,
  timing = {},
}) {
  const { start: startDelay, retries: retryDelays, gap } = { ...TIMING, ...timing };
  const highlights = windowRef.CSS && windowRef.CSS.highlights && typeof windowRef.Highlight === 'function' ? windowRef.CSS.highlights : null;
  // job：{ key, title, text, lines, view, retry, abort }；view 是服务端回的那份，null 是还没回。
  let job = null;
  let startTimer = 0;
  let focusTimer = 0;
  let busy = false; // 改正、撤销正在重排
  let notesOpen = false;
  let state = null;
  let ranges = { fixes: [], issues: [], notes: [] };

  const sleep = ms => new Promise(resolve => windowRef.setTimeout(resolve, ms));

  function appliedFixes() {
    const session = getSession();
    return (session && session.result && session.result.appliedTextFixes) || [];
  }

  function isApplied(fix) {
    return appliedFixes().some(done => sameFix(done, fix));
  }

  function stop() {
    windowRef.clearTimeout(startTimer);
    if (job && job.abort) job.abort.abort();
  }

  function clear() {
    stop();
    job = null;
    render();
  }

  // 文章换了才重查；同一篇只刷新卡片和预览里的线。
  function sync() {
    const source = sessionSource(getSession());
    if (!source) { clear(); return; }
    const key = source.title + '\u0000' + source.text;
    if (job && job.key === key) { job.lines = source.lines; render(); return; }
    stop();
    job = { key, ...source, view: null, retry: false, abort: new AbortController() };
    render();
    const mine = job;
    startTimer = windowRef.setTimeout(() => { run(mine); }, startDelay);
  }

  function fail(target, message) {
    if (target !== job) return;
    target.view = { status: 'failed', fixes: [], issues: [], notes: [], error: message || ERROR_TEXT };
    render();
  }

  async function run(target) {
    const started = Date.now();
    const site = getSiteDraft?.();
    const input = site?.site_html ? site : { title: target.title, text: target.text };
    let have = '';
    let failures = 0;
    while (target === job) {
      const asked = Date.now();
      let response;
      try {
        response = await fetchImpl(site?.site_html ? ENDPOINT + '?site=1' : ENDPOINT, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          signal: target.abort.signal,
          body: JSON.stringify({ ...input, have, retry: target.retry }),
        });
      } catch {
        response = null;
      }
      if (target !== job) return;
      if (!response || !response.ok) {
        const retryable = !response || response.status >= 502;
        if (retryable && failures < retryDelays.length) { await sleep(retryDelays[failures++]); continue; }
        const body = response ? await response.json().catch(() => null) : null;
        fail(target, response && response.status === 429 && body && body.error);
        return;
      }
      const view = await response.json().catch(() => null);
      if (target !== job) return;
      if (!view || !view.status) { fail(target); return; }
      // 这个环境没接模型：不出卡。
      if (view.status === 'off') { clear(); return; }
      failures = 0;
      target.retry = false;
      target.view = view;
      render();
      if (view.status === 'done' || view.status === 'failed') return;
      if (Date.now() - started > GIVE_UP_AFTER) { fail(target); return; }
      have = view.status;
      const spent = Date.now() - asked;
      if (spent < gap) await sleep(gap - spent);
    }
  }

  function retry() {
    if (!job) return;
    stop();
    job = { ...job, view: null, retry: true, abort: new AbortController() };
    render();
    run(job);
  }

  // changed：这次动的那一处，重排完在预览里闪一下，让人看到改上了（撤销了）。
  async function applyFixes(next, changed) {
    if (busy) return;
    busy = true;
    render();
    try { await setTextFixes(next); } finally { busy = false; render(); }
    const index = changed && job && job.view ? job.view.fixes.findIndex(fix => sameFix(fix, changed)) : -1;
    if (index >= 0) showInPreview(ranges.fixes[index]);
  }

  // 每条在预览里的位置：没改的确定错误、要核对的原句、已改正的字。
  function findRanges(view) {
    const contentEl = getContentEl();
    if (!contentEl) return { fixes: [], issues: [], notes: [] };
    const doc = contentEl.ownerDocument;
    const preview = readPreview(getTitleEl(), contentEl);
    const rangeOf = spot => {
      if (!spot) return null;
      const range = doc.createRange?.();
      if (typeof range?.setStart !== 'function' || typeof range.setEnd !== 'function') return null;
      range.setStart(preview.nodes[spot.start], preview.offsets[spot.start]);
      range.setEnd(preview.nodes[spot.end - 1], preview.offsets[spot.end - 1] + 1);
      return range;
    };
    return {
      fixes: view.fixes.map(fix => isApplied(fix)
        ? rangeOf(locate(preview.text, fix.correct, fixPlainText(fix.evidence, [{ ...fix, evidence: '' }]).text))
        : rangeOf(locate(preview.text, fix.wrong, fix.evidence))),
      issues: view.issues.map(item => rangeOf(locate(preview.text, item.evidence))),
      notes: view.notes.map(item => rangeOf(locate(preview.text, item.evidence))),
    };
  }

  function paintPreview(view) {
    ranges = view ? findRanges(view) : { fixes: [], issues: [], notes: [] };
    if (!highlights) return;
    highlights.delete('proof-focus');
    const set = (name, list) => {
      const live = list.filter(Boolean);
      if (live.length) highlights.set(name, new windowRef.Highlight(...live));
      else highlights.delete(name);
    };
    set('proof-error', view ? ranges.fixes.filter((_, i) => !isApplied(view.fixes[i])) : []);
    set('proof-issue', ranges.issues);
    set('proof-note', notesOpen ? ranges.notes : []);
  }

  function showInPreview(range) {
    if (!range) return;
    const anchor = range.startContainer.parentElement;
    if (anchor && anchor.scrollIntoView) anchor.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (!highlights) return;
    highlights.set('proof-focus', new windowRef.Highlight(range));
    windowRef.clearTimeout(focusTimer);
    focusTimer = windowRef.setTimeout(() => highlights.delete('proof-focus'), 1800);
  }

  function item(entry) {
    return { reason: entry.reason, evidence: entry.evidence, block: entry.level === 'block' };
  }

  function render() {
    const view = job && job.view;
    if (!job) {
      state = null;
      paintPreview(null);
      onChange(state);
      return;
    }
    const status = view ? view.status : 'checking';
    const fixes = view ? view.fixes : [];
    // 哪几处能在这篇里找到、点了能改上（与引擎套用时同一个找法）。
    // 原稿上的实际改动区间与可改状态一起收集。预览范围随手改变化，只用于高亮。
    const inBody = fixHtmlLines(job.lines, fixes, true).applied;
    const inTitle = fixPlainText(job.title, fixes).applied;
    const rows = fixes.map((fix, i) => {
      const spot = fix.wrong ? locate(fix.evidence, fix.wrong) : null;
      return {
        wrong: fix.wrong,
        correct: fix.correct,
        evidence: fix.evidence,
        spot: spot ? { start: spot.start, end: spot.end } : null,
        done: isApplied(fix),
        fixable: !!(inBody[i] || inTitle[i]),
      };
    });
    state = {
      status,
      error: status === 'failed' ? (view.error || ERROR_TEXT) : '',
      busy,
      fixes: rows,
      issues: view ? view.issues.map(item) : [],
      notes: view ? view.notes.map(item) : [],
      openCount: rows.filter(row => !row.done && row.fixable).length,
    };
    paintPreview(view);
    onChange(state);
  }

  function fixAt(index) {
    return job && job.view ? job.view.fixes[index] : null;
  }

  const actions = {
    state: () => state,
    retry,
    fixAll() {
      if (!job || !job.view) return;
      applyFixes([...appliedFixes(), ...job.view.fixes.filter(fix => !isApplied(fix))]);
    },
    fix(index) {
      const fixed = fixAt(index);
      if (fixed) applyFixes([...appliedFixes(), fixed], fixed);
    },
    undo(index) {
      const undone = fixAt(index);
      if (undone) applyFixes(appliedFixes().filter(fix => !sameFix(fix, undone)), undone);
    },
    // kind：fixes | issues | notes
    show(kind, index) {
      showInPreview((ranges[kind] || [])[index]);
    },
    setNotesOpen(open) {
      notesOpen = !!open;
      paintPreview(job && job.view);
    },
  };

  const SYNC_EVENTS = [EDITOR_EVENTS.sessionActivated, EDITOR_EVENTS.restored, EDITOR_EVENTS.textReady];
  let destroyed = false;

  // 先问一句这个环境接没接模型：没接就整个不出卡（本地、端到端测试）；问不到当接了，开查时服务端还会再答一次。
  actions.ready = Promise.resolve()
    .then(() => fetchImpl(ENDPOINT, { credentials: 'same-origin' }))
    .then(response => (response.ok ? response.json() : null))
    .catch(() => null)
    .then(answer => {
      if (destroyed || (answer && answer.enabled === false)) return false;
      for (const name of SYNC_EVENTS) windowRef.addEventListener(name, sync);
      windowRef.addEventListener(EDITOR_EVENTS.cleared, clear);
      sync();
      return true;
    });

  // 离开编辑器：停掉在查的、擦掉预览里的线、不再听文章事件。
  actions.destroy = () => {
    destroyed = true;
    for (const name of SYNC_EVENTS) windowRef.removeEventListener(name, sync);
    windowRef.removeEventListener(EDITOR_EVENTS.cleared, clear);
    stop();
    windowRef.clearTimeout(focusTimer);
    job = null;
    paintPreview(null);
    if (highlights) highlights.delete('proof-focus');
  };

  return actions;
}
