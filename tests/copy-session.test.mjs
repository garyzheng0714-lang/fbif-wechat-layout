// 契约测试：copy-session.js —— 复制链路竞态守卫（S2）。
// 意图：守卫的语义是「慢速旧异步任务不得把结果写进新文章的复制层」（跨文章污染，
// 真实事故见 66535c8）。此前靠两个裸计数器 + 每个重置点手工成对递增维持；本测试
// 锁定统一抽象的三条硬契约：capture 后 invalidate 必 stale、独立 gate 互不影响、
// 文章级重置一次作废全部 gate。改弱任何一条都会让跨文章污染类 bug 复活。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  openEditor, fakeTemplate, network, clipboard, images, deferred, settle, flush, waitFor,
  makeDocx, muteConsole, restoreConsole, resetWorld, loadModule,
} from './helpers/editor-host.mjs';

const { createVersionGate, createCopySession } = await import('../public/js/copy-session.js');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.notEqual(start, -1, `${name} should exist`);
  // showPreview has a default object argument (`opts = {}`), so the first
  // opening brace after the name is not the function body.
  const signatureEnd = source.indexOf(') {', start);
  assert.notEqual(signatureEnd, -1, `${name} signature should be complete`);
  const bodyStart = signatureEnd + 2;
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') depth--;
    if (depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`${name} function body should be complete`);
}

function extractExactAsyncFunction(source, signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `${signature} should exist`);
  const signatureEnd = source.indexOf(') {', start);
  const bodyStart = signatureEnd + 2;
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') depth--;
    if (depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`${signature} should be complete`);
}

const { createImportProgressTracker } = await loadModule('import-progress.js');

// 下面的竞态都在真引擎上跑（tests/helpers/editor-host.mjs）：让旧任务停在半路，先把新文章排完，
// 再放旧任务回来，看新文章的预览、复制内容、界面状态和日志有没有被旧任务改掉。
const mdFile = (name, text) => new File([text], name, { type: 'text/markdown' });
const IMG_A = 'data:image/png;base64,QUFBQQ==';
const IMG_B = 'data:image/png;base64,QkJCQg==';
const OSS = '/api/oss-upload';
const isUploadOf = marker => (url, init) => url.endsWith(OSS) && String(init && init.body || '').includes(marker);
const fail = () => new Response('', { status: 500 });
// 引擎在新文章激活时发 fbif:article-session-activated；按标题记下激活过哪几篇。
const activatedTitles = editor => editor.events
  .filter(event => event.name === 'fbif:article-session-activated')
  .map(event => event.detail.session.title);
// 当前文章自己的后台活（更多文章封面合成）做完以后的日志；之后再多出来的就是别人写进来的。
async function settledLog(editor) {
  await waitFor(() => editor.api.getConvLog().some(entry => entry.msg === '更多文章图片已后台准备完成'), { message: '当前文章的更多文章没准备完' });
  return editor.api.getConvLog();
}
const article = (title, ...lines) => ({ title, lines: [`<section class="wx-p">article-${title}</section>`, ...lines] });

test.before(muteConsole);
test.after(restoreConsole);
test.beforeEach(resetWorld);

test('capture 后未失效 → 不 stale；invalidate 后 → 所有在途 capture 变 stale', () => {
  const gate = createVersionGate('t');
  const a = gate.capture();
  assert.equal(a.stale(), false);
  gate.invalidate();
  assert.equal(a.stale(), true, '失效后旧任务必须被拒绝回写');
  const b = gate.capture();
  assert.equal(b.stale(), false, '失效后的新 capture 是新版本，不受旧失效影响');
});

test('多个在途 capture 同时失效（一次 invalidate 拒绝全部旧任务）', () => {
  const gate = createVersionGate('t');
  const a = gate.capture();
  const b = gate.capture();
  gate.invalidate();
  assert.equal(a.stale(), true);
  assert.equal(b.stale(), true);
});

test('两个 gate 相互独立：作废更多文章任务不影响 footer 写权（反向亦然）', () => {
  const s = createCopySession();
  const footer = s.footerCopyGate.capture();
  const ma = s.moreArticlesGate.capture();
  s.moreArticlesGate.invalidate();
  assert.equal(ma.stale(), true);
  assert.equal(footer.stale(), false, 'prepare 新一轮不应作废进行中的 footer 上传回写权之外的语义');
});

test('resetForNewArticle 一次作废全部 gate（新文章导入后旧任务全体免疫）', () => {
  const s = createCopySession();
  const input = s.articleInputGate.capture();
  const render = s.renderCommitGate.capture();
  const article = s.articleResultGate.capture();
  const footer = s.footerCopyGate.capture();
  const ma = s.moreArticlesGate.capture();
  const preview = s.moreArticlesPreviewGate.capture();
  const copy = s.copyActionGate.capture();
  const retry = s.retryGate.capture();
  s.resetForNewArticle();
  assert.equal(input.stale(), true);
  assert.equal(render.stale(), true);
  assert.equal(article.stale(), true);
  assert.equal(footer.stale(), true);
  assert.equal(ma.stale(), true);
  assert.equal(preview.stale(), true);
  assert.equal(copy.stale(), true);
  assert.equal(retry.stale(), true);
});

test('resetForPreviewCommit 作废旧复制任务，但保留当前输入与重排事务的提交权', () => {
  const s = createCopySession();
  const input = s.articleInputGate.capture();
  const render = s.renderCommitGate.capture();
  const article = s.articleResultGate.capture();
  const footer = s.footerCopyGate.capture();
  const ma = s.moreArticlesGate.capture();
  const preview = s.moreArticlesPreviewGate.capture();
  const copy = s.copyActionGate.capture();
  const retry = s.retryGate.capture();

  s.resetForPreviewCommit();

  assert.equal(input.stale(), false, '预览提交不能把自己的文件导入事务判成 stale');
  assert.equal(render.stale(), false, '预览提交不能把自己的重排事务判成 stale');
  assert.equal(article.stale(), true);
  assert.equal(footer.stale(), true);
  assert.equal(ma.stale(), true);
  assert.equal(preview.stale(), true);
  assert.equal(copy.stale(), true);
  assert.equal(retry.stale(), true);
});

test('飞书导入整帧提交预览后，本次导入仍然算数：进度走到 100、预览出来、马上能复制', async () => {
  // 预览提交（showPreview）只作废旧的复制任务，不能把正在提交的这次导入判成过期，
  // 否则飞书导入预览出来了却报失败、进度停在 99。
  const template = fakeTemplate();
  const editor = openEditor(template);
  const phases = ['rules', 'parse', 'render', 'session', 'theme', 'materialize', 'decode', 'copy-transfer', 'refresh', 'preview-commit', 'copy-commit'];
  const percents = [];
  const tracker = createImportProgressTracker({
    phases: phases.map(id => ({ id, weight: 1 })),
    onChange: snapshot => percents.push(snapshot.percent),
  });

  const ok = await editor.api.handleFile(mdFile('飞书文档.md', '飞书正文'), { source: 'feishu-doc-import', importProgress: tracker });

  assert.equal(ok, true);
  assert.equal(tracker.snapshot().committed, true);
  assert.equal(percents.at(-1), 100);
  assert.ok(percents.slice(0, -1).every(percent => percent < 100), '预览和复制都确认之前不到 100');
  assert.deepEqual(percents, percents.slice().sort((x, y) => x - y), '进度只前进');
  assert.equal(editor.state().view, 'article');
  assert.match(editor.previewHtml(), /飞书正文/);
  assert.equal(await editor.api.copyContent(), true, '导入一完成就能复制');
  assert.match(clipboard.writes.at(-1).html, /飞书正文/);
});

test('文件 A→B，A 后排完：只激活 B；B 一开始就清掉 A 那里排队的重排', async () => {
  const template = fakeTemplate();
  const editor = openEditor(template);
  const renderA = template.hold('A');
  const renderB = template.hold('B');

  const a = editor.api.handleFile(mdFile('A.md', 'A'));
  await waitFor(() => template.rendersOf('A') === 1);
  editor.window.dispatchEvent(new editor.window.CustomEvent('fbif:rules-ready', { detail: {} }));
  const b = editor.api.handleFile(mdFile('B.md', 'B'));
  assert.ok(b instanceof Promise, 'handleFile 返回排版的 Promise，飞书导入要等真实结果');
  await waitFor(() => template.rendersOf('B') === 1);

  renderB.resolve();
  assert.equal(await b, true);
  renderA.resolve();
  assert.equal(await a, false, '旧文件排完也不算数');
  await settle(20);

  assert.deepEqual(activatedTitles(editor), ['B']);
  assert.match(editor.previewHtml(), /<section class="wx-p">B<\/section>/);
  assert.doesNotMatch(editor.previewHtml(), />A</);
  assert.equal(template.rendersOf('B'), 1, 'A 期间排队的规则重排随 B 的新输入作废，B 不被白排一遍');
});

test('Word A 的图片预解码比 B 晚完成：不激活 A', async () => {
  const template = fakeTemplate();
  const editor = openEditor(template);
  images.holdWhere(src => src.startsWith('blob:'));

  const a = editor.api.handleFile(await makeDocx('A.docx', '甲文', { image: true }));
  await waitFor(() => images.held.length === 1);
  const b = editor.api.handleFile(await makeDocx('B.docx', '乙文', { image: true }));
  await waitFor(() => images.held.length === 2);

  images.held[1].resolve(true);
  assert.equal(await b, true);
  images.held[0].resolve(true);
  assert.equal(await a, false);
  await settle(20);

  assert.deepEqual(activatedTitles(editor), ['B']);
  assert.match(editor.previewText(), /乙文/);
  assert.doesNotMatch(editor.previewText(), /甲文/);
});

test('飞书导入交给排版之后被取消：不激活这篇、放开导入卡，排队的规则重排照常跑在当前文章上', async () => {
  const template = fakeTemplate();
  const editor = openEditor(template);
  assert.equal(await editor.api.handleFile(mdFile('当前.md', '当前')), true);
  assert.equal(template.rendersOf('当前'), 1);

  const render = template.hold('旧飞书文档');
  const intent = new AbortController();
  const pending = editor.api.handleFile(mdFile('旧飞书文档.md', '旧飞书文档'), {
    source: 'feishu-doc-import',
    signal: intent.signal,
  });
  await waitFor(() => template.rendersOf('旧飞书文档') === 1);
  assert.equal(editor.state().processing, true);
  editor.window.dispatchEvent(new editor.window.CustomEvent('fbif:rules-ready', { detail: {} }));

  intent.abort();
  render.resolve();
  assert.equal(await pending, false);
  await waitFor(() => activatedTitles(editor).length === 2, { message: '取消后排队的重排没有跑' });

  assert.equal(template.rendersOf('当前'), 2);
  assert.deepEqual(activatedTitles(editor), ['当前', '当前']);
  assert.equal(editor.state().processing, false);
  assert.match(editor.previewText(), /当前/);
  assert.doesNotMatch(editor.previewText(), /旧飞书文档/);
  assert.equal(editor.api.hasUnsavedWork(), true, '当前文章还在');
});

test('区块 A→B，A 后排完：只激活 B；B 一开始就清掉 A 那里排队的重排', async () => {
  const template = fakeTemplate();
  const editor = openEditor(template);
  const renderA = template.hold('A');
  const renderB = template.hold('B');

  const a = editor.api.handleBlocks(article('A'), {});
  await waitFor(() => template.rendersOf('A') === 1);
  editor.window.dispatchEvent(new editor.window.CustomEvent('fbif:rules-ready', { detail: {} }));
  const b = editor.api.handleBlocks(article('B'), {});
  await waitFor(() => template.rendersOf('B') === 1);

  renderB.resolve();
  assert.equal(await b, true);
  renderA.resolve();
  assert.equal(await a, false);
  await waitFor(() => activatedTitles(editor).length > 0);
  await settle(250);

  assert.deepEqual(activatedTitles(editor), ['B']);
  assert.match(editor.previewText(), /article-B/);
  assert.doesNotMatch(editor.previewText(), /article-A/);
  assert.equal(template.rendersOf('B'), 1);
});

test('_engineRerender latest-wins：旧规则重排后返不得覆盖新规则', async () => {
  const editorSource = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const rerenderSource = extractExactAsyncFunction(editorSource, 'async function _engineRerender(');
  const session = createCopySession();
  const tasks = [];
  const activated = [];
  const deps = {
    renderCommitGate: session.renderCommitGate,
    _articleInputPending: false,
    _rerenderAfterInput: false,
    _rerenderAfterInputOptions: null,
    clearQueuedInputRerender() {
      deps._rerenderAfterInput = false;
      deps._rerenderAfterInputOptions = null;
    },
    _articleSession: { input: { id: 'article' } },
    _lastRenderInput: null,
    normalizeArticleArtifactOverride: value => value,
    renderArticleInput() {
      const task = deferred();
      tasks.push(task);
      return task.promise;
    },
    buildArticleSession: async (input, result) => ({ input, title: result }),
    refreshLocalPreviewImages: async images => images,
    activateArticleSession: article => activated.push(article.title),
    console,
  };
  const rerender = new Function('deps', `with (deps) { ${rerenderSource}; return _engineRerender; }`)(deps);
  const a = rerender();
  const b = rerender();
  tasks[1].resolve('B');
  await b;
  tasks[0].resolve('A');
  await a;
  assert.deepEqual(activated, ['B']);
});

test('规则在输入解析期变更：重排不丢，几次变更合成一次，输入激活后自动跑', async () => {
  const template = fakeTemplate();
  const editor = openEditor(template);
  const render = template.hold('A');

  const pending = editor.api.handleFile(mdFile('A.md', 'A'));
  await waitFor(() => template.rendersOf('A') === 1);
  // 首篇还没有 session 时规则就变了（fbif:rules-ready），也要排进待办，不能丢。
  editor.window.dispatchEvent(new editor.window.CustomEvent('fbif:rules-ready', { detail: {} }));
  assert.deepEqual(await editor.api.rerenderWithStatus(), { status: 'deferred' });

  render.resolve();
  assert.equal(await pending, true);
  await waitFor(() => activatedTitles(editor).length === 2, { message: '排队的重排没有跑' });
  await settle(20);
  assert.equal(template.rendersOf('A'), 2, '排队的几次重排合成一次');
  assert.deepEqual(activatedTitles(editor), ['A', 'A']);
});

test('换链接、换账号作废在途的文件解析：同步放开导入卡、清掉进度和重试，旧文件回来不激活', async () => {
  for (const cancel of [
    editor => editor.api.invalidatePendingWork(),
    editor => editor.api.switchTemplate(fakeTemplate({ id: 'fbif-next' }), { rerender: false }),
  ]) {
    const template = fakeTemplate();
    const editor = openEditor(template);
    const render = template.hold('A');
    const pending = editor.api.handleFile(mdFile('A.md', 'A'));
    await waitFor(() => template.rendersOf('A') === 1);
    editor.window.dispatchEvent(new editor.window.CustomEvent('fbif:rules-ready', { detail: {} }));
    assert.equal(editor.state().processing, true);
    assert.equal(editor.state().progress.visible, true);

    cancel(editor);
    assert.equal(editor.state().processing, false, '同步放开，不等旧任务');
    assert.equal(editor.state().progress.visible, false);
    assert.equal(editor.state().progress.percent, 0);
    assert.deepEqual(editor.state().retry, { visible: false, busy: false });
    assert.equal(editor.api.hasUnsavedWork(), false);

    render.resolve();
    assert.equal(await pending, false);
    await settle(20);
    assert.deepEqual(activatedTitles(editor), []);
    assert.equal(editor.state().view, 'empty');
    assert.equal(template.rendersOf('A'), 1, '排队的重排一起作废');
  }
});

test('清空、恢复草稿、粘贴纯文字都会结束在途输入：旧文章回来不激活', async () => {
  const snapshotEditor = openEditor(fakeTemplate());
  assert.equal(await snapshotEditor.api.handleFile(mdFile('草稿.md', '草稿')), true);
  const snapshot = JSON.parse(JSON.stringify(snapshotEditor.api.captureSnapshot()));

  for (const [name, interrupt, expected] of [
    ['清空', editor => editor.api.clearArticle(), { view: 'empty', text: '' }],
    ['恢复草稿', editor => assert.equal(editor.api.restoreSnapshot(snapshot), true), { view: 'article', text: '草稿' }],
    ['粘贴纯文字', editor => editor.api.handleText('纯文字'), { view: 'article', text: '纯文字' }],
  ]) {
    const template = fakeTemplate();
    const editor = openEditor(template);
    const render = template.hold('A');
    const pending = editor.api.handleFile(mdFile('A.md', 'A'));
    await waitFor(() => template.rendersOf('A') === 1);

    interrupt(editor);
    render.resolve();
    assert.equal(await pending, false, name);
    await settle(260);
    assert.equal(editor.state().view, expected.view, name);
    assert.equal(editor.previewText().includes('A'), false, `${name}：旧文章不上屏`);
    if (expected.text) assert.match(editor.previewText(), new RegExp(expected.text), name);
    if (name === '清空') assert.equal(editor.api.hasUnsavedWork(), false, '清空后没有在途输入');
  }
});

test('两次复制同时在跑只认后一次：前一次返回 false、不改按钮', async () => {
  const editor = openEditor(fakeTemplate());
  assert.equal(await editor.api.handleFile(mdFile('A.md', 'A')), true);
  const gate = deferred();
  clipboard.pending = gate.promise;

  const first = editor.api.copyContent();
  await waitFor(() => editor.state().copying);
  const second = editor.api.copyContent();
  gate.resolve();

  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.equal(editor.state().copy.tone, 'success');
  assert.equal(editor.state().copying, false);
});

test('复制要的样式表读不到就不复制（同一个复制门内复核）', async () => {
  // 样式表读回来是否合格、三次退避在 css-inline.test.mjs 实测；这里守引擎在读样式表之后复核复制门、读不到不写剪贴板。
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const copy = extractExactAsyncFunction(session, 'async function copyContentNow(');
  assert.match(copy, /copyActionGate\.invalidate\(\)[\s\S]{0,100}copyActionGate\.capture\(\)/);
  assert.match(copy, /const themeCSS = await themeCSSForCopy\(\);\s*if \(!themeCSS \|\| copyAction\.stale\(\)\) return false;/);
});

test('过期的更多文章任务失败不得记入当前文章日志', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const prepare = extractFunction(session, 'prepareMoreArticlesForCopy');
  const catchIndex = prepare.indexOf('.catch(err =>');
  assert.notEqual(catchIndex, -1);
  assert.match(prepare.slice(catchIndex), /if \(!gate\.stale\(\)\)\s*logConv/);
});

test('文章 A 的图片上传比 B 晚回来：不改 B 的复制内容、上传状态、重试按钮和日志', async () => {
  const editor = openEditor(fakeTemplate());
  const uploadA = deferred();
  network.route(isUploadOf('QUFBQQ'), () => uploadA.promise.then(fail));
  const docCacheB = deferred();
  network.route(url => url.endsWith('/api/doc-cache/b/image1.png'), () => docCacheB.promise.then(() => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'Content-Type': 'image/png' } })));
  network.route(isUploadOf('base64_images'), (url, init) => {
    const keys = Object.keys(JSON.parse(init.body).base64_images);
    return new Response(JSON.stringify({ results: Object.fromEntries(keys.map(key => [key, `https://cdn.test/${key}.png`])) }));
  });

  editor.api.handleBlocks(article('A', `<section><img src="${IMG_A}"></section>`));
  await waitFor(() => network.requests.some(request => isUploadOf('QUFBQQ')(request.url, request.init)), { message: 'A 没开始上传' });
  editor.api.handleBlocks(article('B', '<section><img src="/api/doc-cache/b/image1.png"></section>'));
  await waitFor(() => activatedTitles(editor).includes('B'));
  const logBefore = await settledLog(editor);
  const statusBefore = editor.state().status;

  uploadA.resolve();
  await settle(30);
  assert.equal(editor.state().status, statusBefore, 'A 的上传结果不写 B 的状态');
  assert.deepEqual(editor.state().retry, { visible: false, busy: false }, 'A 失败不给 B 亮重试');
  assert.deepEqual(editor.api.getConvLog(), logBefore, '过期任务的日志不进当前文章');
  assert.equal(await editor.api.copyContent(), false, 'B 的图还在准备，A 不能把它标成准备好了');
  assert.equal(editor.state().copy.label, '图片准备中');
  assert.equal(clipboard.writes.length, 0);

  docCacheB.resolve();
  await waitFor(() => editor.state().copy.label === '复制全文', { message: 'B 准备完复制按钮没恢复' });
  assert.equal(await editor.api.copyContent(), true, 'B 自己的任务照常提交');
  const copied = clipboard.writes.at(-1).html;
  assert.match(copied, /article-B/);
  assert.doesNotMatch(copied, /article-A|QUFBQQ/);
});

test('Word 跳过上传时，旧 A 的图片准备晚回来：不改 B 的复制内容和状态', async () => {
  const editor = openEditor(fakeTemplate(), { windowProps: { _skipUpload: true } });
  const holdA = deferred();
  let blobA = null;
  network.route(url => url.startsWith('blob:') && (blobA === null || blobA === url), url => {
    blobA = url;
    return holdA.promise.then(() => new Response('', { status: 404 }));
  });

  assert.equal(await editor.api.handleFile(await makeDocx('A.docx', '甲文', { image: true })), true);
  await waitFor(() => blobA !== null, { message: 'A 没开始准备图片' });
  assert.equal(await editor.api.handleFile(await makeDocx('B.docx', '乙文', { image: true })), true);
  const logBefore = await settledLog(editor);

  holdA.resolve();
  await settle(30);
  assert.equal(editor.state().status, '', 'A 准备失败不写 B 的状态');
  assert.deepEqual(editor.api.getConvLog(), logBefore);
  assert.ok([...editor.contentArea.querySelectorAll('img')].every(img => !img.getAttribute('style')?.includes('outline')), 'B 的图不被标成失败');
  assert.equal(await editor.api.copyContent(), true);
  const copied = clipboard.writes.at(-1).html;
  assert.match(copied, /乙文/);
  assert.doesNotMatch(copied, /甲文|blob:/);
  assert.equal(editor.state().copy.tone, 'success');
});

test('文章 A 重试上传期间导入 B：A 的重试结果不回写 B', async () => {
  const editor = openEditor(fakeTemplate());
  let retryGate = null;
  network.route(isUploadOf('QUFBQQ'), () => (retryGate ? retryGate.promise.then(fail) : fail()));

  editor.api.handleBlocks(article('A', `<section><img src="${IMG_A}"></section>`));
  await waitFor(() => editor.state().retry.visible, { message: 'A 上传失败后应亮重试' });
  assert.match(editor.state().status, /1张图片上传失败/);

  retryGate = deferred();
  const pending = editor.api.retryUpload();
  assert.deepEqual(editor.state().retry, { visible: true, busy: true });
  editor.api.handleBlocks(article('B'));
  await waitFor(() => activatedTitles(editor).includes('B'));
  const logBefore = await settledLog(editor);
  const stateBefore = editor.state();

  retryGate.resolve();
  assert.equal(await pending, false, '过期重试显式返回没提交');
  assert.deepEqual(editor.state().retry, stateBefore.retry);
  assert.deepEqual(editor.state().retry, { visible: false, busy: false });
  assert.equal(editor.state().status, stateBefore.status);
  assert.deepEqual(editor.api.getConvLog(), logBefore);
  assert.equal(await editor.api.copyContent(), true);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /article-A|QUFBQQ/);
});

test('两次重试同时在跑只认后一次，重试结束放开按钮', async () => {
  const editor = openEditor(fakeTemplate());
  const gates = [];
  network.route(isUploadOf('QkJCQg'), () => {
    if (!gates.length) return fail();
    const gate = gates.at(-1);
    return gate.promise.then(() => gate.ok
      ? new Response(JSON.stringify({ results: { img_0: 'https://cdn.test/b.png' } }))
      : fail());
  });
  editor.api.handleBlocks(article('B', `<section><img src="${IMG_B}"></section>`));
  await waitFor(() => editor.state().retry.visible);

  const firstGate = Object.assign(deferred(), { ok: false });
  gates.push(firstGate);
  const first = editor.api.retryUpload();
  const secondGate = Object.assign(deferred(), { ok: true });
  gates.push(secondGate);
  const second = editor.api.retryUpload();
  firstGate.resolve();
  secondGate.resolve();

  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.deepEqual(editor.state().retry, { visible: false, busy: false });
  assert.equal(editor.state().status, '');
  assert.equal(await editor.api.copyContent(), true);
  assert.match(clipboard.writes.at(-1).html, /https:\/\/cdn\.test\/b\.png/);
});

// 机制防回退：引擎和编辑器不得再出现裸计数器守卫（有人绕过 gate 加回 _footerCopyGen
// 之类的数字比较，就会重新引入「重置点忘记成对递增」的漏洞类）。
test('engine.js、editor-session.js 已无裸计数器守卫', async () => {
  const { readFile } = await import('node:fs/promises');
  const engine = await readFile(new URL('../public/js/engine.js', import.meta.url), 'utf8');
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  // 匹配使用形态（声明/递增/数字比较），注释中提及历史名不算回退。
  for (const [name, src] of [['engine.js', engine], ['editor-session.js', session]]) {
    assert.ok(!/let _footerCopyGen|_footerCopyGen\+\+|===? footerGenAtStart/.test(src), name + ' 不应再有 _footerCopyGen 裸计数器用法');
    assert.ok(!/let _moreArticlesCopySeq|_moreArticlesCopySeq\+\+|!== _moreArticlesCopySeq/.test(src), name + ' 不应再有 _moreArticlesCopySeq 裸计数器用法');
  }
  assert.ok(session.includes('copy-session.js'), 'editor-session.js 应使用 copy-session.js 的版本门');
});
