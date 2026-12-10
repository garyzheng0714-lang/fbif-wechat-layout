// 飞书云文档导入（public/js/feishu-doc-import.js，红线 31）：导入框打 `@关键词` 搜，或直接粘飞书文档链接；
// 选中后只走服务端导出任务 + 长等待拿 Word，交给引擎当上传的 Word 排。搜索面板、选中的文档、出错提示都在
// state() 里，编辑器照它画；这里只看 state()、交给服务端和引擎的东西。
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createFeishuDocumentImport,
  createFeishuImportProgressTracker,
  parseFeishuDocumentUrl,
  readResponseBlobWithProgress,
} from '../public/js/feishu-doc-import.js';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FEISHU_USER = { auth_mode: 'feishu', capabilities: { feishu_documents: true } };
const PASSWORD_USER = { auth_mode: 'password', capabilities: { feishu_documents: false } };
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function docxResponse(filename, bytes = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2])) {
  const headers = { 'Content-Type': DOCX_MIME, 'Content-Length': String(bytes.length) };
  if (filename) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
  return new Response(bytes, { status: 200, headers });
}

// 一个假的导出服务：搜索回 documents；导出任务建好直接完成，结果是一份 Word。
// hooks 可以换掉某一步（search / create / status / result），返回 undefined 时照默认走。
function feishuServer({ documents = [], filename = '', hooks = {} } = {}) {
  const calls = [];
  let jobs = 0;
  const fetchImpl = async (url, options = {}) => {
    const path = String(url);
    calls.push({ url: path, options });
    if (path.startsWith('/api/feishu/docs/search')) {
      return (await hooks.search?.(path, options)) || jsonResponse({ documents });
    }
    if (path === '/api/feishu/docs/export/jobs' && options.method === 'POST') {
      jobs++;
      const id = `job_${jobs}`;
      return (await hooks.create?.(id, options)) || jsonResponse({
        job_id: id,
        state: 'completed',
        phase: 'finalize',
        done: 1,
        total: 1,
        version: 1,
        status_url: `/api/feishu/docs/export/jobs/${id}`,
        result_url: `/api/feishu/docs/export/jobs/${id}/result`,
      }, 202);
    }
    const result = path.match(/^\/api\/feishu\/docs\/export\/jobs\/([\w-]+)\/result$/);
    if (result) return (await hooks.result?.(result[1], options)) || docxResponse(filename);
    const status = path.match(/^\/api\/feishu\/docs\/export\/jobs\/([\w-]+)\?/);
    if (status) {
      const reply = await hooks.status?.(status[1], options);
      if (reply) return reply;
    }
    if (/^\/api\/feishu\/docs\/export\/jobs\/[\w-]+$/.test(path) && options.method === 'DELETE') {
      return jsonResponse({ state: 'canceled' });
    }
    throw new Error(`unexpected request: ${options.method || 'GET'} ${path}`);
  };
  return { fetchImpl, calls, paths: () => calls.map(call => call.url) };
}

function fakeWindow() {
  const target = new EventTarget();
  return {
    location: { pathname: '/mp/fbif', search: '', hash: '' },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
}

function recordingTracker() {
  const calls = [];
  return {
    calls,
    updatePhase(id, done, total, options) { calls.push({ kind: 'update', id, done, total, options }); },
    completePhase(id, options) { calls.push({ kind: 'complete', id, options }); },
    cancel(reason) { calls.push({ kind: 'cancel', reason }); },
    commit() { calls.push({ kind: 'commit' }); return true; },
  };
}

// 挂一个导入：handleFile 默认排好就回 true；记下排好（导入框清空）、收起进度条的次数。
function mount({ user = FEISHU_USER, server = feishuServer(), handleFile, tracker, ...rest } = {}) {
  const events = { imported: 0, progressHidden: 0, intents: [], handedOff: [], changes: 0 };
  const windowRef = rest.windowRef || fakeWindow();
  const controller = createFeishuDocumentImport({
    windowRef,
    user,
    fetchImpl: server.fetchImpl,
    createProgressTracker: () => tracker || createFeishuImportProgressTracker(),
    handleFile: async (file, options) => {
      events.handedOff.push({ file, options });
      return handleFile ? handleFile(file, options) : true;
    },
    onArticleIntent: intent => events.intents.push(intent),
    onImported: () => { events.imported++; },
    onProgressHidden: () => { events.progressHidden++; },
    onChange: () => { events.changes++; },
    debounceMs: 0,
    ...rest,
  });
  return { controller, server, events, windowRef, state: () => controller.state() };
}

test('Feishu document URLs are parsed only from official hosts and supported document paths', () => {
  assert.deepEqual(
    parseFeishuDocumentUrl('https://foodtalks.feishu.cn/docx/HosadQWiIoiX4CxG3g7cPXaUnwc?from=navigation'),
    {
      token: 'HosadQWiIoiX4CxG3g7cPXaUnwc',
      type: 'docx',
      title: '飞书文档',
      url: 'https://foodtalks.feishu.cn/docx/HosadQWiIoiX4CxG3g7cPXaUnwc?from=navigation',
    },
  );
  assert.deepEqual(
    parseFeishuDocumentUrl('https://bytedance.larkoffice.com/wiki/HZQswdqYJirjPskb1wCczyb0nHb'),
    {
      token: 'HZQswdqYJirjPskb1wCczyb0nHb',
      type: 'wiki',
      title: '飞书文档',
      url: 'https://bytedance.larkoffice.com/wiki/HZQswdqYJirjPskb1wCczyb0nHb',
    },
  );
  assert.deepEqual(
    parseFeishuDocumentUrl('https://workspace.larksuite.com/docs/doccn_abcdef123456'),
    {
      token: 'doccn_abcdef123456',
      type: 'doc',
      title: '飞书文档',
      url: 'https://workspace.larksuite.com/docs/doccn_abcdef123456',
    },
  );
  assert.equal(parseFeishuDocumentUrl('https://foodtalks.feishu.cn.evil.test/docx/token1234'), null);
  assert.equal(parseFeishuDocumentUrl('http://foodtalks.feishu.cn/docx/token1234'), null);
  assert.equal(parseFeishuDocumentUrl('https://foodtalks.feishu.cn/base/token1234'), null);
  assert.equal(parseFeishuDocumentUrl('not a URL'), null);
});

test('password login shows a real locked state and never calls the Feishu API', async () => {
  const server = feishuServer();
  const { controller, state } = mount({ user: PASSWORD_USER, server });
  assert.equal(state().capable, false);
  controller.input('@新品');
  await tick(5);
  assert.equal(server.calls.length, 0);
  assert.equal(state().panel.kind, 'login');
  assert.match(state().panel.title, /需要用 FBIF 的飞书账号登录/);
  assert.equal(state().panel.linkText, '改用飞书登录');
  assert.equal(state().panel.href, `/auth/feishu/fbif/login?next=${encodeURIComponent('/mp/fbif')}`);
  controller.destroy();
});

test('password login recognizes a Feishu document link and offers Feishu login instead of generic URL import', () => {
  const server = feishuServer();
  const { controller, state } = mount({ user: PASSWORD_USER, server });

  const handled = controller.importValue(
    'https://foodtalks.feishu.cn/docx/HosadQWiIoiX4CxG3g7cPXaUnwc?from=navigation',
  );

  assert.equal(handled, true);
  assert.equal(server.calls.length, 0);
  assert.equal(state().panel.kind, 'login');
  assert.match(state().panel.title, /导入飞书文档需要用 FBIF 的飞书账号登录/);
  controller.destroy();
});

test('Feishu login imports a pasted docx link through one export job, without running a search first', async () => {
  const server = feishuServer({ filename: '中国豆腐.docx' });
  const { controller, events, state } = mount({ server });
  const link = 'https://foodtalks.feishu.cn/docx/HosadQWiIoiX4CxG3g7cPXaUnwc?from=navigation';

  assert.equal(controller.importValue(link), true);
  assert.equal(state().selection.title, '飞书文档', '选中后先显示在导哪一篇');
  await tick(12);

  assert.deepEqual(server.paths(), ['/api/feishu/docs/export/jobs', '/api/feishu/docs/export/jobs/job_1/result']);
  assert.deepEqual(JSON.parse(server.calls[0].options.body), {
    token: 'HosadQWiIoiX4CxG3g7cPXaUnwc',
    type: 'docx',
    title: '飞书文档',
    url: link,
  });
  assert.equal(events.handedOff.length, 1);
  const { file, options } = events.handedOff[0];
  assert.equal(file.name, '中国豆腐.docx');
  assert.equal(file.type, DOCX_MIME);
  assert.deepEqual(options.sourceDocument, {
    token: 'HosadQWiIoiX4CxG3g7cPXaUnwc',
    type: 'docx',
    title: '飞书文档',
    url: link,
  });
  assert.equal(options.source, 'feishu-doc-import');
  assert.equal(options.isRepost, false);
  assert.equal(events.imported, 1, '排好了导入框清空');
  assert.equal(state().selection, null);
  assert.deepEqual(events.intents.map(intent => intent.source), ['feishu-doc-import'], '开导就作废别的在途导入');
  controller.destroy();
});

test('unrelated links stay available to the generic URL importer', () => {
  const server = feishuServer();
  const { controller } = mount({ server });
  assert.equal(controller.importValue('https://mp.weixin.qq.com/s/example'), false);
  assert.equal(server.calls.length, 0);
  controller.destroy();
});

test('Feishu login searches by @keyword and exports the selected document through the engine file entry', async () => {
  const server = feishuServer({
    filename: '2026 新品趋势.docx',
    documents: [{
      token: 'doxcn_test',
      type: 'docx',
      title: '2026 新品趋势',
      owner_name: '张三',
      modified_at: '2026-07-29T08:00:00Z',
    }],
  });
  const { controller, events, state } = mount({ server });
  controller.input('@新品');
  await tick(8);
  const panel = state().panel;
  assert.equal(panel.kind, 'results');
  assert.equal(panel.query, '新品');
  assert.equal(panel.documents[0].title, '2026 新品趋势');
  assert.ok(panel.documents[0].modified_label, '修改时间给界面一个读得懂的写法');
  controller.choose(0);
  await tick(8);

  assert.match(server.paths()[0], /^\/api\/feishu\/docs\/search\?q=/);
  assert.equal(server.paths()[1], '/api/feishu/docs/export/jobs');
  assert.equal(JSON.parse(server.calls[1].options.body).token, 'doxcn_test');
  assert.equal(events.handedOff[0].file.name, '2026 新品趋势.docx');
  assert.equal(events.handedOff[0].options.source, 'feishu-doc-import');
  assert.equal(events.handedOff[0].options.isRepost, false);
  assert.equal(events.imported, 1);
  assert.equal(state().panel, null, '选中后收起面板');
  controller.destroy();
});

test('搜索面板：上下键挪、回车选、Esc 收；「飞书文档」入口空框填 @，框里有别的字先让清空', async () => {
  const server = feishuServer({
    documents: [{ token: 'dox_a', type: 'docx', title: 'A' }, { token: 'dox_b', type: 'docx', title: 'B' }],
  });
  const { controller, state } = mount({ server });
  assert.equal(controller.openSearch(''), '@', '空框填上 @ 开始搜');
  assert.equal(controller.openSearch('已经写了正文'), null);
  assert.match(state().panel.detail, /请先清空当前输入内容/);
  assert.equal(controller.openSearch('@茶'), null, '框里已是 @… 就接着搜');
  await tick(8);
  assert.equal(state().panel.kind, 'results');

  assert.equal(controller.keydown('ArrowDown'), true);
  assert.equal(state().panel.activeIndex, 1);
  controller.keydown('ArrowDown');
  assert.equal(state().panel.activeIndex, 1, '到底不再往下');
  controller.keydown('ArrowUp');
  assert.equal(state().panel.activeIndex, 0);
  assert.equal(controller.keydown('Tab'), false, '别的键不接');
  assert.equal(controller.keydown('Escape'), true);
  assert.equal(state().panel, null);
  assert.equal(controller.keydown('Enter'), false, '面板收起后回车不接');

  controller.input('@茶');
  await tick(8);
  controller.keydown('ArrowDown');
  assert.equal(controller.keydown('Enter'), true);
  await tick(8);
  assert.equal(JSON.parse(server.calls.find(call => call.url === '/api/feishu/docs/export/jobs').options.body).token, 'dox_b');

  controller.input('不是 @ 开头');
  assert.equal(state().panel, null, '不是 @ 开头就收起面板');
  controller.input('@');
  assert.equal(state().panel.title, '搜索飞书云文档', '只打了 @ 先提示继续输入');
  controller.destroy();
});

test('Feishu import waits for the renderer and preserves the query when rendering fails', async () => {
  let resolveRender;
  const server = feishuServer({ documents: [{ token: 'dox_a', type: 'docx', title: 'A' }] });
  const { controller, events, state } = mount({
    server,
    handleFile: () => new Promise(resolve => { resolveRender = resolve; }),
  });

  controller.input('@A');
  await tick(8);
  controller.choose(0);
  await tick(8);

  assert.equal(events.handedOff.length, 1);
  assert.equal(events.imported, 0, '没排好不清空导入框');
  assert.match(state().selection.status, /正在排版/);
  assert.equal(events.progressHidden, 0, '排版中进度条还在');
  resolveRender(false);
  await tick(8);

  assert.equal(events.imported, 0, '排失败了框里的 @A 留着');
  assert.equal(state().selection, null);
  assert.equal(state().panel.kind, 'message');
  assert.equal(state().panel.title, '导入失败');
  assert.equal(events.progressHidden, 1, '失败收起进度条');
  controller.destroy();
});

test('changing intent after renderer handoff aborts the same engine signal and cannot complete the old import', async () => {
  let resolveRender;
  const server = feishuServer({ documents: [{ token: 'dox_old', type: 'docx', title: '旧文档' }] });
  const { controller, events, state } = mount({
    server,
    handleFile: () => new Promise(resolve => { resolveRender = resolve; }),
  });

  controller.input('@旧文档');
  await tick(8);
  controller.choose(0);
  await tick(8);

  const handedOptions = events.handedOff[0].options;
  assert.equal(handedOptions.signal.aborted, false);
  assert.equal(handedOptions.isStale(), false);
  controller.invalidate();
  assert.equal(handedOptions.signal.aborted, true);
  assert.equal(handedOptions.isStale(), true);
  assert.equal(state().selection, null);

  resolveRender(true);
  await tick(8);
  assert.equal(events.imported, 0, '作废后旧导入排好了也不清空导入框');
  controller.destroy();
});

test('Feishu export download reports real byte progress', async () => {
  const updates = [];
  const response = new Response(new Uint8Array([1, 2, 3, 4, 5, 6]), {
    headers: {
      'Content-Length': '6',
      'Content-Type': 'application/octet-stream',
    },
  });
  const blob = await readResponseBlobWithProgress(response, {
    onProgress(update) {
      updates.push(update);
    },
  });

  assert.equal(blob.size, 6);
  assert.ok(updates.length >= 1);
  assert.deepEqual(updates.at(-1), { loaded: 6, total: 6 });
});

test('a newer import intent invalidates an older Feishu export before renderer handoff', async () => {
  let releaseResult;
  let resultSignal;
  const server = feishuServer({
    documents: [{ token: 'dox_a', type: 'docx', title: 'A' }],
    hooks: {
      result: (_id, options) => {
        resultSignal = options.signal;
        return new Promise(resolve => { releaseResult = () => resolve(docxResponse('A.docx')); });
      },
    },
  });
  const { controller, events } = mount({ server });
  controller.input('@A');
  await tick(8);
  controller.choose(0);
  await tick(4);
  assert.ok(resultSignal, '已经在取 Word');
  controller.invalidate();
  assert.equal(resultSignal.aborted, true);
  releaseResult();
  await tick(8);
  assert.equal(events.handedOff.length, 0);
  assert.equal(events.imported, 0);
  controller.destroy();
});

test('别处开始了新导入（链接、上传、粘贴）就作废飞书这边；自己发起的不算', async () => {
  let releaseResult;
  const server = feishuServer({
    documents: [{ token: 'dox_a', type: 'docx', title: 'A' }],
    hooks: { result: () => new Promise(resolve => { releaseResult = () => resolve(docxResponse('A.docx')); }) },
  });
  const { controller, events, windowRef, state } = mount({ server });
  controller.input('@A');
  await tick(8);
  controller.choose(0);
  await tick(4);
  windowRef.dispatchEvent(new CustomEvent('fbif:article-input-started', { detail: { origin: 'feishu-doc-import' } }));
  assert.ok(state().selection, '自己发起的不作废');
  windowRef.dispatchEvent(new CustomEvent('fbif:article-input-started', { detail: { origin: 'url-import' } }));
  assert.equal(state().selection, null);
  releaseResult();
  await tick(8);
  assert.equal(events.handedOff.length, 0);

  controller.destroy();
});

test('a pasted wiki link uses the real export job progress and hands one tracker to the renderer', async () => {
  const tracker = recordingTracker();
  let statusReads = 0;
  const server = feishuServer({
    filename: 'progress.docx',
    hooks: {
      create: id => jsonResponse({
        job_id: id,
        state: 'queued',
        phase: 'queued',
        done: 0,
        total: 0,
        unit: '',
        version: 1,
        status_url: 'https://evil.example/steal-session',
        result_url: 'https://evil.example/steal-result',
      }, 202),
      status: id => {
        statusReads++;
        if (statusReads === 1) {
          return jsonResponse({ job_id: id, state: 'running', phase: 'poll', done: 2, total: 4, unit: 'attempt', version: 2 });
        }
        return jsonResponse({
          job_id: id,
          state: 'completed',
          phase: 'optimize',
          done: 1,
          total: 1,
          unit: 'document',
          version: 3,
          result_url: 'https://evil.example/steal-result',
        });
      },
    },
  });
  const { controller, events } = mount({ server, tracker });

  const link = 'https://bytedance.larkoffice.com/wiki/HZQswdqYJirjPskb1wCczyb0nHb?from=navigation';
  assert.equal(controller.importValue(link), true);
  await tick(20);

  const paths = server.paths();
  assert.equal(paths[0], '/api/feishu/docs/export/jobs');
  assert.deepEqual(JSON.parse(server.calls[0].options.body), {
    token: 'HZQswdqYJirjPskb1wCczyb0nHb',
    type: 'wiki',
    title: '飞书文档',
    url: link,
  });
  assert.equal(paths.some(path => path.startsWith('/api/feishu/docs/search')), false);
  assert.equal(statusReads, 2);
  assert.deepEqual(
    paths.filter(path => path.startsWith('/api/feishu/docs/export/jobs/job_1?')),
    ['/api/feishu/docs/export/jobs/job_1?after=1&wait_ms=25000', '/api/feishu/docs/export/jobs/job_1?after=2&wait_ms=25000'],
    '长等待：带上已拿到的版本，服务端有新进度才回',
  );
  assert.ok(paths.includes('/api/feishu/docs/export/jobs/job_1/result'));
  assert.equal(paths.some(path => path.startsWith('https://evil.example/')), false, '只认本站的任务地址');
  const updated = (id, done, total) => tracker.calls.some(call => (
    call.kind === 'update' && call.id === id && call.done === done && call.total === total
  ));
  assert.ok(updated('poll', 2, 4));
  assert.ok(updated('optimize', 1, 1));
  assert.ok(updated('result-download', 6, 6));
  assert.equal(events.handedOff[0].file.name, 'progress.docx');
  assert.equal(events.handedOff[0].options.importProgress, tracker);
  assert.equal(tracker.calls.some(call => call.kind === 'commit'), false, 'the importer cannot report 100 before preview/copy commit');
  controller.destroy();
});

test('superseding a Feishu export job cancels its tracker and never commits 100', async () => {
  const tracker = recordingTracker();
  let releaseStatus;
  const server = feishuServer({
    documents: [{ token: 'dox_old', type: 'docx', title: '旧文档' }],
    hooks: {
      create: id => jsonResponse({
        job_id: id,
        state: 'queued',
        phase: 'queued',
        done: 0,
        total: 0,
        version: 1,
        status_url: `/api/feishu/docs/export/jobs/${id}`,
        result_url: `/api/feishu/docs/export/jobs/${id}/result`,
      }, 202),
      status: id => new Promise(resolve => {
        releaseStatus = () => resolve(jsonResponse({
          job_id: id,
          state: 'completed',
          phase: 'optimize',
          done: 1,
          total: 1,
          version: 2,
          result_url: `/api/feishu/docs/export/jobs/${id}/result`,
        }));
      }),
    },
  });
  const { controller, events } = mount({ server, tracker });

  controller.input('@旧文档');
  await tick(8);
  controller.choose(0);
  await tick(4);
  controller.invalidate();
  releaseStatus?.();
  await tick(8);

  assert.ok(tracker.calls.some(call => call.kind === 'cancel'));
  assert.equal(tracker.calls.some(call => call.kind === 'commit'), false);
  assert.equal(events.handedOff.length, 0);
  assert.equal(events.progressHidden, 1, '作废收起进度条');
  assert.ok(
    server.calls.some(call => call.url === '/api/feishu/docs/export/jobs/job_1' && call.options.method === 'DELETE'),
    '作废时顺手取消服务端的导出任务',
  );
  controller.destroy();
});

// 2026-10-15：飞书授权失效曾被报成「飞书云文档服务暂不可用」，用户只能找人排查。
// 2026-11-10 换统一登录后：没授权、授权被撤销都回 feishu_grant_required，给「授权飞书…」入口，授权完回到当前页面。
test('还没授权飞书（或授权被撤销）给「授权飞书…」入口，不报服务出错', async () => {
  const reauth = { error: '要先授权飞书，授权一次之后会自动续期', code: 'feishu_grant_required' };
  const server = feishuServer({
    hooks: {
      create: id => jsonResponse({ job_id: id, state: 'failed', phase: 'failed', version: 2, ...reauth }, 202),
      search: () => jsonResponse(reauth, 403),
    },
  });
  const { controller, events, state } = mount({ server });

  assert.equal(controller.importValue('https://foodtalks.feishu.cn/docx/L6Dnd42T5oV6e3xq64Oc9Y1Rn2g'), true);
  await tick(20);
  let panel = state().panel;
  assert.equal(panel.kind, 'login');
  assert.equal(panel.title, '要先授权飞书');
  assert.doesNotMatch(`${panel.title}${panel.detail}`, /服务暂不可用|导入失败/);
  assert.equal(panel.linkText, '授权飞书…');
  assert.equal(panel.href, `/auth/feishu-grant?next=${encodeURIComponent('/mp/fbif')}`);
  assert.equal(events.handedOff.length, 0);

  controller.input('@茶馆');
  await tick(20);
  panel = state().panel;
  assert.equal(panel.title, '要先授权飞书');
  assert.equal(panel.linkText, '授权飞书…');
  controller.destroy();
});

test('知识库被拒（缺「查看知识库节点」权限）给「重新授权飞书…」，原因照服务端写', async () => {
  const denied = { error: '飞书拒绝访问这篇知识库文档。如果你在飞书里能打开它，请重新授权飞书（授予「查看知识库节点」权限）再试', code: 'feishu_wiki_access_denied' };
  const server = feishuServer({ hooks: { create: () => jsonResponse(denied, 403) } });
  const { controller, state } = mount({ server, user: { auth_mode: 'feishu', feishu: 'ok', capabilities: { feishu_documents: true } } });
  assert.equal(controller.importValue('https://foodtalks.feishu.cn/wiki/HZQswdqYJirjPskb1wCczyb0nHb'), true);
  await tick(20);
  const panel = state().panel;
  assert.match(panel.detail, /查看知识库节点/);
  assert.equal(panel.linkText, '重新授权飞书…');
  assert.equal(panel.href, `/auth/feishu-grant?next=${encodeURIComponent('/mp/fbif')}`);
  controller.destroy();
});
