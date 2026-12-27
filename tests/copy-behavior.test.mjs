import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { copyCompositeCacheKey, copySafeMoreArticleCard } from '../public/js/more-articles.js';
import { mergeIntoFooter } from '../public/js/more-articles-footer.js';
import { normalizeWechatRichHtml } from '../public/js/wechat-normalize.js';
import { sitePath } from '../public/js/site-base.js';
import {
  openEditor, fakeTemplate, loadTemplate, network, clipboard, images, deferred, tick, waitFor,
  resetWorld, PASTE_TAIL, ossResults, openPage, makeDocx,
} from './helpers/editor-host.mjs';
import { extractFunction } from './helpers/source.mjs';
import { copyText } from '../public/js/clipboard.js';
import { applyRepostTransform } from '../public/js/engine.js';
import { loadCards, saveCards } from '../public/js/more-articles.js';

// 复制的行为在真引擎上跑（tests/helpers/editor-host.mjs）：网络、剪贴板、图片解码可控，
// 断言只看编辑器拿到的界面状态（copy.tone / copy.label / error）、剪贴板里写了什么、api 的返回值。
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

test('Word 稿在跳过上传的账号里：图片只在本机准备成位图，不往 OSS 传，复制照样完成', async () => {
  for (const skipUpload of [true, false]) {
    resetWorld();
    const bodyUploads = [];
    network.route(url => url.endsWith(OSS), (url, init) => {
      const keys = Object.keys(JSON.parse(String(init.body)).base64_images || {});
      if (!keys.some(key => key.startsWith('more_article'))) bodyUploads.push(keys);
      return new Response('', { status: 500 });
    });
    const editor = openEditor(fakeTemplate(), { windowProps: { _skipUpload: skipUpload } });
    assert.equal(await editor.api.handleFile(await makeDocx('A.docx', '甲文', { image: true })), true);
    await waitFor(() => editor.state().view === 'article');
    if (skipUpload) {
      await waitFor(() => editor.state().copy.label === '复制全文' && !editor.state().status, { message: '本机图片没准备完' });
      assert.equal(await editor.api.copyContent(), true);
      const html = clipboard.writes.at(-1).html;
      assert.match(html, /src="data:image\/png;base64,/, 'Word 图片在复制里是位图');
      assert.doesNotMatch(html, /blob:/);
      assert.deepEqual(bodyUploads, [], '跳过上传的账号不传正文图');
    } else {
      await waitFor(() => bodyUploads.length > 0, { message: '普通账号应上传正文图' });
    }
  }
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

test('复制进 FoodTalks 后台的模板不做公众号图片归一化：内联 logo 在预览和复制里都不被强制居中', async () => {
  // 红线 19/20：公众号归一化给所有 <img> 加 display:block + margin:0 auto，会把网站页脚的内联 logo 挪到中间。
  // 渠道只看模板声明的复制目标（copyTarget），不看模板 id。
  const LOGO = '<section><img src="https://cdn.example.com/logo.png" style="display: inline-block; width: 80px;"></section>';
  const imgStyles = html => [...html.matchAll(/<img [^>]*style="([^"]*)"/g)].map(match => match[1]);
  const cases = [
    { template: fakeTemplate({ id: 'cms-account', copyTarget: 'foodtalks-cms' }), centered: false },
    { template: fakeTemplate(), centered: true },
  ];
  for (const { template, centered } of cases) {
    resetWorld();
    const editor = openEditor(template);
    await showArticle(editor, 'A', [LOGO]);
    assert.equal(await editor.api.copyContent(), true);
    for (const [where, html] of [['预览', editor.previewHtml()], ['复制', clipboard.writes.at(-1).html]]) {
      const [style] = imgStyles(html);
      assert.ok(style, `${where}里有 logo`);
      assert.equal(/display:\s*block/.test(style), centered, `${where}：${template.copyTarget || '公众号'} ${style}`);
    }
  }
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

test('HTML 源码复制先走同步 selection copy，现代剪贴板挂起也在 1.2 秒后放弃', async t => {
  const page = openPage();
  page.document.execCommand = command => command === 'copy';
  assert.equal(await copyText('<p>源码</p>'), true);
  assert.equal(clipboard.writes.length, 0, '同步复制成功就不碰现代剪贴板');

  page.document.execCommand = () => false;
  const writeText = navigator.clipboard.writeText;
  navigator.clipboard.writeText = () => new Promise(() => {});
  t.after(() => { navigator.clipboard.writeText = writeText; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = copyText('<p>源码</p>');
  await Promise.resolve();
  t.mock.timers.tick(1199);
  let settled = false;
  pending.then(() => { settled = true; });
  await Promise.resolve();
  assert.equal(settled, false, '1.2 秒内还在等');
  t.mock.timers.tick(1);
  assert.equal(await pending, false, '挂起的现代剪贴板超时算复制失败');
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

// 红线 23：更多文章卡片在复制层里只能是本地合成位图（src=data:image/png），imgurl 留微信图床原封面；
// 合成图上传到 OSS 后的外站地址只给预览用。页脚复制层有三处会被改写，每处都要重新投影成复制安全卡片。
const OSS_HOST = 'oss-cn-hangzhou.aliyuncs.com';
const ossBody = init => JSON.parse(String(init.body));
const ossEverything = payload => ossResults(Object.fromEntries(
  Object.keys(payload.base64_images || {}).map(key => [key, `https://fbif.${OSS_HOST}/wechat-layout/${key}.png`]),
));
const isCompositeUpload = payload => Object.keys(payload.base64_images || {}).some(key => key.startsWith('more_article'));
function assertCopySafeCards(html) {
  const more = html.slice(html.indexOf('/ 更多文章 /'));
  assert.ok(!more.includes(OSS_HOST), '更多文章卡片不留 OSS 外站图');
  const cards = more.match(/<a [^>]*linktype="image"[^>]*>[\s\S]*?<\/a>/g) || [];
  assert.ok(cards.length > 0, '复制里有更多文章卡片');
  for (const card of cards) {
    assert.match(card, /imgurl="https:\/\/mmbiz\.qpic\.cn\//, '卡片 imgurl 是微信图床原封面');
    assert.match(card, /<img [^>]*src="data:image\/png;base64,/, '卡片图是本地合成位图');
  }
}

test('更多文章封面合成并上传 OSS 后，复制里的卡片仍是本地位图', async () => {
  network.route(url => url.endsWith(OSS), (url, init) => ossEverything(ossBody(init)));
  const editor = openEditor(fakeTemplate({ footer: MORE_FOOTER }));
  await showArticle(editor, 'A', [`<section><img src="${IMG}"></section>`]);
  await moreArticlesSettled(editor);
  assert.equal(await editor.api.copyContent(), true);
  assertCopySafeCards(clipboard.writes.at(-1).html);
});

test('正文图片先传完、更多文章还在合成时，上传回写的页脚复制层不带 OSS 卡片图', async () => {
  const composites = deferred();
  network.route(url => url.endsWith(OSS), (url, init) => {
    const payload = ossBody(init);
    return isCompositeUpload(payload) ? composites.promise.then(() => ossEverything(payload)) : ossEverything(payload);
  });
  const editor = openEditor(fakeTemplate({ footer: MORE_FOOTER }));
  await showArticle(editor, 'A', [`<section><img src="${IMG}"></section>`]);
  await waitFor(() => editor.api.getConvLog().some(entry => entry.msg === '全部图片上传成功'), { message: '正文图片没传完' });
  assert.equal(await editor.api.copyContent(), true);
  assertCopySafeCards(clipboard.writes.at(-1).html);
  composites.resolve();
  await moreArticlesSettled(editor);
});

test('上传失败后重试成功，回写的页脚复制层不带 OSS 卡片图', async () => {
  // 固定先后：卡片合成先做完，正文和页脚图片的首轮上传随后失败，失败清单里就有卡片位图。
  const firstRound = deferred();
  let ossUp = false;
  network.route(url => url.endsWith(OSS), (url, init) => {
    const payload = ossBody(init);
    if (ossUp) return ossEverything(payload);
    const fail = () => new Response('', { status: 500 });
    return isCompositeUpload(payload) ? fail() : firstRound.promise.then(fail);
  });
  const editor = openEditor(fakeTemplate({ footer: MORE_FOOTER }));
  await showArticle(editor, 'A', [`<section><img src="${IMG}"></section>`]);
  await moreArticlesSettled(editor);
  firstRound.resolve();
  await waitFor(() => editor.state().retry.visible, { message: '上传失败后应亮重试' });
  ossUp = true;
  assert.equal(await editor.api.retryUpload(), true);
  assert.equal(await editor.api.copyContent(), true);
  assertCopySafeCards(clipboard.writes.at(-1).html);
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
  assert.match(session, /footerCopy = await buildFooterWithMoreArticles\(footerCtx, baseFooterHtml, \{[\s\S]{0,180}copySafe: true,[\s\S]{0,180}canCommitCards:/);
  assert.match(session, /footerCopy: session\.footerCopy/);
  assert.match(session, /_footerCopy = bodyOnly \? '' : normalizeRich\(\(opts && opts\.footerCopy\) \|\| footerContent\)/);
  assert.match(session, /const copySafeMerged = await buildFooterWithMoreArticles\(footerCtx, base, \{[\s\S]*?copySafe: true,[\s\S]*?\}\)/);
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

test('新文章导入作废上一篇在途的更多文章合成：上一篇的卡片不写回下一篇', async () => {
  // 红线 9：更多文章卡片是单篇的。上一篇的合成在下一篇做完后才回来，也不得把它的卡片写进存储或复制层。
  const lateA = deferred();
  let holdNext = false;
  let heldA = false;
  network.route(url => url.endsWith(OSS), (url, init) => {
    const payload = ossBody(init);
    if (!isCompositeUpload(payload) || !holdNext) return ossEverything(payload);
    holdNext = false;
    heldA = true;
    return lateA.promise.then(() => ossEverything(payload));
  });
  // 新稿默认没有推荐卡：下一篇不开自己的合成，只靠导入时作废上一篇的。
  const editor = openEditor(fakeTemplate({ footer: MORE_FOOTER }), {
    windowProps: { _activeConfig: { config: { more_articles_enabled: true, more_articles_default_cards: [] } } },
  });
  await showArticle(editor, 'A', []);
  holdNext = true;
  assert.equal(await editor.api.updateMoreArticles([
    { href: 'https://mp.weixin.qq.com/s/only-a', title: 'A 的推荐', imgurl: 'https://mmbiz.qpic.cn/sz_mmbiz_jpg/only-a/0?wx_fmt=jpeg' },
  ]), true);
  await waitFor(() => heldA, { message: 'A 的卡片没开始合成上传' });

  await showArticle(editor, 'B', []);
  assert.deepEqual(loadCards(), [], '下一篇从空卡片开始');
  const logB = editor.api.getConvLog();
  lateA.resolve();
  await tick(20);
  assert.ok(loadCards().every(card => !card.href.includes('only-a')), '存下的卡片不是上一篇的');
  assert.deepEqual(editor.api.getConvLog(), logB, '上一篇的合成不写下一篇的日志');
  assert.equal(await editor.api.copyContent(), true);
  assert.match(clipboard.writes.at(-1).html, /正文B/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /only-a/);
});

test('旧稿在新编辑器里恢复后，修改推荐会同步更新预览和复制内容', async () => {
  const template = fakeTemplate({ footer: MORE_FOOTER });
  const before = openEditor(template);
  await showArticle(before, '旧稿', []);
  await moreArticlesSettled(before);
  const card = id => ({
    href: 'https://mp.weixin.qq.com/s/' + id, title: id, imgurl: 'https://mmbiz.qpic.cn/' + id + '/0',
  });
  assert.equal(await before.api.updateMoreArticles([card('before-restore')]), true);
  const snapshot = JSON.parse(JSON.stringify(before.api.captureSnapshot()));

  const after = openEditor(template);
  assert.equal(after.api.restoreSnapshot(snapshot), true);
  assert.match(after.previewHtml(), /s\/before-restore/);
  assert.equal(await after.api.updateMoreArticles([card('after-restore')]), true);
  assert.equal(await after.api.copyContent(), true);
  for (const html of [after.previewHtml(), clipboard.writes.at(-1).html]) {
    assert.match(html, /正文旧稿/);
    assert.match(html, /s\/after-restore/);
    assert.doesNotMatch(html, /s\/before-restore/);
  }
});

test('恢复纯正文或空稿时不沿用上篇的推荐编辑回调', async () => {
  const editor = openEditor(fakeTemplate({ footer: MORE_FOOTER }));
  await showArticle(editor, '原稿', []);
  await moreArticlesSettled(editor);
  const snap = editor.api.captureSnapshot();
  for (const dom of [{ preview_visible: true, article_text_preview: true }, { preview_visible: false }]) {
    assert.equal(editor.api.restoreSnapshot(snap), true);
    assert.equal(editor.api.restoreSnapshot({ ...snap, dom }), true);
    assert.equal(await editor.api.updateMoreArticles([]), false);
  }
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
  await tick(20);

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

test('公众号老页脚的原创、转载声明用规则里的文案，没配才用默认', () => {
  const footer = '<p>* 本文为FBIF原创，欢迎转发朋友圈；</p><!--REPOST_BULLET2_START--><p>第二条</p><!--REPOST_BULLET2_END-->';
  const ctx = { rawRule: { behavior: { templates: {
    footer_original_notice: '* 本文为测试号独家首发；',
    footer_repost_notice: '* 本文转自合作媒体。',
  } } } };
  assert.equal(applyRepostTransform(ctx, footer, false), '<p>* 本文为测试号独家首发；</p><!--REPOST_BULLET2_START--><p>第二条</p><!--REPOST_BULLET2_END-->');
  assert.equal(applyRepostTransform(ctx, footer, true), '<p>* 本文转自合作媒体。</p>', '转载稿换声明并去掉只给原创的第二条');
  assert.equal(applyRepostTransform({ rawRule: null }, footer, true), '<p>* 本文为转载文章。</p>');
});
