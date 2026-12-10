import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { extractClipboardLinks } from '../public/js/clipboard-links.js';
import {
  clipboardImport,
  createUrlImportHandler,
  foodTalksFetchErrorMessage,
  foreignChannelEditorPath,
  hasExplicitRepostDisclosure,
  linksAfterPaste,
  resolveInitialRulePackID,
  submitImportValue,
  valueAfterPaste,
} from '../public/js/editor-shell.js';
import * as rulePackModule from '../public/js/rule-packs/registry.js';
import * as rulePackUrlModule from '../public/js/rule-packs/url.js';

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

test('resolveInitialRulePackID preserves app path behavior', () => {
  const id = resolveInitialRulePackID({
    locationLike: { pathname: '/mp/foodtalks-series', search: '?account=fbif' },
    storage: null,
    rulePackModule,
    rulePackUrlModule,
  });

  assert.equal(id, 'foodtalks-series');
});

test('resolveInitialRulePackID falls back by channel for website shell', () => {
  const id = resolveInitialRulePackID({
    locationLike: { pathname: '/ft/default', search: '?account=fbif' },
    storage: null,
    rulePackModule,
    rulePackUrlModule,
    useChannelDefaultPath: true,
  });

  assert.equal(id, 'ft-default');
});

test('foreignChannelEditorPath sends an account opened in the other channel to its own editor', () => {
  const website = rulePackModule.getRulePack('ft-default');
  const seriesWechat = rulePackModule.getRulePack('foodtalks-series');

  assert.equal(foreignChannelEditorPath(website, 'mp', rulePackUrlModule), '/ft/ft-default');
  assert.equal(foreignChannelEditorPath(seriesWechat, 'mp', rulePackUrlModule), '');
  assert.equal(foreignChannelEditorPath(website, 'ft', rulePackUrlModule), '');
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

// 「粘贴即排版」（2026-08-06 用户裁定）：链接和正文一视同仁，没有「导入排版」按钮。
// 编辑器粘贴时依次调内核这四个函数：clipboardImport 读剪贴板 → valueAfterPaste 算粘完的全文 →
// linksAfterPaste 算框里的链接 → submitImportValue 提交。这里照同一个顺序拼一个导入框。
function importBox(initialValue = '') {
  const calls = { fetched: [], imported: [], importOpts: [], tried: [] };
  const box = { value: initialValue, links: [], calls };
  const deps = {
    fetchArticle: url => calls.fetched.push(url),
    importText: (text, opts) => { calls.imported.push(text); calls.importOpts.push(opts); },
    tryImportValue: value => {
      if (!/feishu\.cn\/(docx|wiki)\//.test(value)) return false;
      calls.tried.push(value);
      return true;
    },
  };
  box.paste = (clipboardData, { start = box.value.length, end = box.value.length } = {}) => {
    const pasted = clipboardImport(clipboardData);
    if (!pasted.text) return false;
    box.value = valueAfterPaste(box.value, start, end, pasted.text);
    box.links = linksAfterPaste(box.value, pasted.text, box.links, pasted.links);
    return submitImportValue(box.value, { ...deps, links: box.links });
  };
  box.clear = () => { box.value = ''; box.links = []; };
  box.submit = () => submitImportValue(box.value, { ...deps, links: box.links });
  return box;
}

test('粘贴即排版：单条链接去抓、飞书文档链接走飞书导入、正文直接排，都不用点按钮', () => {
  const link = importBox();
  assert.equal(link.paste(clipboard({ text: 'https://mp.weixin.qq.com/s/abcdef' })), true);
  assert.deepEqual(link.calls.fetched, ['https://mp.weixin.qq.com/s/abcdef']);
  assert.deepEqual(link.calls.imported, []);

  const feishu = importBox();
  assert.equal(feishu.paste(clipboard({ text: 'https://xxx.feishu.cn/docx/AbCdEf123' })), true);
  assert.deepEqual(feishu.calls.tried, ['https://xxx.feishu.cn/docx/AbCdEf123']);
  assert.deepEqual(feishu.calls.fetched, []);

  const text = importBox();
  assert.equal(text.paste(clipboard({ text: '这是一段粘进来的正文。\n第二段。' })), true);
  assert.deepEqual(text.calls.imported, ['这是一段粘进来的正文。\n第二段。']);
  assert.equal(text.value, '这是一段粘进来的正文。\n第二段。', '框里回填粘进来的字');
  assert.deepEqual(text.calls.fetched, []);
});

test('输入框粘贴时框里还是粘贴前的字：按选区拼出粘完的全文提交', () => {
  assert.equal(valueAfterPaste('', 0, 0, '先回答第一个问题：它是怎样做出不同等级的抹茶？'), '先回答第一个问题：它是怎样做出不同等级的抹茶？');
  assert.equal(valueAfterPaste('开头写了几句', 6, 6, '\n又粘进来一段。'), '开头写了几句\n又粘进来一段。');
  assert.equal(valueAfterPaste('开头旧字结尾', 2, 4, '新字'), '开头新字结尾', '选中的字被替换');
  assert.equal(valueAfterPaste('开头', undefined, undefined, '接上'), '开头接上', '拿不到选区就接在后面');
  assert.equal(valueAfterPaste('开头', 99, 120, '接上'), '开头接上', '选区越界按末尾算');

  const box = importBox('开头写了几句');
  box.paste(clipboard({ text: '\n又粘进来一段。' }));
  assert.deepEqual(box.calls.imported, ['开头写了几句\n又粘进来一段。'], '追加粘贴按框里的最终全文重排');
});

test('只把 @ 开头留给飞书文档搜索：粘贴和 Cmd+Enter 都不提交', () => {
  const mention = importBox();
  assert.equal(mention.paste(clipboard({ text: '@https://mp.weixin.qq.com/s/abcdef' })), false);
  assert.deepEqual(mention.calls.fetched, []);
  assert.deepEqual(mention.calls.imported, []);

  const typed = importBox('@新品趋势');
  assert.equal(typed.submit(), false);
  assert.deepEqual(typed.calls.imported, []);
  assert.equal(importBox('   ').submit(), false, '空框不提交');
});

test('foodTalksFetchErrorMessage keeps internal details out of the UI', () => {
  assert.equal(
    foodTalksFetchErrorMessage(new Error('exec /usr/bin/tool: PATH not found')),
    '文章抓取失败，请稍后重试',
  );
  assert.equal(
    foodTalksFetchErrorMessage(new Error('文章内容为空')),
    '文章内容为空',
  );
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

function clipboard({ text, html = '' }) {
  return { getData: type => (type === 'text/html' ? html : text) };
}

test('选中复制网页列表：纯文字里没有的圆点、序号从 text/html 的 <li> 补回框里，已带记号的不重复补', () => {
  const box = importBox();
  box.paste(clipboard({
    text: '示例：\n\nAnthropic 官网\n• Claude 文档\n\n步骤\n打开\n粘贴',
    html: '<meta charset="utf-8"><p>示例：</p><ul><li><a href="https://www.anthropic.com">Anthropic 官网</a></li>' +
      '<li><p>Claude&nbsp;文档</p></li></ul><p>步骤</p><ol start="3"><li>打开<ul><li>二级</li></ul></li><li>粘贴</li></ol>',
  }), { start: 0, end: 0 });
  assert.equal(box.value, '示例：\n\n• Anthropic 官网\n• Claude 文档\n\n步骤\n3. 打开\n4. 粘贴');
  assert.deepEqual(box.calls.imported, [box.value]);
});

test('输入框粘贴带链接的正文：链接随正文交给排版；追加粘贴接上，清空后不再带旧链接', () => {
  const box = importBox();
  box.paste(clipboard({ text: '欢迎报名观展！', html: '<p>欢迎<a href="https://mp.weixin.qq.com/s/a">报名观展</a>！</p>' }), { start: 0, end: 0 });
  box.paste(clipboard({ text: '\n看官网。', html: '<p>看<a href="https://www.foodtalks.cn/">官网</a>。</p>' }));
  box.clear();
  box.paste(clipboard({ text: '没有链接。' }), { start: 0, end: 0 });

  assert.deepEqual(box.calls.importOpts.map(opts => opts.links), [
    [{ text: '报名观展', href: 'https://mp.weixin.qq.com/s/a' }],
    [{ text: '报名观展', href: 'https://mp.weixin.qq.com/s/a' }, { text: '官网', href: 'https://www.foodtalks.cn/' }],
    [],
  ]);
  // 整框换成新粘的一段：旧链接不跟着。
  const replaced = importBox();
  replaced.paste(clipboard({ text: '旧的。', html: '<p><a href="https://a.test/">旧的</a>。</p>' }));
  replaced.paste(clipboard({ text: '新的。' }), { start: 0, end: replaced.value.length });
  assert.deepEqual(replaced.calls.importOpts.at(-1).links, []);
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
