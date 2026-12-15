import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { copyCompositeCacheKey, copySafeMoreArticleCard } from '../public/js/more-articles.js';
import { mergeIntoFooter } from '../public/js/more-articles-footer.js';
import { normalizeWechatRichHtml } from '../public/js/wechat-normalize.js';
import { sitePath } from '../public/js/site-base.js';
import {
  openEditor, fakeTemplate, loadTemplate, network, clipboard, images, deferred, settle, waitFor,
  muteConsole, restoreConsole, resetWorld, PASTE_TAIL,
} from './helpers/editor-host.mjs';
import { loadCards, saveCards } from '../public/js/more-articles.js';

// 复制的行为在真引擎上跑（tests/helpers/editor-host.mjs）：网络、剪贴板、图片解码可控，
// 断言只看编辑器拿到的界面状态（copy.tone / copy.label / error）、剪贴板里写了什么、api 的返回值。
test.before(muteConsole);
test.after(restoreConsole);
test.beforeEach(resetWorld);

const IMG = 'data:image/png;base64,QUFBQQ==';
const MMBIZ = 'https://mmbiz.qpic.cn/sz_mmbiz_jpg/public-sample/0?wx_fmt=jpeg';
const PNG = () => new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { headers: { 'Content-Type': 'image/png' } });
const OSS = '/api/oss-upload';
// 只认正文那张图（IMG）的上传；更多文章合成图也走同一个接口，不拦它。
const isUpload = (url, init) => url.endsWith(OSS) && String(init && init.body || '').includes('QUFBQQ');
const isTransfer = (url, init) => url.endsWith(OSS) && /"urls"/.test(String(init && init.body || ''));
// 带「更多文章」锚点的页脚，卡片会合进这里。
const MORE_FOOTER = [
  '<section data-role="paragraph">',
  '<section style="margin:20px 8px 20px;padding:0;text-align:center;"><strong>/ 更多文章 /</strong></section>',
  '<section style="text-align: center;"></section>',
  '</section>',
].join('\n');
const copyFeedback = editor => {
  const { tone, label, missing } = editor.state().copy;
  return { tone, label, missing };
};

// 排好一篇文章并等它上屏（区块入口：引擎排完隔一小会儿才把预览挂上）。
async function showArticle(editor, title, lines) {
  const before = editor.events.filter(event => event.name === 'fbif:article-session-activated').length;
  assert.equal(await editor.api.handleBlocks({ title, lines: [`<section class="wx-p">正文${title}</section>`, ...lines] }), true);
  await waitFor(() => editor.events.filter(event => event.name === 'fbif:article-session-activated').length > before, { message: `${title} 没上屏` });
}
// 当前文章的更多文章封面后台合成做完（之后的状态只由测试动作决定）。
const moreArticlesSettled = editor => waitFor(
  () => editor.api.getConvLog().some(entry => entry.msg === '更多文章图片已后台准备完成'),
  { message: '更多文章没准备完' },
);

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}`);
  assert.notEqual(start, -1, `${name} should exist`);
  const bodyStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = bodyStart; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}') depth--;
    if (depth === 0) return source.slice(start, i + 1);
  }
  assert.fail(`${name} function body should be complete`);
}

test('copy keeps legacy DOCX skip-upload behavior', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  assert.doesNotMatch(session, /hasDeferredCopyImages/);
  assert.match(session, /materializeLazyImages/);
  assert.match(session, /const skipUploadForThisFile = !!window\._skipUpload && _sourceIsDocx;/);
  assert.match(session, /return ok;/);
});

test('排版规则没由服务端确认（读取中、只有本地缓存）时复制挡住：不写剪贴板，按钮报规则未就绪', async () => {
  for (const ruleState of ['loading', 'cache-only']) {
    const editor = openEditor(fakeTemplate());
    await showArticle(editor, 'A', []);
    editor.window._activeRuleState = ruleState;
    assert.equal(await editor.api.copyContent(), false, ruleState);
    assert.equal(clipboard.writes.length, 0, ruleState);
    assert.deepEqual(copyFeedback(editor), { tone: 'danger', label: '规则未就绪', missing: 0 });
    assert.match(editor.state().error, /排版规则尚未加载成功/);
    assert.equal(editor.api.getClipboardHtml(), '');
  }
});

test('排版规则没由服务端确认时导入停下，提示规则未加载成功并记进排版日志', async () => {
  for (const ruleState of ['loading', 'cache-only']) {
    const editor = openEditor(fakeTemplate());
    editor.window._activeRuleState = ruleState;
    assert.equal(await editor.api.handleBlocks({ title: 'A', lines: ['<section class="wx-p">正文A</section>'] }), false, ruleState);
    assert.match(editor.state().error, /排版规则尚未加载成功/, ruleState);
    assert.ok(
      editor.api.getConvLog().some(entry => entry.level === 'error' && entry.msg === '规则尚未由服务端确认，已停止生成最终排版'),
      ruleState,
    );
  }
});


test('网站渠道跳过公众号导向的图片归一化（内联 logo 不被强制居中）', async () => {
  // 红线#19/#20：normalizeWechatRichHtml 给所有 <img> 强制 display:block + margin:0 auto，
  // 会把网站页脚的内联 FoodTalks logo 误居中（预览与复制都中招）。网站渲染器输出已是干净
  // inline-style（正文图自带居中、logo 故意左对齐），须经渠道感知的 normalizeRich 跳过。
  const engine = await readFile(new URL('../public/js/engine.js', import.meta.url), 'utf8');
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  assert.match(extractFunction(session, 'normalizeRich'), /return normalizeCopyHtml\(template, html\)/, '必须有渠道感知的 normalizeRich 包装器');
  assert.match(session, /function copiesToFoodTalksCms\(\)/, '必须有按模板复制目标的判断');
  assert.match(
    extractFunction(engine, 'normalizeCopyHtml'),
    /if \(copiesToFoodTalksCms\(template\)\) return html/,
    'normalizeRich 必须对复制进 FoodTalks 后台的模板跳过归一化'
  );
  // 预览/页脚更新/复制三条内容路径都须走 normalizeRich，而非裸 normalizeWechatRichHtml。
  assert.match(session, /_articleHtml = normalizeRich\(articleContent\)/);
  assert.match(session, /_footerHtml = bodyOnly \? '' : normalizeRich\(footerContent\)/);
  assert.match(extractFunction(engine, 'inlineCopyHtml'), /return normalizeCopyHtml\(template, processForCopy\(/);
  assert.match(session, /html = withPasteTail\(inlineCopyHtml\(html, themeCSS, config\)\)/, '复制路径必须走 normalizeRich');
});

test('点复制不等后台图片上传、也不等更多文章封面合成：先把当前能粘贴的版本写进剪贴板', async () => {
  const editor = openEditor(fakeTemplate({ footer: MORE_FOOTER }));
  const upload = deferred();
  network.route(isUpload, () => upload.promise.then(() => new Response('', { status: 500 })));
  await showArticle(editor, 'A', [`<section><img src="${IMG}"></section>`]);
  await moreArticlesSettled(editor);
  // 编辑换了一张带标题的卡：复制时要重新合成封面，这张封面一直解不出来。
  images.holdWhere(src => src.includes(encodeURIComponent('/held-cover/')));
  saveCards([{ href: 'https://mp.weixin.qq.com/s/held', title: '合成中的卡片', imgurl: 'https://mmbiz.qpic.cn/held-cover/0' }]);

  assert.equal(await editor.api.copyContent(), true);
  assert.equal(clipboard.writes.length, 1);
  // 卡片封面这时一张都没解出来（一直停着），复制却已经完成：说明复制没等它。
  await waitFor(() => images.held.length > 0, { message: '点复制应顺手开始合成新卡片' });
  assert.match(clipboard.writes[0].html, /正文A/);
  assert.match(clipboard.writes[0].html, /更多文章/);
  assert.deepEqual(copyFeedback(editor), { tone: 'success', label: '已复制', missing: 0 }, '上传没完的位图照样能粘贴，不报缺图');
  upload.resolve();
  images.held.forEach(task => task.resolve(true));
});


test('HTML 源码复制先走同步 selection copy，现代剪贴板挂起也有超时', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const helper = extractFunction(session, 'copyPlainTextToClipboard');
  const legacyIndex = helper.indexOf("document.execCommand('copy')");
  const modernIndex = helper.indexOf('navigator.clipboard.writeText(text)');

  assert.ok(legacyIndex >= 0 && modernIndex > legacyIndex, '同步 selection copy 必须先于可能挂起的现代 API');
  assert.match(helper, /Promise\.race\(/);
  assert.match(helper, /setTimeout\(\(\) => resolve\(false\), 1200\)/);
});


test('后台图片还在准备时复制挡回：不交付站内占位地址，按钮显示图片准备中，准备完自动恢复（飞书导入缺图回归）', async () => {
  // 服务端把 Word 图片剥成 /api/doc-cache/* 占位，位图由后台回填。回填期间点复制曾照常写剪贴板，
  // 粘进公众号后台就是「N 张图缺失」。这里守两件事：准备中不交付缺图产物，且仍然立刻返回。
  const editor = openEditor(fakeTemplate());
  const image = deferred();
  network.route(url => url.endsWith('/api/doc-cache/5f2f40af/image5.png'), () => image.promise.then(PNG));
  await showArticle(editor, 'A', ['<section><img src="/api/doc-cache/5f2f40af/image5.png"></section>']);

  const started = Date.now();
  assert.equal(await editor.api.copyContent(), false, '缺图产物不报复制成功');
  assert.ok(Date.now() - started < 500, '复制立刻返回，不等后台准备');
  assert.equal(clipboard.writes.length, 0, '站内 /api/doc-cache 相对地址不进剪贴板');
  assert.deepEqual(copyFeedback(editor), { tone: 'pending', label: '图片准备中', missing: 0 });

  image.resolve();
  await waitFor(() => editor.state().copy.label === '复制全文', { message: '准备完成后按钮没恢复' });
  assert.equal(await editor.api.copyContent(), true);
  assert.doesNotMatch(clipboard.writes[0].html, /doc-cache/);
  assert.match(clipboard.writes[0].html, /src="data:image\/png;base64,/);
});


test('后台上传没完但图片已经能粘贴（微信图床图）时，复制照常立刻完成', async () => {
  const editor = openEditor(fakeTemplate());
  network.route(isUpload, () => new Promise(() => {}));
  await showArticle(editor, 'A', [`<section><img src="${MMBIZ}"></section>`, `<section><img src="${IMG}"></section>`]);

  assert.equal(await editor.api.copyContent(), true, '只是可选的 OSS 增强没完，不挡复制');
  assert.equal(clipboard.writes.length, 1);
  assert.match(clipboard.writes[0].html, /mmbiz\.qpic\.cn/);
  assert.equal(editor.state().copy.tone, 'success');
});


test('只恢复了预览的草稿拒绝复制，不假报成功', async () => {
  const reason = '文章过大，仅恢复了预览。请重新导入后再复制。';
  const drafts = [
    { closure_state: { article_html: '<p>仍可见的预览正文</p>', copy_unavailable_reason: reason }, dom: { preview_visible: true } },
    // 老草稿没存原因：预览在、复制产物丢了，一样当降级处理。
    { closure_state: { article_html: '<p>仍可见的预览正文</p>' }, dom: { preview_visible: true }, reason: '文章内容过大，仅恢复了预览。请重新导入后再复制。' },
  ];
  for (const { reason: expected = reason, ...draft } of drafts) {
    const reason = expected;
    const editor = openEditor(fakeTemplate());
    assert.equal(editor.api.restoreSnapshot({ schema_version: 1, ...draft, dom: { ...draft.dom, content_area_html: '<p>仍可见的预览正文</p>' } }), true);
    assert.match(editor.previewText(), /仍可见的预览正文/);
    assert.equal(editor.state().error, reason);

    assert.equal(await editor.api.copyContent(), false);
    assert.equal(clipboard.writes.length, 0, '没有安全复制产物，什么都不写');
    assert.equal(editor.state().error, reason);
    assert.deepEqual(copyFeedback(editor), { tone: 'danger', label: '请重新导入', missing: 0 });
  }
});


test('正文复制产物为空（只剩页脚）时不写剪贴板', async () => {
  const editor = openEditor(fakeTemplate());
  assert.equal(await editor.api.handleBlocks({ title: '空稿', lines: ['<section class="wx-p">&nbsp;</section>'] }), true);
  await waitFor(() => editor.state().view === 'article');
  assert.match(editor.previewHtml(), /fake-footer/, '预览里页脚还在');

  assert.equal(await editor.api.copyContent(), false);
  assert.equal(clipboard.writes.length, 0);
  assert.match(editor.state().error, /正文复制产物为空/);
  assert.deepEqual(copyFeedback(editor), { tone: 'danger', label: '请重新导入', missing: 0 });
});


test('网站复制 HTML 成功后按钮报已复制 HTML，写失败报复制失败', async () => {
  const editor = openEditor(fakeTemplate({ id: 'foodtalks-site', copyTarget: 'foodtalks-cms', transferMmbiz: true }));
  await showArticle(editor, 'A', []);
  assert.equal(await editor.api.copyHTMLSource(), true);
  assert.match(clipboard.writes.at(-1).text, /正文A/);
  assert.deepEqual(copyFeedback(editor), { tone: 'success', label: '已复制 HTML', missing: 0 });

  clipboard.fail = true;
  assert.equal(await editor.api.copyHTMLSource(), false);
  assert.deepEqual(copyFeedback(editor), { tone: 'danger', label: '复制失败', missing: 0 });
});

test('剪贴板写失败时报复制失败，不显示已复制', async () => {
  const editor = openEditor(fakeTemplate());
  await showArticle(editor, 'A', []);
  clipboard.fail = true;
  assert.equal(await editor.api.copyContent(), false);
  assert.deepEqual(copyFeedback(editor), { tone: 'danger', label: '复制失败', missing: 0 });
  assert.equal(editor.api.getClipboardHtml(), '');
  assert.equal(editor.state().copying, false);
});


test('more articles prepared footer copy is projected through copy-safe cards before replacing the copy layer', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const prepareFn = session.slice(
    session.indexOf('function prepareMoreArticlesForCopy'),
    session.indexOf('function showPreview')
  );

  assert.match(prepareFn, /const copySafeCards = uploaded\.map\(copySafeMoreArticleCard\)/);
  assert.match(prepareFn, /const mergedFooter = normalizeWechatRichHtml\(mergeMoreArticlesIntoFooter\(baseFooter, copySafeCards\)\)/);
  assert.match(
    prepareFn,
    /await materializeLazyImages\('', mergedFooter,/,
    '更多文章权威重建页脚后，必须重新安全化 Bobo 等本地素材'
  );
  assert.doesNotMatch(prepareFn, /await uploadNonCdnImages\('', mergedFooter,/);
  assert.match(prepareFn, /_footerCopy = materializedFooter\.footerCopy/);
});

test('background image preparation re-projects MP footer copy through copy-safe more-article cards before writeback', async () => {
  const engine = await readFile(new URL('../public/js/engine.js', import.meta.url), 'utf8');
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  assert.match(session, /function copiesToFoodTalksCms\(\)/);
  assert.match(session, /function copySafeFooterAfterImagePreparation\(footerCopy\)/);
  // 渠道只认模板声明的复制目标，不比对模板 id。
  const websiteHelper = extractFunction(engine, 'copiesToFoodTalksCms');
  assert.match(websiteHelper, /template\.copyTarget === 'foodtalks-cms'/);
  assert.doesNotMatch(engine + session, /\.id === 'foodtalks-site'/);
  assert.doesNotMatch(websiteHelper, /\.channel === 'site'/);
  const helper = extractFunction(session, 'copySafeFooterAfterImagePreparation');
  assert.match(helper, /if \(copiesToFoodTalksCms\(\)\) return footerCopy/);
  assert.match(helper, /const cards = loadMoreArticlesCards\(\)/);
  assert.match(helper, /cards\.map\(copySafeMoreArticleCard\)/);
  assert.match(helper, /mergeMoreArticlesIntoFooter\(footerCopy, copySafeCards\)/);
  assert.match(session, /_footerCopy = copySafeFooterAfterImagePreparation\(result\.footerCopy\)/);
});

test('retry upload also re-projects footer copy through copy-safe cards', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const retryFn = extractFunction(session, 'retryUpload()');

  assert.match(retryFn, /_footerCopy = copySafeFooterAfterImagePreparation\(result\.footerCopy\)/);
  assert.doesNotMatch(retryFn, /_footerCopy = result\.footerCopy/);
});



test('恢复草稿时旧版不安全的页脚复制层按复制安全卡片重投影（真引擎）', async () => {
  const mmbizCover = 'https://mmbiz.qpic.cn/sz_mmbiz_jpg/restore-safe-cover/0?wx_fmt=jpeg';
  const ossComposite = 'https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/restore-unsafe.png';
  const card = { href: 'https://mp.weixin.qq.com/s/restore', imgurl: mmbizCover, final_url: ossComposite, title: '旧快照卡片' };
  const legacyUnsafeFooterCopy = mergeIntoFooter(MORE_FOOTER, [card]);
  assert.match(legacyUnsafeFooterCopy, /oss-cn-hangzhou/, '旧草稿里的卡片图是外站地址');

  const editor = openEditor(fakeTemplate());
  saveCards([card]);
  assert.equal(editor.api.restoreSnapshot({
    schema_version: 1,
    closure_state: { article_html: '<p>正文</p>', article_copy: '<p>正文</p>', footer_copy: legacyUnsafeFooterCopy },
    dom: {},
  }), true);

  const restoredFooterCopy = editor.api.captureSnapshot().closure_state.footer_copy;
  assert.doesNotMatch(restoredFooterCopy, /oss-cn-hangzhou/, '复制层不留外站卡片图');
  assert.doesNotMatch(restoredFooterCopy, /linktype="image"/, '合成图不在就整张卡不出，不退回没标题的原封面');
  assert.ok(!restoredFooterCopy.includes(mmbizCover), '不悄悄换成没标题的原封面');
  assert.deepEqual(editor.events.map(event => event.name), ['fbif:article-restored']);
});


test('preview footer and copy footer are separate so preview data images do not leak into copy', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');

  assert.match(session, /ensureCopyCompositeDataUrl/, 'copy-safe 层必须走严格合成，不得复用会吞错的 preview helper');
  assert.match(session, /async function copySafeMoreArticleCardForFooter/, '初始复制层必须有复制专用卡片生成器');
  assert.match(
    session,
    /await Promise\.all\(cards\.map\(copySafeMoreArticleCardForFooter\)\)/,
    '初始 copy-safe footer 必须先生成本地合成位图，不能直接退回原始封面'
  );
  const helper = extractFunction(session, 'copySafeMoreArticleCardForFooter');
  assert.doesNotMatch(helper, /compositePreviewDataUrl/, 'copy-safe 生成器不得调用会失败后退回 imgurl 的 preview helper');
  assert.match(session, /footerCopy = await buildFooterWithMoreArticles\(baseFooterHtml, \{[\s\S]{0,180}copySafe: true,[\s\S]{0,180}canCommitCards:/);
  assert.match(session, /footerCopy: session\.footerCopy/);
  assert.match(session, /_footerCopy = bodyOnly \? '' : normalizeRich\(\(opts && opts\.footerCopy\) \|\| footerContent\)/);
  assert.match(session, /const copySafeMerged = await buildFooterWithMoreArticles\(base, \{[\s\S]*?copySafe: true,[\s\S]*?\}\)/);
  assert.match(session, /_articleSession\.footerCopy = copySafeMerged/);
});

test('initial copy-safe more-article helper emits data bitmap and fails closed on composite errors', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const copySafeHelper = new Function('deps', `
    with (deps) {
      ${extractFunction(session, 'moreArticleCardNeedsCopyComposite')}
      async ${extractFunction(session, 'copySafeMoreArticleCardForFooter')}
      return copySafeMoreArticleCardForFooter;
    }
  `)({
    ensureCopyCompositeDataUrl: async (card) => {
      card.copy_data_url = 'data:image/png;base64,initial-copy-composite';
      card.copy_data_key = copyCompositeCacheKey(card);
      return card.copy_data_url;
    },
    copySafeMoreArticleCard,
  });

  const card = {
    href: 'https://mp.weixin.qq.com/s/a',
    imgurl: 'https://mmbiz.qpic.cn/sz_mmbiz_jpg/cover-a/0?wx_fmt=jpeg',
    title: '初始复制层必须有标题',
  };
  const copyCard = await copySafeHelper(card);
  const merged = mergeIntoFooter([
    '<section data-role="paragraph">',
    '<section style="margin:20px 8px 20px;padding:0;text-align:center;"><strong>/ 更多文章 /</strong></section>',
    '<section style="text-align: center;" data-card-inset="8"></section>',
    '</section>',
  ].join('\n'), [copyCard]);

  assert.match(merged, /linktype="image"/);
  assert.match(merged, /imgurl="https:\/\/mmbiz\.qpic\.cn\/sz_mmbiz_jpg\/cover-a\/0\?wx_fmt=jpeg"/);
  assert.match(merged, /src="data:image\/png;base64,initial-copy-composite"/);

  const failingHelper = new Function('deps', `
    with (deps) {
      ${extractFunction(session, 'moreArticleCardNeedsCopyComposite')}
      async ${extractFunction(session, 'copySafeMoreArticleCardForFooter')}
      return copySafeMoreArticleCardForFooter;
    }
  `)({
    ensureCopyCompositeDataUrl: async () => {
      throw new Error('copy composite failed');
    },
    copySafeMoreArticleCard,
  });
  await assert.rejects(
    () => failingHelper({ ...card, title: '失败不能复制原封面' }),
    /copy composite failed/,
    '初始 copy-safe 合成失败必须阻断，不能继续生成无标题原封面'
  );
});

test('复制警告只看最终剪贴板里的不安全图（src 和 imgurl）；位图上传失败不算缺图', async () => {
  const leaky = openEditor(fakeTemplate());
  await showArticle(leaky, 'A', ['<section imgurl="data:image/jpeg;base64,cHJldmlldw=="><span>卡片</span></section>']);
  await moreArticlesSettled(leaky);
  assert.equal(await leaky.api.copyContent(), true);
  assert.deepEqual(copyFeedback(leaky), { tone: 'warning', label: '已复制，1 张图缺失', missing: 1 });
  // 下一篇或清空时警告态要复位，不能把上一篇的缺图提示带过去。
  await showArticle(leaky, 'A2', ['<section imgurl="data:image/jpeg;base64,cHJldmlldw=="><span>卡片</span></section>']);
  assert.deepEqual(copyFeedback(leaky), { tone: 'idle', label: '复制全文', missing: 0 }, '下一篇应清掉上一篇的复制警告');
  await moreArticlesSettled(leaky);
  assert.equal(await leaky.api.copyContent(), true);
  assert.equal(copyFeedback(leaky).tone, 'warning');
  leaky.api.clearArticle();
  assert.deepEqual(copyFeedback(leaky), { tone: 'idle', label: '复制全文', missing: 0 }, '清空文章应清掉复制警告');

  const bitmap = openEditor(fakeTemplate());
  await showArticle(bitmap, 'B', [`<section><img src="${IMG}"></section>`]);
  await waitFor(() => bitmap.state().retry.visible, { message: '上传失败后应亮重试' });
  assert.equal(await bitmap.api.copyContent(), true);
  assert.deepEqual(copyFeedback(bitmap), { tone: 'success', label: '已复制', missing: 0 }, '后台 OSS 上传失败不能代替最终剪贴板检查');
  assert.ok(clipboard.writes.at(-1).html.includes(IMG));
});


test('过期上传失败引用只保留当前复制产物中仍存在的图片', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const filterFailedImageRefsInHtml = new Function(`
    ${extractFunction(session, 'filterFailedImageRefsInHtml')}
    return filterFailedImageRefsInHtml;
  `)();

  const current = 'data:image/png;base64,current';
  const stale = 'data:image/png;base64,stale-footer';
  const prefixOnly = 'data:image/png;base64,cur';
  assert.deepEqual(
    filterFailedImageRefsInHtml([stale, prefixOnly, current, current, ''], `<img src="${current}">`),
    [current],
    '失败列表必须以当前复制 HTML 为真值，并去重'
  );
});

test('materialized DOCX image srcs are copy-safe but metadata image refs still warn', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const findUnsafeCopyImageRefs = new Function('sitePath', `
    ${extractFunction(session, 'isUnsafeCopyImageRef')}
    ${extractFunction(session, 'findUnsafeCopyImageRefs')}
    return findUnsafeCopyImageRefs;
  `)(sitePath);

  const refs = findUnsafeCopyImageRefs(`
    <p><img src="data:image/png;base64,docx-image"></p>
    <p><img src="blob:docx-local-image"></p>
    <section imgurl="data:image/jpeg;base64,preview-leak"></section>
    <p><img src="/api/doc-cache/article/image1.png"></p>
    <p><img src="https://cdn.example.com/article/image2.png"></p>
  `);

  assert.deepEqual(refs, [
    'blob:docx-local-image',
    'data:image/jpeg;base64,preview-leak',
    '/api/doc-cache/article/image1.png',
  ]);
});

test('粘贴纯文字只排正文：不出标题和页脚，复制里也没有页脚', async () => {
  const template = fakeTemplate();
  const editor = openEditor(template);
  editor.api.handleText('第一段\n\n第二段');
  await waitFor(() => editor.state().view === 'article');
  assert.equal(editor.state().bodyOnly, true);
  assert.equal(editor.state().title, '');
  assert.equal(template.footerCalls.length, 0, '不生成页脚');

  assert.equal(await editor.api.copyContent(), true);
  const { html, text } = clipboard.writes[0];
  assert.match(html, /第一段[\s\S]*第二段/);
  assert.doesNotMatch(html, /页脚/);
  assert.match(text, /第一段/);
});


const sticker = await loadTemplate('sticker');
const STICKER_TEXT = '“这是啥？”\n\n“马冬莓。”';
const STICKER_HTML = '<p>“这是啥？”<br><br>“马冬莓。”</p>';
const stickerDraft = (articleSession, extra = {}) => ({
  schema_version: 1,
  closure_state: { article_body_only: true, article_copy: '<p>甲</p>', article_session: { templateId: 'sticker', ...articleSession }, ...extra },
  dom: { preview_visible: true, article_text_preview: true, content_area_html: '<p>甲</p>' },
});

test('贴图复制原样写模板给的 <p>…<br>…</p> 与纯文本，不内联、不归一化、不加光标段', async () => {
  const editor = openEditor(sticker);
  editor.api.handleText(STICKER_TEXT);
  await waitFor(() => editor.state().view === 'article');

  assert.equal(await editor.api.copyContent(), true);
  assert.deepEqual(clipboard.writes, [{ html: STICKER_HTML, text: STICKER_TEXT }], '剪贴板 text/html 与 text/plain 就是模板给的那份');
  assert.deepEqual(copyFeedback(editor), { tone: 'success', label: '已复制', missing: 0 });
  assert.equal(editor.api.getClipboardHtml(), STICKER_HTML);
});


test('贴图复制同样受规则未就绪与降级恢复两道门；没有字就不写剪贴板', async () => {
  const unresolved = openEditor(sticker);
  unresolved.api.handleText(STICKER_TEXT);
  await waitFor(() => unresolved.state().view === 'article');
  unresolved.window._activeRuleState = 'loading';
  assert.equal(await unresolved.api.copyContent(), false);
  assert.equal(unresolved.state().copy.label, '规则未就绪');

  const degraded = openEditor(sticker);
  assert.equal(degraded.api.restoreSnapshot(stickerDraft(
    { clipboard: { html: '<p>甲</p>', text: '甲' } },
    { copy_unavailable_reason: '文章内容过大，仅恢复了预览。请重新导入后再复制。' },
  )), true);
  assert.equal(await degraded.api.copyContent(), false);
  assert.equal(degraded.state().copy.label, '请重新导入');

  const empty = openEditor(sticker);
  assert.equal(empty.api.restoreSnapshot(stickerDraft({ clipboard: { html: '<p></p>', text: '' } })), true);
  assert.equal(await empty.api.copyContent(), false);
  assert.match(empty.state().error, /正文为空/);
  assert.equal(empty.state().copy.label, '请重新导入');

  assert.deepEqual(clipboard.writes, []);
});


test('剪贴板写失败时贴图复制报失败、不显示已复制', async () => {
  const editor = openEditor(sticker);
  editor.api.handleText(STICKER_TEXT);
  await waitFor(() => editor.state().view === 'article');
  clipboard.fail = true;
  assert.equal(await editor.api.copyContent(), false);
  assert.deepEqual(copyFeedback(editor), { tone: 'danger', label: '复制失败', missing: 0 });
  assert.equal(editor.api.getClipboardHtml(), '');
});


test('新文章导入原子作废上一篇的更多文章预热 job（防跨文章卡片污染）', async () => {
  // 红线#9：更多文章卡片是单篇 curation。清卡片(makeFreshUploadCards)与作废预热 job 必须原子同处，
  // 否则两步之间的窗口（loadBaseFooterHtml/buildFooterWithMoreArticles 两个 await + 200ms setTimeout）
  // 里，上一篇在途 job 会 resolve 并把旧卡片写回存储，下一篇 loadMoreArticlesCards 读到旧卡片
  // （codex re-review #2/#3）。
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  // 原子复位 helper：三要素同处。
  const helper = session.slice(session.indexOf('function resetMoreArticlesForNewArticle'));
  const helperBody = helper.slice(0, helper.indexOf('\n  function '));
  assert.match(helperBody, /saveMoreArticlesCards\(makeFreshUploadCards\(\)\)/, 'helper 须重置卡片');
  // S2：seq++ 裸计数器收敛为版本门，作废语义等价（moreArticlesGate.invalidate）。
  assert.match(helperBody, /moreArticlesGate\.invalidate\(\)/, 'helper 须作废在途 job（版本门）');
  assert.match(helperBody, /_moreArticlesCopyJob = null/, 'helper 须 job=null 让本篇重建');
  // 三处新稿路径都通过 session 构建传 reset 标记，不得再裸调 saveMoreArticlesCards+refreshSidebar
  // （漏作废 → 暴露窗口）。
  assert.doesNotMatch(
    session,
    /saveMoreArticlesCards\(makeFreshUploadCards\(\)\);\n\s*if \(window\._refreshMoreArticlesSidebar\)/,
    '新稿点不得裸调 saveMoreArticlesCards+refreshSidebar，须走原子 helper'
  );
  const buildSession = session.slice(session.indexOf('async function buildArticleSession'), session.indexOf('function activateArticleSession'));
  assert.match(
    buildSession,
    /if \(options\.resetArticleArtifacts\) resetMoreArticlesForNewArticle\(\)/,
    'session 构建应负责原子 reset'
  );
  assert.ok((session.match(/resetArticleArtifacts: true/g) || []).length >= 2, '单篇/blocks 两处新稿入口都要传 reset 标记');
  // 双保险：在途 job resolve 的两个 await 边界都校验版本门，过期则自我丢弃，不写回 _footerCopy。
  assert.ok((session.match(/if \(gate\.stale\(\)\) return false/g) || []).length >= 2, '≥2 处版本门校验（原 742/747 seq 校验）');
  // showPreview 仍保留作废，供 rerender（同篇换配置）丢弃旧预热并重建。
  const showPreview = session.slice(session.indexOf('function showPreview('));
  const resetZone = showPreview.slice(0, showPreview.indexOf('// Split layout'));
  assert.match(resetZone, /_moreArticlesCopyJob = null/, 'showPreview 保留作废供 rerender');
});

test('更多文章连着改两次卡片：只有最后一次回写预览、复制层和存下的卡片', async () => {
  const editor = openEditor(fakeTemplate({ footer: MORE_FOOTER }));
  await showArticle(editor, 'A', []);
  await moreArticlesSettled(editor);
  images.holdWhere(src => src.includes(encodeURIComponent('/old-edit/')));
  const oldCards = [{ href: 'https://mp.weixin.qq.com/s/old-edit', title: '旧的一次编辑', imgurl: 'https://mmbiz.qpic.cn/old-edit/0' }];
  const newCards = [{ href: 'https://mp.weixin.qq.com/s/new-edit', title: '新的一次编辑', imgurl: 'https://mmbiz.qpic.cn/new-edit/0' }];

  const first = editor.api.updateMoreArticles(oldCards);
  await waitFor(() => images.held.length === 1);
  const second = editor.api.updateMoreArticles(newCards);
  assert.equal(await second, true);
  images.held[0].resolve(true);
  assert.equal(await first, false, '旧的那次合成完也不回写');
  await settle(20);

  assert.match(editor.previewHtml(), /s\/new-edit/);
  assert.doesNotMatch(editor.previewHtml(), /s\/old-edit/);
  assert.deepEqual(loadCards().map(card => card.title), ['新的一次编辑'], '旧任务不把旧卡片存回去');
  assert.equal(await editor.api.copyContent(), true);
  assert.match(clipboard.writes[0].html, /s\/new-edit/);
  assert.doesNotMatch(clipboard.writes[0].html, /s\/old-edit/);
});


test('网站渠道还有微信图床图没转存时挡住复制：转存中报图片准备中，转存失败报图片需重试', async () => {
  const editor = openEditor(fakeTemplate({ id: 'foodtalks-site', copyTarget: 'foodtalks-cms', transferMmbiz: true }));
  const transfer = deferred();
  network.route(isTransfer, () => transfer.promise.then(() => new Response(JSON.stringify({ results: {} }))));
  await showArticle(editor, 'A', [`<section><img src="${MMBIZ}"></section>`]);

  assert.equal(await editor.api.copyContent(), false);
  assert.deepEqual(copyFeedback(editor), { tone: 'pending', label: '图片准备中', missing: 0 });

  transfer.resolve();
  await waitFor(() => editor.state().retry.visible, { message: '转存失败后应亮重试' });
  assert.equal(await editor.api.copyContent(), false);
  assert.deepEqual(copyFeedback(editor), { tone: 'danger', label: '图片需重试', missing: 0 });
  assert.equal(clipboard.writes.length, 0, '微信图床图粘进网站会变防盗链占位，不能交付');
});


test('复制末尾的零高度光标段只给公众号，网站不加', async () => {
  const wechat = openEditor(fakeTemplate());
  await showArticle(wechat, 'A', []);
  assert.equal(await wechat.api.copyContent(), true);
  assert.ok(clipboard.writes.at(-1).html.endsWith(PASTE_TAIL));

  const site = openEditor(fakeTemplate({ id: 'foodtalks-site', copyTarget: 'foodtalks-cms', transferMmbiz: true }));
  await showArticle(site, 'B', []);
  assert.equal(await site.api.copyContent(), true);
  assert.match(clipboard.writes.at(-1).html, /正文B/);
  assert.ok(!clipboard.writes.at(-1).html.includes(PASTE_TAIL));
});


test('footer original and repost notices come from behavior rules', async () => {
  const engine = await readFile(new URL('../public/js/engine.js', import.meta.url), 'utf8');

  assert.match(engine, /getActiveRuleBehavior/);
  assert.match(engine, /footer_original_notice/);
  assert.match(engine, /footer_repost_notice/);
  assert.match(engine, /renderBehaviorTemplate/);
  assert.doesNotMatch(engine, /const after = '\* 本文为转载，不代表FBIF立场。'/);
  assert.match(engine, /\* 本文为转载文章。/);
});

test('deploy writes role-based rule admin credentials to production env', async () => {
  const workflow = await readFile(new URL('../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  assert.match(workflow, /RULE_SUPER_ADMIN_OPEN_IDS:\s*\$\{\{ secrets\.RULE_SUPER_ADMIN_OPEN_IDS \}\}/);
  assert.match(workflow, /RULE_SUPER_ADMIN_OPEN_IDS=%s\\n/);
  // 管理员服务令牌 2026-10-26 起由 FBIF 中台下发到服务器的 /etc/fbif-hub/env/layout.env，
  // CI 不再持有、也不写进 .env（见 tests/deploy-transaction.test.mjs）。
  assert.doesNotMatch(workflow, /secrets\.PUBLISH_ADMIN_SERVICE_TOKEN/);
  assert.doesNotMatch(workflow, /PUBLISH_ADMIN_SERVICE_TOKEN=%s/);
  assert.doesNotMatch(workflow, /ADMIN_PASSWORD/);
});
