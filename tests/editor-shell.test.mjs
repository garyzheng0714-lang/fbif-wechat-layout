import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { extractClipboardLinks } from '../public/js/clipboard-links.js';
import {
  createUrlImportHandler,
  hasExplicitRepostDisclosure,
} from '../public/js/editor-shell.js';

test('single-article product has no unreachable batch UI or documentation promise', async () => {
  const engine = await readFile(new URL('../public/js/engine.js', import.meta.url), 'utf8');
  const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
  assert.doesNotMatch(engine, /showBatchList|_batchResults|batch_state|batch-upload/);
  assert.doesNotMatch(readme, /支持多文件队列处理/);
  assert.match(readme, /编辑器一次只处理一篇文章/);

  // 一次拖进、选中或粘贴几个文件，只排第一个能排的，文件条也只显示它。
  const host = await import('./helpers/editor-host.mjs');
  host.muteConsole();
  host.resetWorld();
  try {
    const template = host.fakeTemplate();
    const editor = host.openEditor(template);
    const file = (name, text) => new File([text], name, { type: 'text/markdown' });
    editor.api.uploadFiles([file('说明.pdf', 'x'), file('第一篇.md', '第一篇'), file('第二篇.md', '第二篇')]);
    await host.waitFor(() => editor.events.some(event => event.name === 'fbif:article-session-activated'), { message: '第一篇没上屏' });
    assert.equal(editor.state().file.name, '第一篇.md');
    assert.match(editor.previewText(), /第一篇/);
    assert.equal(template.rendersOf('第二篇'), 0, '第二个文件不排');
    editor.api.uploadFiles([file('说明.pdf', 'x')]);
    assert.match(editor.state().error, /请上传 \.md/, '全是排不了的文件就说要什么格式');
  } finally {
    host.restoreConsole();
  }
});

test('粘贴的正文：没图走正文排版（不加头尾），带图的走 Markdown 但不拿内部文件名当标题、不出文件条', async () => {
  const host = await import('./helpers/editor-host.mjs');
  host.muteConsole();
  host.resetWorld();
  try {
    const plain = host.openEditor(host.fakeTemplate());
    plain.api.handleText('这是一段正文，需要直接排版。');
    await host.waitFor(() => plain.events.some(event => event.name === 'fbif:article-session-activated'), { message: '正文没上屏' });
    assert.equal(plain.state().bodyOnly, true, '没图的正文只排正文');
    assert.equal(plain.state().file, null);

    const template = host.fakeTemplate();
    const withImage = host.openEditor(template);
    withImage.api.handleText('第一段\n\n![](https://mmbiz.qpic.cn/mmbiz_png/abc/0?wx_fmt=png)');
    await host.waitFor(() => withImage.events.some(event => event.name === 'fbif:article-session-activated'), { message: '带图正文没上屏' });
    assert.equal(template.renders[0].kind, 'md', '带图的正文按 Markdown 排');
    assert.equal(withImage.state().bodyOnly, false);
    assert.equal(withImage.state().title, '', '不拿 clipboard.md 当标题');
    assert.equal(withImage.state().file, null, '粘贴的正文不出文件条');
    assert.equal(withImage.api.getArticleSession().displayName, '剪贴板正文');
  } finally {
    host.restoreConsole();
  }
});

test('公众号和 FoodTalks 共用的编辑器入口不等外部字体', async () => {
  const html = await readFile(new URL('../frontend/app.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /fontsource|cdn\.jsdelivr\.net/);
});

// 链接导入的界面状态（正在抓、错误条）经回调交给编辑器，这里记下来看。
function urlImport(opts = {}) {
  const ui = { busy: [], errors: [] };
  const handler = createUrlImportHandler({
    onBusy: busy => ui.busy.push(busy),
    onError: text => ui.errors.push(text),
    ...opts,
  });
  return { handler, ui };
}

test('createUrlImportHandler passes source URL with structured blocks', async () => {
  const calls = [];
  const requests = [];
  let blockMeta = null;
  const fetchImpl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true,
      json: async () => ({ title: '标题', blocks: [{ type: 'p', text: '正文' }] }),
    };
  };
  const { handler, ui } = urlImport({
    fetchImpl,
    getAccountID: () => 'ft-default',
    handleBlocks: (payload, options) => calls.push({ payload, options }),
    onArticleUrl(url) {
      calls.push({ currentUrl: url });
    },
    onBlocks(_blocks, meta) {
      blockMeta = meta;
    },
  });

  assert.equal(await handler('https://mp.weixin.qq.com/s/abc'), true);

  assert.equal(calls[1].currentUrl, 'https://mp.weixin.qq.com/s/abc');
  assert.deepEqual(requests[0], {
    url: '/api/fetch-article',
    body: { url: 'https://mp.weixin.qq.com/s/abc', account: 'ft-default' },
  });
  assert.deepEqual(calls[0].payload, {
    title: '标题',
    blocks: [{ type: 'p', text: '正文' }],
    source: 'https://mp.weixin.qq.com/s/abc',
  });
  assert.deepEqual(calls[0].options, { isRepost: true, source: 'url-import' });
  assert.deepEqual(blockMeta, { title: '标题', url: 'https://mp.weixin.qq.com/s/abc' }, '摘要链路仍必须拿到来源 URL');
  assert.deepEqual(ui.busy, [true, false], '抓的时候亮「正在抓」，交给引擎前收起（之后由引擎报进度）');
  assert.deepEqual(ui.errors, [''], '开抓先清掉上次的错误');
});

test('createUrlImportHandler 抓回的是 Markdown 正文时交给引擎的文件入口', async () => {
  const files = [];
  const { handler } = urlImport({
    fetchImpl: async () => ({ ok: true, json: async () => ({ title: '网页稿', content: '# 网页稿\n\n正文' }) }),
    handleBlocks: () => assert.fail('没有结构化正文块不该走 handleBlocks'),
    handleFile: (file, options) => files.push({ file, options }),
  });
  assert.equal(await handler('https://example.test/page'), true);
  assert.equal(files.length, 1);
  assert.equal(files[0].file.name, '网页稿.md');
  assert.equal(await files[0].file.text(), '# 网页稿\n\n正文');
  assert.deepEqual(files[0].options, { isRepost: true, source: 'url-import' });
});

test('createUrlImportHandler lets the website channel classify an owned WeChat source as original', async () => {
  const calls = [];
  const { handler } = urlImport({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        title: 'FBIF 原创',
        source_name: 'FBIF食品饮料创新',
        byline: 'Sage',
        blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '作者：Sage' }] }],
        provenance: { original: true },
      }),
    }),
    getAccountID: () => 'ft-default',
    handleBlocks: (payload, options) => calls.push({ payload, options }),
    resolveIsRepost: payload => payload.source_name !== 'FBIF食品饮料创新',
    onArticleUrl: (url, meta) => calls.push({ url, meta }),
  });

  await handler('https://mp.weixin.qq.com/s/fbif-original');

  assert.equal(calls[0].options.isRepost, false);
  assert.equal(calls[0].payload.source_name, 'FBIF食品饮料创新');
  assert.equal(calls[0].payload.sourceName, undefined, '结构化渲染载荷必须保留 API 的 source_name 字段契约');
  assert.equal(calls[0].payload.byline, 'Sage');
  assert.deepEqual(calls[0].payload.provenance, { original: true }, '后台的原创/转载判定交给排版');
  assert.deepEqual(calls[1].meta, {
    isRepost: false,
    sourceName: 'FBIF食品饮料创新',
    byline: 'Sage',
  });
});

test('网站转载声明优先于公众号归属，避免把代发转载稿误判为原创', () => {
  assert.equal(hasExplicitRepostDisclosure([
    { k: 'txt', runs: [{ type: 'txt', text: '* 本文为转载文章。' }] },
  ]), true);
  assert.equal(hasExplicitRepostDisclosure([
    { k: 'txt', runs: [{ type: 'txt', text: '* 本文为转载文章，原文标题：《示例》。' }] },
  ]), true);
  assert.equal(hasExplicitRepostDisclosure([
    { k: 'txt', runs: [{ type: 'txt', text: '本文为原创文章。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '正文提到转载文章的行业现象。' }] },
  ]), false);
});

test('URL 只在成功交给渲染器后提交：抓取或 handoff 失败保留旧稿来源', async () => {
  const intents = [];
  let committedUrl = 'https://example.test/old-preview';
  let mode = 'fetch-fails';
  const { handler, ui } = urlImport({
    getAccountID: () => 'fbif',
    fetchImpl: async () => mode === 'fetch-fails'
      ? { ok: false, status: 502, json: async () => ({ error: '抓取失败' }) }
      : { ok: true, json: async () => ({ title: '新稿', blocks: [{ type: 'p', text: '正文' }] }) },
    handleBlocks: () => { throw new Error('渲染器未就绪'); },
    onArticleIntent: url => intents.push(url),
    onArticleUrl: url => { committedUrl = url; },
  });

  assert.equal(await handler('https://example.test/fetch-fails'), false);
  assert.equal(committedUrl, 'https://example.test/old-preview');
  assert.ok(ui.errors.at(-1), '抓不到要写在错误条');
  assert.equal(ui.busy.at(-1), false, '失败后收起「正在抓」');

  mode = 'handoff-fails';
  assert.equal(await handler('https://example.test/handoff-fails'), false);
  assert.equal(committedUrl, 'https://example.test/old-preview');
  assert.deepEqual(intents, [
    'https://example.test/fetch-fails',
    'https://example.test/handoff-fails',
  ], '新 URL 意图仍应立即作废旧异步工作，只是不提前改来源 URL');
});

test('createUrlImportHandler latest-wins：A→B 且 A 后返时只交给渲染器 B', async () => {
  const pending = [];
  const handedOff = [];
  const fetchImpl = (url, init) => {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    pending.push({ requested: JSON.parse(init.body).url, resolve });
    return promise;
  };
  const { handler, ui } = urlImport({
    fetchImpl,
    getAccountID: () => 'fbif',
    handleBlocks: payload => handedOff.push(payload.title),
  });

  const requestA = handler('https://example.test/a');
  const requestB = handler('https://example.test/b');
  const response = title => ({ ok: true, json: async () => ({ title, blocks: [{ type: 'p', text: title }] }) });
  pending[1].resolve(response('B'));
  assert.equal(await requestB, true);
  pending[0].resolve(response('A'));
  assert.equal(await requestA, false);

  assert.deepEqual(handedOff, ['B'], '旧 A 响应不得在 B 之后重新导入');
  assert.deepEqual(ui.errors.filter(Boolean), [], '旧请求不报错');
});

test('createUrlImportHandler invalidate / 账号变更会作废在途响应及旧错误 UI', async () => {
  let accountID = 'fbif';
  let rejectFetch;
  let handedOff = 0;
  const { handler, ui } = urlImport({
    fetchImpl: () => new Promise((resolve, reject) => { rejectFetch = reject; }),
    getAccountID: () => accountID,
    handleBlocks: () => { handedOff++; },
  });

  const request = handler('https://example.test/a');
  assert.equal(ui.busy.at(-1), true);
  accountID = 'wowfood';
  handler.invalidate();
  assert.equal(ui.busy.at(-1), false, '作废动作必须立即收起旧请求的「正在抓」');
  rejectFetch(new Error('old request failed'));
  assert.equal(await request, false);

  assert.equal(handedOff, 0);
  assert.deepEqual(ui.errors.filter(Boolean), [], '作废请求的错误不得污染新账号 UI');

  // 只换账号、不调 invalidate，旧响应回来也不交给引擎。
  let resolveFetch;
  const switched = urlImport({
    fetchImpl: () => new Promise(resolve => { resolveFetch = resolve; }),
    getAccountID: () => accountID,
    handleBlocks: () => { handedOff++; },
  });
  const late = switched.handler('https://example.test/b');
  accountID = 'fbif';
  resolveFetch({ ok: true, json: async () => ({ title: 'B', blocks: [{ type: 'p', text: 'B' }] }) });
  assert.equal(await late, false);
  assert.equal(handedOff, 0);
});

test('createUrlImportHandler treats non-URL input as pasted text', async () => {
  let imported = '';
  let fetched = false;
  const { handler } = urlImport({
    fetchImpl: async () => {
      fetched = true;
      throw new Error('should not fetch plain text');
    },
    importText(text) {
      imported = text;
    },
  });

  assert.equal(await handler('第一段正文,需要排版。'), false);

  assert.equal(imported, '第一段正文,需要排版。');
  assert.equal(fetched, false);
});

// ── 摘要自动提取（2026-06-11 飞书反馈问题七，成品 news/62139 实测）──
test('extractSiteSummary：开头短导语 → 摘要（62139 橙宝文实测）', async () => {
  const { extractSiteSummary } = await import('../public/js/editor-shell.js');
  const blocks = [
    { k: 'img', src: 'https://mmbiz.qpic.cn/head.png' },
    { k: 'cap', text: '橙宝果汁' },
    { k: 'txt', runs: [{ type: 'txt', text: '1500多家星级酒店的选择，高端酒店果汁品类市占率近60%' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '后续正文段。' }] },
  ];
  assert.equal(extractSiteSummary(blocks), '1500多家星级酒店的选择，高端酒店果汁品类市占率近60%');
});

test('extractSiteSummary：首段过长（62303 上海艾录文，摘要为编辑手写）→ 空串不自动填', async () => {
  const { extractSiteSummary } = await import('../public/js/editor-shell.js');
  const blocks = [
    { k: 'img', src: 'https://mmbiz.qpic.cn/head.png' },
    { k: 'txt', runs: [{ type: 'txt', text: '中东冲突波及全球石化产业链，自2026年2月以来，国内塑料原料价格普遍上涨20%-50%，并迅速传导至下游塑料包装。在这一背景下，塑料包装如何少用一点材料，不仅关乎可持续性，更影响供应链稳定性。' }] },
  ];
  assert.equal(extractSiteSummary(blocks), '');
});

test('extractSiteSummary：开头直接是标题 → 空串', async () => {
  const { extractSiteSummary } = await import('../public/js/editor-shell.js');
  assert.equal(extractSiteSummary([{ k: 'h', text: '一、第一章' }, { k: 'txt', runs: [{ type: 'txt', text: '短句' }] }]), '');
});

test('extractSiteSummary：开头是整行加粗的小标题（#146「项目背景」）→ 空串，留在正文当标题', async () => {
  const { extractSiteSummary } = await import('../public/js/editor-shell.js');
  const blocks = [
    { k: 'txt', runs: [{ type: 'txt', text: '项目背景', bold: true }] },
    { k: 'txt', runs: [{ type: 'txt', text: '很多食品品牌都会遇到一个很现实的问题。' }] },
  ];
  const before = structuredClone(blocks);
  assert.equal(extractSiteSummary(blocks, { consume: true }), '');
  assert.deepEqual(blocks, before);
});

test('extractSiteSummary consume：命中段从 blocks 原地移除（62139：摘要句不进正文）', async () => {
  const { extractSiteSummary } = await import('../public/js/editor-shell.js');
  const blocks = [
    { k: 'img', src: 'https://mmbiz.qpic.cn/head.png' },
    { k: 'txt', runs: [{ type: 'txt', text: '短导语摘要句' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '后续正文段。' }] },
  ];
  assert.equal(extractSiteSummary(blocks, { consume: true }), '短导语摘要句');
  assert.equal(blocks.length, 2);
  assert.ok(!blocks.some(b => (b.runs || []).some(r => r.text === '短导语摘要句')));
});

test('extractSiteSummary：作者/编辑开头不是摘要，且不得从正文删除', async () => {
  const { extractSiteSummary } = await import('../public/js/editor-shell.js');
  const blocks = [
    { k: 'txt', runs: [{ type: 'txt', text: '作者：Sage' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '编辑：Bobo' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '在上海南京东路，你可能会看到一家坚果零食店。' }] },
  ];
  const before = structuredClone(blocks);

  assert.equal(extractSiteSummary(blocks, { consume: true }), '');
  assert.deepEqual(blocks, before, '作者行、编辑行和首段正文都必须保留');
});

test('extractClipboardLinks 从剪贴板 HTML 取锚文字与地址，只认 http(s)', () => {
  assert.deepEqual(extractClipboardLinks(
    '<p>欢迎<a href="https://mp.weixin.qq.com/s/abc?x=1&amp;y=2" target="_blank"><span>免费</span>报名观展</a>！' +
    '<a href=\'mailto:a@b.c\'>邮件</a><a href="https://x.test/"></a></p>'
  ), [{ text: '免费报名观展', href: 'https://mp.weixin.qq.com/s/abc?x=1&y=2' }]);
  assert.deepEqual(extractClipboardLinks('纯文字'), []);
});

test('extractSiteSummary：开头竖线署名（「出品｜X」「作者 | koko」）同冒号署名，不当摘要、不从正文删掉（#418/#427）', async () => {
  const { extractSiteSummary } = await import('../public/js/editor-shell.js');
  for (const line of ['出品｜虎嗅商业消费组', '作者 | koko', '文｜甲', '作者/甲']) {
    const blocks = [
      { k: 'img', src: 'https://mmbiz.qpic.cn/head.png' },
      { k: 'cap', text: '题图｜美宜佳' },
      { k: 'txt', runs: [{ type: 'txt', text: line }] },
      { k: 'txt', runs: [{ type: 'txt', text: '短导语。' }] },
    ];
    assert.equal(extractSiteSummary(blocks, { consume: true }), '');
    assert.equal(blocks.length, 4, '署名行不能被当摘要删掉');
  }
});
