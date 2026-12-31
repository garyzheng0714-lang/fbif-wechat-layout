// 回归测试：FoodTalks 网站渠道轻编辑复制、连点不卡死、4MB 草稿与公众号隔离、
// 恢复草稿不死锁、旧稿迟到不串稿、自动转载切版式、.doc 网站渠道及同篇重排保改字。
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';

import {
  openEditor, fakeTemplate, network, clipboard, deferred, tick, waitFor, resetWorld, loadModule,
} from './helpers/editor-host.mjs';

const { captureChannel, clearChannel, connectSessionRestore, restoreChannel } = await loadModule('session-restore.js');
const foodtalksSite = (await loadModule('templates/foodtalks-site.js')).default;
const { SITE_BOTTOM_BLOCKS_DEFAULT } = await loadModule('footer-segments-defaults.js');

test.beforeEach(resetWorld);

const OSS = '/api/oss-upload';
const MMBIZ_A = 'https://mmbiz.qpic.cn/mmbiz_jpg/sampleA/640?wx_fmt=jpeg&from=appmsg';
const MMBIZ_A_HTML = 'https://mmbiz.qpic.cn/mmbiz_jpg/sampleA/640?wx_fmt=jpeg&amp;from=appmsg';
const MMECOA_B = 'https://mmecoa.qpic.cn/mmecoa_jpg/sampleB/640?wx_fmt=jpeg&from=appmsg';
const MMECOA_B_HTML = 'https://mmecoa.qpic.cn/mmecoa_jpg/sampleB/640?wx_fmt=jpeg&amp;from=appmsg';
const MMBIZ_FAIL = 'https://mmbiz.qpic.cn/mmbiz_jpg/sampleFail/640?wx_fmt=jpeg&from=appmsg';
const MMBIZ_FAIL_HTML = 'https://mmbiz.qpic.cn/mmbiz_jpg/sampleFail/640?wx_fmt=jpeg&amp;from=appmsg';

const isTransfer = (url, init) => url.endsWith(OSS) && /"urls"/.test(String(init && init.body || ''));
const isBase64Upload = (url, init) => url.endsWith(OSS) && /"base64_images"/.test(String(init && init.body || ''));
const jsonResponse = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

function siteTemplate(overrides = {}) {
  return fakeTemplate({
    id: 'foodtalks-site',
    copyTarget: 'foodtalks-cms',
    transferMmbiz: true,
    footer: '',
    ...overrides,
  });
}

async function showArticle(editor, title, lines) {
  const before = editor.events.filter(event => event.name === 'fbif:article-session-activated').length;
  assert.equal(await editor.api.handleBlocks({ title, lines }), true);
  await waitFor(
    () => editor.events.filter(event => event.name === 'fbif:article-session-activated').length > before,
    { message: `${title} 没上屏` },
  );
}

async function makeLargeDocx(name, imageCount, rawBytesPerImage) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  const drawings = [];
  const rels = [];
  const payload = Buffer.alloc(rawBytesPerImage, 0x41);
  // PNG 头便于解码与 MIME 识别
  payload[0] = 0x89; payload[1] = 0x50; payload[2] = 0x4e; payload[3] = 0x47;
  payload[4] = 0x0d; payload[5] = 0x0a; payload[6] = 0x1a; payload[7] = 0x0a;
  for (let i = 0; i < imageCount; i += 1) {
    const rid = `rId${i + 1}`;
    // 让每张图首尾字节不同，验证多图不串号
    payload[8] = i + 1;
    payload[rawBytesPerImage - 1] = i + 1;
    zip.file(`word/media/image${i + 1}.png`, Buffer.from(payload));
    rels.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i + 1}.png"/>`);
    drawings.push(`<w:p><w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${rid}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`);
  }
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body><w:p><w:r><w:t>大草稿正文</w:t></w:r></w:p>${drawings.join('')}</w:body>
</w:document>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return new File([bytes], name, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

test('网站渠道轻编辑复制：转存中拦截、完成后带 OSS 不漏微信图、部分失败删块放行、重试后无 outline-offset 与 ed-site-flash 残留', async () => {
  const firstTransfer = deferred();
  let round = 0;
  network.route(isTransfer, (url, init) => {
    round += 1;
    const body = JSON.parse(String(init.body));
    const currentRound = round;
    const reply = () => {
      const results = {};
      for (const raw of body.urls || []) {
        if (currentRound === 1 && raw.includes('sampleFail')) {
          results[raw] = null;
        } else if (raw.includes('sampleA')) {
          results[raw] = 'https://cdn.fbif.test/oss/a.jpg?x=1&y=2';
        } else if (raw.includes('sampleB')) {
          results[raw] = 'https://cdn.fbif.test/oss/b.jpg';
        } else if (raw.includes('sampleFail')) {
          results[raw] = 'https://cdn.fbif.test/oss/recovered.jpg';
        }
      }
      return jsonResponse({ results });
    };
    return currentRound === 1 ? firstTransfer.promise.then(reply) : reply();
  });

  const editor = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  assert.equal(typeof editor.api.copyEditedContent, 'function', '引擎应暴露受控编辑复制入口 copyEditedContent');

  await showArticle(editor, '多图轻编辑', [
    '<p class="ed-site-flash">原始第一段</p>',
    `<figure class="image"><img src="${MMBIZ_A_HTML}" class="mc-img"></figure>`,
    `<figure class="image"><img src="${MMBIZ_A_HTML}" class="mc-img"></figure>`,
    `<figure class="image"><img src="${MMECOA_B_HTML}" class="mc-img"></figure>`,
    `<figure id="fail-fig" class="image"><img src="${MMBIZ_FAIL_HTML}" class="mc-img"></figure>`,
  ]);

  // 原地改字（模拟轻编辑 + 校对闪光类）
  editor.contentArea.querySelector('p').textContent = '原地手改第一段';

  // 1) 转存未完成时拦截
  const whileUploading = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(whileUploading.ok, false);
  assert.equal(whileUploading.blocked, true);
  assert.equal(clipboard.writes.length, 0, '转存中严禁写剪贴板');

  // 2) 首轮转存 3 成功 1 失败
  firstTransfer.resolve();
  await waitFor(() => editor.state().retry.visible, { message: '部分失败后应显示重试上传' });
  const whileFailed = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(whileFailed.ok, false);
  assert.equal(whileFailed.blocked, true);
  assert.equal(clipboard.writes.length, 0, '含未转存失败图严禁写剪贴板');

  // 3) 删掉失败图块后再复制：立即放行并输出全部 3 张 OSS 图（含重复图），0 微信图、0 脏类/注释
  const failFig = editor.contentArea.querySelector('#fail-fig');
  const failFigBackup = failFig.outerHTML;
  failFig.remove();
  const afterDelete = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(afterDelete.ok, true, JSON.stringify(afterDelete));
  assert.equal(clipboard.writes.length, 1);
  const deletedHtml = clipboard.writes[0].html;
  assert.match(deletedHtml, /原地手改第一段/);
  assert.doesNotMatch(deletedHtml, /mmbiz\.qpic\.cn|mmecoa\.qpic\.cn/);
  assert.doesNotMatch(deletedHtml, /fbif-preview-footer|ed-site-flash|contenteditable|ed-inline-editing/);
  assert.equal((deletedHtml.match(/cdn\.fbif\.test\/oss\/a\.jpg/g) || []).length, 2, '重复微信图两处都应替换成 OSS');
  assert.equal((deletedHtml.match(/cdn\.fbif\.test\/oss\/b\.jpg/g) || []).length, 1);

  // 4) 把失败图放回 DOM 并点击重试上传成功后：清除 outline 与 outline-offset: -3px 及失败 title
  editor.contentArea.insertAdjacentHTML('beforeend', failFigBackup);
  assert.equal(await editor.api.retryUpload(), true);
  assert.equal(editor.state().retry.visible, false);
  for (const img of editor.contentArea.querySelectorAll('img')) {
    const st = String(img.getAttribute('style') || '');
    assert.doesNotMatch(st, /outline-offset|ff4d4f|255,\s*77,\s*79/i, '重试成功后实时 DOM 不得残留红框或 outline-offset');
    assert.notEqual(img.getAttribute('title'), '上传失败 — 点击"重试上传"');
  }
  const afterRetry = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(afterRetry.ok, true);
  const retriedHtml = clipboard.writes[1].html;
  assert.match(retriedHtml, /cdn\.fbif\.test\/oss\/recovered\.jpg/);
  assert.doesNotMatch(retriedHtml, /outline-offset|ff4d4f|mmbiz\.qpic\.cn|mmecoa\.qpic\.cn/i);
});

test('连点复制：无权限 1600ms 内连点不永久卡「图片准备中」；有权限连点不误报样式未就绪；拦截 1.6s 后不回弹假成功时间戳', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // Part A：无权限连点两次被拦（场景 10b）
  const transfer = deferred();
  network.route(isTransfer, () => transfer.promise.then(() => jsonResponse({ results: {} })));
  const editorA = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  await showArticle(editorA, '连点无权限', [`<figure><img src="${MMBIZ_A_HTML}"></figure>`]);

  assert.equal(await editorA.api.copyContent(), false);
  assert.equal(editorA.state().copy.tone, 'pending');
  t.mock.timers.tick(200);
  assert.equal(await editorA.api.copyContent(), false);
  assert.equal(editorA.state().copy.tone, 'pending');
  // 1600ms 后必须复位回 idle，严禁永久锁死在 pending「图片准备中」
  t.mock.timers.tick(1650);
  assert.equal(editorA.state().copy.tone, 'idle', '连点拦截后必须恢复 idle，不得永久卡在图片准备中');
  assert.equal(editorA.state().copy.label, '复制全文');
  transfer.resolve();

  // Part B：先成功复制一次（tone=success, at=T1），随后一次被拦闪屏并在 1600ms 后还原时不得改动 at 触发假成功提示
  resetWorld();
  const editorB = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  await showArticle(editorB, '假成功防护', ['<p>正常首段</p>']);
  assert.equal(await editorB.api.copyContent(), true);
  const successAt = editorB.state().copy.at;
  assert.equal(editorB.state().copy.tone, 'success');
  assert.ok(successAt > 0);

  // 注入未转存微信图并调 copyEditedContent 触发拦截闪屏
  assert.equal(typeof editorB.api.copyEditedContent, 'function');
  editorB.contentArea.innerHTML = `<p>改字</p><img src="${MMBIZ_A_HTML}">`;
  const blocked = await editorB.api.copyEditedContent(editorB.contentArea);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blocked, true);
  assert.equal(editorB.state().copy.at, successAt, '拦截闪屏不得改写成功时间戳 at，防止 1.6s 后还原旧 at 误弹假成功');
  t.mock.timers.tick(1700);
  assert.equal(editorB.state().copy.at, successAt, '闪屏还原后 at 保持不变，不触发假「已复制正文」');

  // Part C：并发连点两次 copyEditedContent：前一次静默返回 stale 空消息（不报「排版样式未就绪」），
  // trackCopying 保持 copying=true 直到后一次也完成，且成功后复位残留反馈态
  resetWorld();
  const editorC = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  await showArticle(editorC, '并发连点', ['<p>原文段落</p>']);
  editorC.contentArea.querySelector('p').textContent = '改字后连点';
  const clipGate = deferred();
  clipboard.pending = clipGate.promise;

  const p1 = editorC.api.copyEditedContent(editorC.contentArea);
  const p2 = editorC.api.copyEditedContent(editorC.contentArea);
  await Promise.resolve();
  await Promise.resolve();
  // 此时 p1 已因 stale 提前退出，但 p2 仍在等待剪贴板：copying 必须仍为 true
  const r1 = await p1;
  assert.equal(r1.ok, false);
  assert.equal(r1.blocked, true);
  assert.equal(r1.reason, 'stale');
  assert.equal(r1.message, '', '被后一次点击作废的旧调用必须静默，不得误报样式未就绪');
  assert.equal(editorC.state().copying, true, '后一次复制尚未完成时 copying 不得被前一次提前清为 false');

  clipGate.resolve();
  const r2 = await p2;
  assert.equal(r2.ok, true);
  assert.equal(editorC.state().copying, false);
  assert.equal(editorC.state().copy.tone, 'idle', '编辑复制成功后应清理残留反馈态');
  assert.equal(clipboard.writes.length, 1);
});

test('4MB 草稿与公众号物理隔离：5 张 ~675KB 图片的 Word 草稿在网站与公众号均不超 4MB，且公众号不写 uploaded_image_map', async () => {
  const MAX_BYTES = 4 * 1024 * 1024;
  let seq = 0;
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const results = {};
    for (const k of Object.keys(body.base64_images || {})) {
      results[k] = `https://cdn.fbif.test/oss/docx-${++seq}.png`;
    }
    return jsonResponse({ results });
  });

  // 1) 公众号渠道：物理隔离，不记录、不持久化 uploaded_image_map，草稿远小于 4MB
  const mpDocx = await makeLargeDocx('mp-5imgs.docx', 5, 675 * 1024);
  const mpEditor = openEditor(fakeTemplate({ id: 'fbif' }), {
    url: '/mp/fbif',
    windowProps: {
      _activeRulePack: { id: 'fbif' },
      _activeConfig: { preset: { id: 'fbif', version: 1 }, config: {}, behavior: {} },
    },
  });
  assert.equal(await mpEditor.api.handleFile(mpDocx), true);
  await waitFor(() => mpEditor.api.getConvLog().some(e => e.msg === '全部图片上传成功'), { message: '公众号 5 图未上传完' });
  connectSessionRestore({
    capture: () => mpEditor.api.captureSnapshot(),
    restore: snap => mpEditor.api.restoreSnapshot(snap),
    rerender: () => Promise.resolve({ status: 'committed' }),
  });
  clearChannel('mp');
  assert.equal(captureChannel('mp'), true);
  const mpDraftEntry = [...mpEditor.window.sessionStorage.items.entries()].find(([k]) => k.startsWith('fbif_draft:mp:fbif:'));
  assert.ok(mpDraftEntry, '公众号应存下草稿');
  const mpRawBytes = Buffer.byteLength(mpDraftEntry[1], 'utf8');
  const mpEnvelope = JSON.parse(mpDraftEntry[1]);
  assert.ok(mpRawBytes < MAX_BYTES, `公众号草稿不得超过 4MB，实测 ${mpRawBytes}`);
  assert.equal(mpEnvelope.degraded, undefined, '公众号草稿不得降级');
  assert.equal(mpEnvelope.editor_snapshot.closure_state.uploaded_image_map, undefined, '公众号渠道物理隔离，不得写入 uploaded_image_map');

  // 2) FoodTalks 网站渠道：同样 5 张 ~675KB 图片，草稿不超 4MB、不降级，且刷新恢复后轻编辑复制输出全部 5 张 OSS 图
  resetWorld();
  seq = 0;
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const results = {};
    for (const k of Object.keys(body.base64_images || {})) {
      results[k] = `https://cdn.fbif.test/oss/ft-docx-${++seq}.png`;
    }
    return jsonResponse({ results });
  });
  const ftDocx = await makeLargeDocx('ft-5imgs.docx', 5, 675 * 1024);
  const ftEditor = openEditor(siteTemplate(), {
    url: '/ft/ft-default',
    windowProps: {
      _activeRulePack: { id: 'ft-default' },
      _activeConfig: { preset: { id: 'ft-default', version: 1 }, config: {}, behavior: {} },
    },
  });
  assert.equal(await ftEditor.api.handleFile(ftDocx), true);
  await waitFor(() => ftEditor.api.getConvLog().some(e => e.msg === '全部图片上传成功'), { message: '网站 5 图未上传完' });
  ftEditor.contentArea.querySelector('.wx-p').textContent = '刷新前改好的正文';

  connectSessionRestore({
    capture: () => ftEditor.api.captureSnapshot(),
    restore: snap => ftEditor.api.restoreSnapshot(snap),
    rerender: () => Promise.resolve({ status: 'committed' }),
  });
  clearChannel('ft');
  assert.equal(captureChannel('ft'), true);
  const ftDraftEntry = [...ftEditor.window.sessionStorage.items.entries()].find(([k]) => k.startsWith('fbif_draft:ft:ft-default:'));
  assert.ok(ftDraftEntry, '网站应存下草稿');
  const ftRawBytes = Buffer.byteLength(ftDraftEntry[1], 'utf8');
  const ftEnvelope = JSON.parse(ftDraftEntry[1]);
  assert.ok(ftRawBytes < MAX_BYTES, `网站 5 图 Word 草稿不得顶爆 4MB，实测 ${ftRawBytes}`);
  assert.equal(ftEnvelope.degraded, undefined, '网站草稿不得降级');
  const mapKeys = Object.keys(ftEnvelope.editor_snapshot.closure_state.uploaded_image_map || {});
  assert.ok(mapKeys.length >= 5, '应记录 5 张图片的映射');
  assert.ok(mapKeys.every(k => !k.startsWith('data:')), '映射键严禁存放原始 base64 data: URL');

  // 刷新后恢复草稿并直接复制编辑后的正文
  const savedStorageEntries = [...ftEditor.window.sessionStorage.items.entries()];
  const restoredEditor = openEditor(siteTemplate(), {
    url: '/ft/ft-default',
    windowProps: {
      _activeRulePack: { id: 'ft-default' },
      _activeConfig: { preset: { id: 'ft-default', version: 1 }, config: {}, behavior: {} },
    },
  });
  for (const [k, v] of savedStorageEntries) restoredEditor.window.sessionStorage.setItem(k, v);
  connectSessionRestore({
    capture: () => restoredEditor.api.captureSnapshot(),
    restore: snap => restoredEditor.api.restoreSnapshot(snap),
    rerender: () => Promise.resolve({ status: 'committed' }),
  });
  assert.equal(await restoreChannel('ft'), true);
  assert.equal(typeof restoredEditor.api.copyEditedContent, 'function');
  const copied = await restoredEditor.api.copyEditedContent(restoredEditor.contentArea);
  assert.equal(copied.ok, true, JSON.stringify(copied));
  const copiedHtml = clipboard.writes.at(-1).html;
  assert.match(copiedHtml, /刷新前改好的正文/);
  assert.doesNotMatch(copiedHtml, /blob:|data:image/);
  assert.equal((copiedHtml.match(/cdn\.fbif\.test\/oss\/ft-docx-/g) || []).length, 5);
});

test('草稿恢复不死锁：转存中刷新自动续传（成则放行、败则亮重试），失败后刷新保留重试入口且可救回', async () => {
  // Case A：转存中改字后刷新（场景 07）
  const firstPending = deferred();
  let callIndex = 0;
  network.route(isTransfer, (url, init) => {
    callIndex += 1;
    const body = JSON.parse(String(init.body));
    if (callIndex === 1) return firstPending.promise.then(() => jsonResponse({ results: {} }));
    if (callIndex === 2) return jsonResponse({ results: {} }); // 恢复后首次续传故意失败 -> 必须亮重试
    const results = Object.fromEntries((body.urls || []).map(u => [u, 'https://cdn.fbif.test/oss/resumed-ok.jpg']));
    return jsonResponse({ results });
  });

  const editor1 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  await showArticle(editor1, '转存中刷新', ['<p>旧字</p>', `<figure><img src="${MMBIZ_A_HTML}"></figure>`]);
  editor1.contentArea.querySelector('p').textContent = '刷新前已改字';
  const snapPending = JSON.parse(JSON.stringify(editor1.api.captureSnapshot()));
  assert.equal(snapPending.closure_state.upload_done, false);

  // 在新编辑器恢复该未完成转存的草稿：续传失败后必须显示重试按钮且可一键救回（不死锁）
  const editor2 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  assert.equal(editor2.api.restoreSnapshot(snapPending), true);
  await waitFor(() => editor2.state().retry.visible, { message: '转存中草稿恢复后若续传失败必须显示重试按钮，不得死锁' });
  assert.equal(typeof editor2.api.copyEditedContent, 'function');
  const blockedBeforeRetry = await editor2.api.copyEditedContent(editor2.contentArea);
  assert.equal(blockedBeforeRetry.ok, false);
  assert.equal(blockedBeforeRetry.blocked, true);

  assert.equal(await editor2.api.retryUpload(), true);
  assert.equal(editor2.state().retry.visible, false);
  const okAfterRetry = await editor2.api.copyEditedContent(editor2.contentArea);
  assert.equal(okAfterRetry.ok, true, JSON.stringify(okAfterRetry));
  assert.match(clipboard.writes.at(-1).html, /刷新前已改字/);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/resumed-ok\.jpg/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /mmbiz\.qpic\.cn/);
  firstPending.resolve();

  // Case B：上传失败后改字再刷新，恢复后重试按钮立刻可见，重试后可复制
  resetWorld();
  let failPhase = true;
  network.route(isTransfer, (url, init) => {
    const body = JSON.parse(String(init.body));
    if (failPhase) return jsonResponse({ results: {} });
    const results = Object.fromEntries((body.urls || []).map(u => [u, 'https://cdn.fbif.test/oss/after-fail-restore.jpg']));
    return jsonResponse({ results });
  });
  const editor3 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  await showArticle(editor3, '失败后刷新', ['<p>原文</p>', `<figure><img src="${MMBIZ_A_HTML}"></figure>`]);
  await waitFor(() => editor3.state().retry.visible);
  editor3.contentArea.querySelector('p').textContent = '失败后改过的字';
  const snapFailed = JSON.parse(JSON.stringify(editor3.api.captureSnapshot()));

  failPhase = false;
  const editor4 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  assert.equal(editor4.api.restoreSnapshot(snapFailed), true);
  assert.equal(editor4.state().retry.visible, true, '失败后恢复的草稿必须保留重试上传按钮');
  assert.equal((await editor4.api.copyEditedContent(editor4.contentArea)).blocked, true);
  assert.equal(await editor4.api.retryUpload(), true);
  const recovered = await editor4.api.copyEditedContent(editor4.contentArea);
  assert.equal(recovered.ok, true);
  assert.match(clipboard.writes.at(-1).html, /失败后改过的字/);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/after-fail-restore\.jpg/);
});

test('旧稿 A 慢回调竞态（A、B 共用同一微信图）：A 晚到不污染 B，B 完成后只输出 B 的 OSS 地址', async () => {
  const gateA = deferred();
  const gateB = deferred();
  let reqCount = 0;
  network.route(isTransfer, (url, init) => {
    reqCount += 1;
    const body = JSON.parse(String(init.body));
    const n = reqCount;
    if (n === 1) {
      return gateA.promise.then(() => jsonResponse({
        results: Object.fromEntries((body.urls || []).map(u => [u, 'https://cdn.fbif.test/oss/from-A.jpg'])),
      }));
    }
    return gateB.promise.then(() => jsonResponse({
      results: Object.fromEntries((body.urls || []).map(u => [u, 'https://cdn.fbif.test/oss/from-B.jpg'])),
    }));
  });

  const editor = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  assert.equal(typeof editor.api.copyEditedContent, 'function');
  await showArticle(editor, '稿件A', ['<p>A 正文</p>', `<figure><img src="${MMBIZ_A_HTML}"></figure>`]);
  await showArticle(editor, '稿件B', ['<p>B 正文</p>', `<figure><img src="${MMBIZ_A_HTML}"></figure>`]);

  editor.contentArea.querySelector('p').textContent = 'B 轻编辑正文';
  // A 晚到
  gateA.resolve();
  await tick(20);
  // B 仍在转存中：不得被 A 的结果放行或污染
  const duringB = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(duringB.ok, false);
  assert.equal(duringB.blocked, true);
  assert.equal(clipboard.writes.length, 0);

  gateB.resolve();
  await waitFor(() => editor.state().status === '');
  const afterB = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(afterB.ok, true);
  const html = clipboard.writes[0].html;
  assert.match(html, /B 轻编辑正文/);
  assert.match(html, /cdn\.fbif\.test\/oss\/from-B\.jpg/);
  assert.doesNotMatch(html, /from-A\.jpg|mmbiz\.qpic\.cn/);
});

test('自动转载切版式后复制应应用已上传图片映射，且纯自动转载残留微信图仍兜底拦截', async () => {
  network.route(url => url.endsWith('/assets/fbif/bobo-card.webp'), () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/webp' } }));
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const results = Object.fromEntries(Object.keys(body.base64_images || {}).map(k => [k, 'https://cdn.fbif.test/oss/bobo.webp']));
    return jsonResponse({ results });
  });

  const editor = openEditor(siteTemplate(), { url: '/ft/ft-series?publish_job=42' });
  assert.equal(typeof editor.api.copyEditedContent, 'function');

  // 1) 自动转载切版式走 importArticleInput 渲染出站内素材图，上传后复制必须替换成 OSS 放行
  assert.equal(await editor.api.importArticleInput({
    kind: 'blocks',
    payload: { title: '切版式转载', lines: ['<p>自动转载切版式正文</p>', '<p><img src="/assets/fbif/bobo-card.webp"></p>'] },
    isRepost: true,
    title: '切版式转载',
  }, { origin: 'reprint-variant-switch', rulesAlreadyReady: true }), true);
  await waitFor(() => editor.api.getConvLog().some(e => e.msg === '全部图片上传成功'), { message: '切版式站内素材应上传到 OSS' });

  const afterSwitch = await editor.api.copyEditedContent(editor.contentArea, { reprint: true });
  assert.equal(afterSwitch.ok, true, JSON.stringify(afterSwitch));
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/bobo\.webp/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /\/assets\/fbif\/bobo-card\.webp/);

  // 2) 自动转载单若残留微信图，兜底拦截
  const leakyReprint = await editor.api.copyEditedContent(`<p>异常转载</p><img src="${MMBIZ_A_HTML}">`, { reprint: true });
  assert.equal(leakyReprint.ok, false);
  assert.equal(leakyReprint.blocked, true);

  // 3) 自动转载正常单（服务端已转 OSS）改字后正常复制
  const cleanReprint = await editor.api.copyEditedContent('<p>改字后的正常转载</p><img src="https://cdn.fbif.test/oss/server-ok.jpg">', { reprint: true });
  assert.equal(cleanReprint.ok, true);
  assert.match(clipboard.writes.at(-1).html, /改字后的正常转载/);
});

test('旧 .doc 转换文件与上传失败图在网站渠道：不漏 data:，未改字与改字门禁口径一致，飞书导入 data: 预览图轻编辑后也替换成 OSS', async () => {
  const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  network.route(url => url.includes('/api/doc-cache/'), () => new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } }));
  let uploadAllowed = false;
  const uploadGate = deferred();
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const reply = () => {
      if (!uploadAllowed) return new Response('', { status: 500 });
      const results = Object.fromEntries(Object.keys(body.base64_images || {}).map(k => [k, 'https://cdn.fbif.test/oss/doc-img.png']));
      return jsonResponse({ results });
    };
    return uploadAllowed ? reply() : uploadGate.promise.then(reply);
  });

  // 模拟 .doc 转完的模板输出（含 /api/doc-cache/）
  const docTemplate = siteTemplate({
    render: () => ({
      lines: ['<p>DOC 转换正文</p>', '<figure><img src="/api/doc-cache/legacy/img1.png"></figure>'],
      imgN: 1,
      headingN: 0,
      title: '旧DOC稿',
    }),
  });
  const editor = openEditor(docTemplate, { url: '/ft/ft-default' });
  assert.equal(typeof editor.api.copyEditedContent, 'function');
  assert.equal(await editor.api.handleFile(new File(['# doc'], 'legacy.md', { type: 'text/markdown' })), true);

  // .doc 在网站渠道必须触发后台 OSS 上传，上传中未改字与改字均被拦截（绝不漏 data:image/png）
  assert.equal(await editor.api.copyContent(), false, '上传中未改字不得漏出 data:image/png');
  assert.equal(clipboard.writes.length, 0);

  // 让首轮上传失败：未改字与改字口径一致（均拦截且亮重试上传，不会撤销就放行破图）
  uploadGate.resolve();
  await waitFor(() => editor.state().retry.visible, { message: '网站 .doc 上传失败应亮重试按钮' });
  assert.equal(await editor.api.copyContent(), false, '上传失败后未改字复制也必须拦截，不得漏出 data:');
  assert.equal((await editor.api.copyEditedContent(editor.contentArea)).blocked, true);
  assert.equal(clipboard.writes.length, 0);

  // 重试上传成功后：未改字与轻编辑复制均放行且输出 OSS URL（0 data:）
  uploadAllowed = true;
  assert.equal(await editor.api.retryUpload(), true);
  assert.equal(await editor.api.copyContent(), true);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/doc-img\.png/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /data:image|doc-cache/);

  editor.contentArea.querySelector('p').textContent = 'DOC 轻编辑后正文';
  const editedDoc = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(editedDoc.ok, true, JSON.stringify(editedDoc));
  assert.match(clipboard.writes.at(-1).html, /DOC 轻编辑后正文/);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/doc-img\.png/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /data:image|doc-cache/);

  // 飞书同步导入：预览 DOM 是 data:image/png，但复制层已上传 OSS，轻编辑复制通过指纹键替换成 OSS
  resetWorld();
  network.route(url => url.includes('/api/doc-cache/'), () => new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } }));
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const results = Object.fromEntries(Object.keys(body.base64_images || {}).map(k => [k, 'https://cdn.fbif.test/oss/feishu-img.png']));
    return jsonResponse({ results });
  });
  const feishuEditor = openEditor(docTemplate, { url: '/ft/ft-default' });
  assert.equal(await feishuEditor.api.handleFile(new File(['# fs'], 'feishu.md', { type: 'text/markdown' }), { source: 'feishu-doc-import' }), true);
  assert.match(feishuEditor.contentArea.innerHTML, /data:image\/png/);
  feishuEditor.contentArea.querySelector('p').textContent = '飞书轻编辑后正文';
  const feishuEdited = await feishuEditor.api.copyEditedContent(feishuEditor.contentArea);
  assert.equal(feishuEdited.ok, true, JSON.stringify(feishuEdited));
  assert.match(clipboard.writes.at(-1).html, /飞书轻编辑后正文/);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/feishu-img\.png/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /data:image/);
});

test('同篇重排：保留已验证的上传图片映射不重传，且拖尾重排模式保留轻编辑正文并同步新拖尾', async () => {
  let transferCalls = 0;
  network.route(isTransfer, (url, init) => {
    transferCalls += 1;
    const body = JSON.parse(String(init.body));
    const results = Object.fromEntries((body.urls || []).map(u => [u, 'https://cdn.fbif.test/oss/reused.jpg']));
    return jsonResponse({ results });
  });

  let footerLabel = '拖尾版本一';
  const tpl = siteTemplate({
    render: () => ({
      lines: [
        '<p>正文原稿</p>',
        `<figure><img src="${MMBIZ_A_HTML}"></figure>`,
        '<p>提示：</p>',
        `<div data-block-id="join_group"><p>${footerLabel}</p></div>`,
      ],
      imgN: 1,
      headingN: 0,
      title: '重排保留测试',
    }),
  });
  const editor = openEditor(tpl, { url: '/ft/ft-default' });
  assert.equal(typeof editor.api.copyEditedContent, 'function');
  await showArticle(editor, '重排保留测试', []);
  await waitFor(() => transferCalls === 1 && editor.state().status === '');

  // 用户原地改字
  editor.contentArea.querySelector('p').textContent = '用户手改的正文';
  // 切换拖尾（preserveEditedBody: true）
  footerLabel = '拖尾版本二';
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  assert.match(editor.contentArea.innerHTML, /用户手改的正文/, '拖尾重排不得冲掉用户原地改字');
  assert.match(editor.contentArea.innerHTML, /拖尾版本二/, '新拖尾应同步生效');
  assert.equal(transferCalls, 1, '同篇已转存的微信图不应因重排而重新发起转存');

  const copied = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(copied.ok, true, JSON.stringify(copied));
  assert.match(clipboard.writes.at(-1).html, /用户手改的正文/);
  assert.match(clipboard.writes.at(-1).html, /拖尾版本二/);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/reused\.jpg/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /mmbiz\.qpic\.cn/);
});

test('真实 foodtalks-site.js 模板：无提示段时轻编辑切换/关/开拖尾生效，且正文含「提示：」不截断后续改字、复制不漏边界注释', async () => {
  const bottomBlocks = structuredClone(SITE_BOTTOM_BLOCKS_DEFAULT);
  const preset1 = bottomBlocks.presets[0];
  preset1.tip_mode = 'never';
  preset1.order = ['note1'];
  preset1.blocks = {
    note1: { type: 'text', enabled: true, fields: { content: '旧拖尾方案Alpha' } },
  };
  const preset2 = {
    id: 'alt_preset',
    name: '备选方案',
    tip_mode: 'never',
    order: ['note2'],
    blocks: {
      note2: { type: 'text', enabled: true, fields: { content: '新拖尾方案Beta' } },
    },
  };
  const preset3 = {
    id: 'tip_preset',
    name: '带提示方案',
    tip_mode: 'always',
    order: ['note3'],
    blocks: {
      note3: { type: 'text', enabled: true, fields: { content: '带提示拖尾Gamma' } },
    },
  };
  bottomBlocks.presets = [preset1, preset2, preset3];
  bottomBlocks.active_preset_id = preset1.id;

  const activeConfig = {
    preset: { id: 'ft-default', version: 1 },
    config: { modules: { bottom_blocks: bottomBlocks, asset_library: {} } },
    behavior: {},
  };
  const editor = openEditor(foodtalksSite, {
    url: '/ft/ft-default',
    engineConfig: activeConfig.config,
    windowProps: {
      _activeRulePack: { id: 'ft-default', channel: 'ft', footerUrl: '' },
      _activeConfig: activeConfig,
    },
  });

  // 先测不含「提示：」的纯原创稿（对应复核反例 L1）
  assert.equal(await editor.api.handleFile(new File(['# 纯原创\n\n纯原创正文首段'], 'orig-no-tip.md', { type: 'text/markdown' })), true);
  await waitFor(() => editor.contentArea.innerHTML.includes('旧拖尾方案Alpha'), { message: '未渲染真实模板旧拖尾 Alpha' });
  const origP = Array.from(editor.contentArea.querySelectorAll('p')).find(p => p.textContent.includes('纯原创正文首段'));
  assert.ok(origP);
  origP.textContent = '纯原创轻编辑首段';
  bottomBlocks.active_preset_id = 'alt_preset';
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  assert.match(editor.contentArea.innerHTML, /纯原创轻编辑首段/);
  assert.match(editor.contentArea.innerHTML, /新拖尾方案Beta/, '真实模板无提示段时新拖尾必须生效');
  assert.doesNotMatch(editor.contentArea.innerHTML, /旧拖尾方案Alpha/, '真实模板无提示段时旧拖尾必须替换');

  // 再测正文含「提示：」的稿件（对应复核反例 L2）
  bottomBlocks.active_preset_id = preset1.id;
  const md = [
    '# 真实模板边界回归',
    '',
    '第一段正文原文',
    '',
    '提示：',
    '',
    '正文核心数据：销售额增长 300%',
    '',
    '正文结论段落',
  ].join('\n');
  assert.equal(await editor.api.handleFile(new File([md], 'real-site.md', { type: 'text/markdown' })), true);
  await waitFor(() => editor.contentArea.innerHTML.includes('旧拖尾方案Alpha'), { message: '未渲染真实模板旧拖尾 Alpha' });

  // 在正文「提示：」前后都做原地轻编辑
  const paras = Array.from(editor.contentArea.querySelectorAll('p'));
  const firstP = paras.find(p => p.textContent.includes('第一段正文原文'));
  const coreP = paras.find(p => p.textContent.includes('销售额增长 300%'));
  assert.ok(firstP && coreP, '应找到提示前后的正文段落');
  firstP.textContent = '用户轻编辑后的第一段';
  coreP.textContent = '用户修正后的核心数据：销售额增长 500%';

  // 1) 切到同样无提示段的备选方案 Beta
  bottomBlocks.active_preset_id = 'alt_preset';
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  let html = editor.contentArea.innerHTML;
  assert.match(html, /用户轻编辑后的第一段/);
  assert.match(html, /销售额增长 500%/, '正文含「提示：」时不得截断后续改字');
  assert.doesNotMatch(html, /销售额增长 300%/);
  assert.match(html, /新拖尾方案Beta/, '真实模板新拖尾必须生效');
  assert.doesNotMatch(html, /旧拖尾方案Alpha/, '真实模板旧拖尾必须被替换掉');

  // 2) 全关拖尾（enabled=false）
  bottomBlocks.enabled = false;
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  html = editor.contentArea.innerHTML;
  assert.match(html, /用户轻编辑后的第一段/);
  assert.match(html, /销售额增长 500%/);
  assert.doesNotMatch(html, /新拖尾方案Beta|旧拖尾方案Alpha/);

  // 3) 重开拖尾并切到带版权提示的方案 Gamma
  bottomBlocks.enabled = true;
  bottomBlocks.active_preset_id = 'tip_preset';
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  html = editor.contentArea.innerHTML;
  assert.match(html, /用户轻编辑后的第一段/);
  assert.match(html, /销售额增长 500%/);
  assert.match(html, /带提示拖尾Gamma/);
  assert.match(html, /不代表FoodTalks立场/);

  // 4) 原生复制与轻编辑复制均不得泄漏内部边界注释
  assert.equal(await editor.api.copyContent(), true);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /fbif-site-footer-start|fbif-preview-footer/);
  assert.match(clipboard.writes.at(-1).html, /销售额增长 500%/);
  assert.match(clipboard.writes.at(-1).html, /带提示拖尾Gamma/);

  const editedCopy = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(editedCopy.ok, true, JSON.stringify(editedCopy));
  assert.doesNotMatch(clipboard.writes.at(-1).html, /fbif-site-footer-start|fbif-preview-footer/);
  assert.match(clipboard.writes.at(-1).html, /销售额增长 500%/);
  assert.match(clipboard.writes.at(-1).html, /带提示拖尾Gamma/);
});

test('正文删空后再动拖尾：删掉的不冒出来，拖尾照样更新；撤销只换回正文，刷新放回也不报内容过大', async () => {
  const bottomBlocks = structuredClone(SITE_BOTTOM_BLOCKS_DEFAULT);
  const note = (id, content) => ({ id, name: id, tip_mode: 'never', order: ['n'], blocks: { n: { type: 'text', enabled: true, fields: { content } } } });
  bottomBlocks.presets = [note('a', '拖尾甲'), note('b', '拖尾乙')];
  bottomBlocks.active_preset_id = 'a';
  const activeConfig = {
    preset: { id: 'ft-default', version: 1 },
    config: { modules: { bottom_blocks: bottomBlocks, asset_library: {} } },
    behavior: {},
  };
  const open = () => openEditor(foodtalksSite, {
    url: '/ft/ft-default',
    engineConfig: activeConfig.config,
    windowProps: { _activeRulePack: { id: 'ft-default', channel: 'ft', footerUrl: '' }, _activeConfig: activeConfig },
  });
  const editor = open();
  assert.equal(await editor.api.handleFile(new File(['# 单段稿\n\n唯一一段'], 'one.md', { type: 'text/markdown' })), true);
  await waitFor(() => /唯一一段[\s\S]*拖尾甲/.test(editor.contentArea.innerHTML));

  const before = editor.contentArea.innerHTML;
  Array.from(editor.contentArea.querySelectorAll('p')).find(p => p.textContent.includes('唯一一段')).remove();
  bottomBlocks.active_preset_id = 'b';
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  assert.doesNotMatch(editor.contentArea.innerHTML, /唯一一段|拖尾甲/);
  assert.match(editor.contentArea.innerHTML, /拖尾乙/);
  assert.equal(editor.api.undonePage(before), before.replace('拖尾甲', '拖尾乙'));

  bottomBlocks.enabled = false;
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  assert.equal(editor.previewText().trim(), '');
  assert.match(editor.api.undonePage(before), /唯一一段(?!.*拖尾)/s);

  const restored = open();
  assert.equal(restored.api.restoreSnapshot(editor.api.captureSnapshot()), true);
  assert.equal(restored.state().error, '');
  bottomBlocks.enabled = true;
  assert.equal(await restored.api.rerender({ preserveEditedBody: true }), true);
  assert.doesNotMatch(restored.contentArea.innerHTML, /唯一一段/);
  assert.match(restored.contentArea.innerHTML, /拖尾乙/);
});

test('图还没存好就删掉，动了拖尾再撤销：图接着存，存好照样能复制', async () => {
  const stored = deferred();
  network.route(isTransfer, () => stored.promise.then(() => jsonResponse({ results: { [MMBIZ_A]: 'https://cdn.fbif.test/oss/back.jpg' } })));
  const bottomBlocks = structuredClone(SITE_BOTTOM_BLOCKS_DEFAULT);
  bottomBlocks.presets = [{ id: 'a', name: 'a', tip_mode: 'never', order: ['n'], blocks: { n: { type: 'text', enabled: true, fields: { content: '拖尾' } } } }];
  bottomBlocks.active_preset_id = 'a';
  const activeConfig = { preset: { id: 'ft-default', version: 1 }, config: { modules: { bottom_blocks: bottomBlocks, asset_library: {} } }, behavior: {} };
  const editor = openEditor(foodtalksSite, {
    url: '/ft/ft-default',
    engineConfig: activeConfig.config,
    windowProps: { _activeRulePack: { id: 'ft-default', channel: 'ft', footerUrl: '' }, _activeConfig: activeConfig },
  });
  assert.equal(await editor.api.handleBlocks({ title: '', blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '正文' }] }, { k: 'img', src: MMBIZ_A }] }), true);
  const picture = () => Array.from(editor.contentArea.querySelectorAll('img')).find(img => img.getAttribute('src') === MMBIZ_A);
  await waitFor(picture);

  const before = editor.contentArea.innerHTML;
  picture().remove();
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  editor.contentArea.innerHTML = editor.api.undonePage(before);
  assert.ok(picture());
  assert.equal((await editor.api.copyEditedContent(editor.contentArea)).reason, 'uploading');
  stored.resolve();
  await waitFor(() => editor.state().status === '');
  assert.equal((await editor.api.copyEditedContent(editor.contentArea)).ok, true);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/back\.jpg/);
});

test('失败图片红框在保留改字重排时彻底清洗：不烧进 _articleCopy 与草稿，重试成功后剪贴板 0 残留', async () => {
  let allowSuccess = false;
  network.route(isTransfer, (url, init) => {
    const body = JSON.parse(String(init.body));
    if (!allowSuccess) return jsonResponse({ results: {} });
    return jsonResponse({
      results: Object.fromEntries((body.urls || []).map(u => [u, 'https://cdn.fbif.test/oss/clean-ok.jpg'])),
    });
  });

  const bottomBlocks = structuredClone(SITE_BOTTOM_BLOCKS_DEFAULT);
  bottomBlocks.presets = [
    { id: 'f1', name: '方案1', tip_mode: 'never', order: ['n1'], blocks: { n1: { type: 'text', enabled: true, fields: { content: '红框测试拖尾F1' } } } },
    { id: 'f2', name: '方案2', tip_mode: 'never', order: ['n2'], blocks: { n2: { type: 'text', enabled: true, fields: { content: '红框测试拖尾F2' } } } },
  ];
  bottomBlocks.active_preset_id = 'f1';
  const activeConfig = {
    preset: { id: 'ft-default', version: 1 },
    config: { modules: { bottom_blocks: bottomBlocks, asset_library: {} } },
    behavior: {},
  };
  const editor = openEditor(foodtalksSite, {
    url: '/ft/ft-default',
    engineConfig: activeConfig.config,
    windowProps: {
      _activeRulePack: { id: 'ft-default', channel: 'ft', footerUrl: '' },
      _activeConfig: activeConfig,
    },
  });

  const beforeAct = editor.events.filter(event => event.name === 'fbif:article-session-activated').length;
  assert.equal(await editor.api.handleBlocks({
    title: '红框烧录防护',
    blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '正文原稿' }] },
      { k: 'img', src: MMBIZ_A },
    ],
  }), true);
  await waitFor(() => editor.events.filter(event => event.name === 'fbif:article-session-activated').length > beforeAct);
  await waitFor(() => editor.state().retry.visible);
  assert.match(editor.contentArea.innerHTML, /#ff4d4f|255,\s*77,\s*79/i);

  const p = Array.from(editor.contentArea.querySelectorAll('p')).find(el => el.textContent.includes('正文原稿'));
  assert.ok(p, '应找到正文原稿段落');
  p.textContent = '失败态轻编辑';

  // 失败态下切换拖尾
  bottomBlocks.active_preset_id = 'f2';
  assert.equal(await editor.api.rerender({ preserveEditedBody: true }), true);
  await waitFor(() => editor.state().retry.visible);

  // 重试上传成功
  allowSuccess = true;
  assert.equal(await editor.api.retryUpload(), true);
  assert.equal(editor.state().retry.visible, false);

  const snap = editor.api.captureSnapshot();
  assert.doesNotMatch(snap.closure_state.article_copy, /outline-offset:\s*-3px|ff4d4f|上传失败/i, '_articleCopy 不得残留失败红框或失败 title');
  assert.doesNotMatch(snap.dom.content_area_html, /outline-offset:\s*-3px|ff4d4f|上传失败/i, '实时预览 DOM 重试后不得残留红框');

  assert.equal(await editor.api.copyContent(), true);
  const nativeHtml = clipboard.writes.at(-1).html;
  assert.match(nativeHtml, /失败态轻编辑/);
  assert.match(nativeHtml, /红框测试拖尾F2/);
  assert.match(nativeHtml, /cdn\.fbif\.test\/oss\/clean-ok\.jpg/);
  assert.doesNotMatch(nativeHtml, /outline-offset:\s*-3px|ff4d4f|上传失败/i);
});

test('轻编辑复制拦截闪屏后 1600ms 内再次点击遇剪贴板失败或空正文，按钮立刻恢复不卡在图片准备中且不误弹假成功', async () => {
  const gate = deferred();
  network.route(isTransfer, () => gate.promise.then(() => jsonResponse({ results: {} })));
  try {
    const editor = openEditor(siteTemplate(), { url: '/ft/ft-default' });
    await showArticle(editor, '闪屏恢复', ['<p>正文段落</p>', `<figure><img src="${MMBIZ_A_HTML}"></figure>`]);

    // 1) 转存中拦截触发 pending 闪屏
    const r1 = await editor.api.copyEditedContent(editor.contentArea);
    assert.equal(r1.blocked, true);
    assert.equal(editor.state().copy.tone, 'pending');
    assert.equal(editor.state().copy.label, '图片准备中');

    // 2) 1600ms 内删图并模拟剪贴板失败
    editor.contentArea.querySelector('figure').remove();
    clipboard.fail = true;
    const r2 = await editor.api.copyEditedContent(editor.contentArea);
    assert.equal(r2.ok, false);
    assert.equal(r2.reason, 'clipboard_failed');
    assert.equal(editor.state().copy.tone, 'idle', '剪贴板失败退出必须恢复按钮，不得永久卡在 pending');
    assert.equal(editor.state().copy.label, '复制全文');
    assert.equal(editor.state().copy.at, 0);

    // 3) 再次触发 pending 闪屏后遇空正文，同样立刻恢复
    clipboard.fail = false;
    editor.contentArea.innerHTML = `<p>正文</p><figure><img src="${MMBIZ_A_HTML}"></figure>`;
    const r3 = await editor.api.copyEditedContent(editor.contentArea);
    assert.equal(r3.blocked, true);
    assert.equal(editor.state().copy.tone, 'pending');

    editor.contentArea.innerHTML = '<p><br></p>';
    const r4 = await editor.api.copyEditedContent(editor.contentArea);
    assert.equal(r4.blocked, true);
    assert.equal(r4.reason, 'empty_body');
    assert.equal(editor.state().copy.tone, 'idle', '空正文退出必须恢复按钮，不得永久卡在 pending');
    assert.equal(editor.state().copy.at, 0);

    gate.resolve();
    await tick(20);
    assert.equal(editor.state().copy.tone, 'idle');
  } finally {
    gate.resolve();
  }
});

test('并发连点复制：剪贴板写入严格串行且合并中间过时请求，慢写绝不覆盖新内容', async () => {
  const editor = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  await showArticle(editor, '并发串行合并', ['<p>预热</p>']);
  // 预热 themeCSS 缓存
  assert.equal((await editor.api.copyEditedContent(editor.contentArea)).ok, true);

  let osClipboard = '';
  let callNo = 0;
  let inFlight = 0;
  let maxConcurrent = 0;
  const write1Started = deferred();
  const write1Gate = deferred();
  const write2Gate = deferred();
  const writtenVersions = [];
  const origWrite = globalThis.navigator.clipboard.write;
  globalThis.navigator.clipboard.write = async items => {
    const n = ++callNo;
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    const html = await items[0].items['text/html'].text();
    writtenVersions.push(html);
    try {
      if (n === 1) {
        write1Started.resolve();
        await write1Gate.promise;
        osClipboard = html;
        return;
      }
      await write2Gate.promise;
      osClipboard = html;
    } finally {
      inFlight -= 1;
    }
  };
  try {
    editor.contentArea.querySelector('p').textContent = '旧版正文V1';
    const p1 = editor.api.copyEditedContent(editor.contentArea);
    await write1Started.promise;

    // p1 正在写入剪贴板期间，连续触发 V2、V3
    editor.contentArea.querySelector('p').textContent = '中间过时正文V2';
    const p2 = editor.api.copyEditedContent(editor.contentArea);
    editor.contentArea.querySelector('p').textContent = '最新版正文V3';
    const p3 = editor.api.copyEditedContent(editor.contentArea);

    await tick(10);
    assert.equal(callNo, 1, '前一次写入未结束前不得并发发起新的 navigator.clipboard.write');
    assert.equal(maxConcurrent, 1, '剪贴板写入并发度必须严格为 1');

    // 放行第一次与后续写入
    write1Gate.resolve();
    write2Gate.resolve();
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

    assert.equal(maxConcurrent, 1);
    assert.equal(callNo, 2, '中间过时的 V2 应被合并跳过，仅写出在途的 V1 与最终的 V3');
    assert.equal(r1.reason, 'stale');
    assert.equal(r2.reason, 'stale');
    assert.equal(r3.ok, true);
    assert.match(osClipboard, /最新版正文V3/, '系统剪贴板最终必须保留最新版 V3，绝不被旧请求覆盖');
    assert.doesNotMatch(osClipboard, /旧版正文V1|中间过时正文V2/);
    assert.equal(writtenVersions.some(v => v.includes('中间过时正文V2')), false, '过时的 V2 绝不应进入剪贴板写入');
  } finally {
    write1Gate.resolve();
    write2Gate.resolve();
    globalThis.navigator.clipboard.write = origWrite;
  }
});

test('混合失败与在途图片刷新恢复：恢复后自动续传两类图并清红框，续传再败也能一次重试全部救回不死锁', async () => {
  // Case 1：微信图已失败 + base64 图在途时刷新，恢复后网络正常 -> 自动续传全部成功且清掉旧红框
  const b64Gate = deferred();
  let allowMmbiz = false;
  let allowB64 = true;
  network.route(isTransfer, (url, init) => {
    const body = JSON.parse(String(init.body));
    if (!allowMmbiz) return jsonResponse({ results: {} });
    return jsonResponse({
      results: Object.fromEntries((body.urls || []).map(u => [u, 'https://cdn.fbif.test/oss/mmbiz-ok.jpg'])),
    });
  });
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const reply = () => (allowB64
      ? jsonResponse({ results: Object.fromEntries(Object.keys(body.base64_images || {}).map(k => [k, 'https://cdn.fbif.test/oss/b64-ok.png'])) })
      : new Response('', { status: 500 }));
    return allowB64 ? b64Gate.promise.then(reply) : reply();
  });

  const editor1 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  let snapMixed;
  try {
    await showArticle(editor1, '混合图刷新', [
      '<p>混合图正文</p>',
      `<figure><img src="${MMBIZ_A_HTML}"></figure>`,
      '<figure><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="></figure>',
    ]);
    await waitFor(() => {
      const s = editor1.api.captureSnapshot();
      return s.closure_state.failed_srcs.length === 1 && s.closure_state.upload_done === false;
    });
    snapMixed = JSON.parse(JSON.stringify(editor1.api.captureSnapshot()));
  } finally {
    b64Gate.resolve();
  }

  // 子场景 A：恢复时网络已好 -> 自动续传两张图并直接放行复制
  allowMmbiz = true;
  allowB64 = true;
  const editor2 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  assert.equal(editor2.api.restoreSnapshot(snapMixed), true);
  await waitFor(() => editor2.api.captureSnapshot().closure_state.upload_done === true, { message: '混合草稿恢复后应自动完成续传' });
  assert.equal(editor2.state().retry.visible, false);
  assert.equal(await editor2.api.copyContent(), true);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/mmbiz-ok\.jpg/);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/b64-ok\.png/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /mmbiz\.qpic\.cn|data:image/);
  const edited2 = await editor2.api.copyEditedContent(editor2.contentArea);
  assert.equal(edited2.ok, true, JSON.stringify(edited2));

  // 子场景 B：恢复后续传期间两张图仍失败 -> 亮重试按钮 -> 网络恢复后点重试全部救回
  allowMmbiz = false;
  allowB64 = false;
  const editor3 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  assert.equal(editor3.api.restoreSnapshot(snapMixed), true);
  await waitFor(() => editor3.state().retry.visible === true && editor3.api.captureSnapshot().closure_state.upload_done === true, {
    message: '续传仍失败时必须完成并显示重试按钮',
  });
  assert.equal(editor3.api.captureSnapshot().closure_state.failed_srcs.length, 2, '两类失败图都应纳入重试列表');

  allowMmbiz = true;
  allowB64 = true;
  assert.equal(await editor3.api.retryUpload(), true);
  assert.equal(editor3.state().retry.visible, false);
  assert.equal(await editor3.api.copyContent(), true);
  const edited3 = await editor3.api.copyEditedContent(editor3.contentArea);
  assert.equal(edited3.ok, true, JSON.stringify(edited3));
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/mmbiz-ok\.jpg/);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/b64-ok\.png/);
});

test('飞书导入 FoodTalks 不把原始 base64 Map 挂到 _articleSession 或持久化到 sessionStorage，且轻编辑仍替换 OSS', async () => {
  const PNG_BYTES = new Uint8Array(64 * 1024);
  PNG_BYTES.set([137, 80, 78, 71, 13, 10, 26, 10]);
  network.route(url => url.includes('/api/doc-cache/'), () => new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } }));
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    return jsonResponse({
      results: Object.fromEntries(Object.keys(body.base64_images || {}).map(k => [k, 'https://cdn.fbif.test/oss/fs-clean.png'])),
    });
  });
  const docTemplate = siteTemplate({
    render: () => ({
      lines: ['<p>飞书正文</p>', '<figure><img src="/api/doc-cache/legacy/img1.png"></figure>'],
      imgN: 1,
      headingN: 0,
      title: '飞书存储隔离',
    }),
  });
  const editor = openEditor(docTemplate, {
    url: '/ft/ft-default',
    windowProps: {
      _activeRulePack: { id: 'ft-default' },
      _activeConfig: { preset: { id: 'ft-default', version: 1 }, config: {}, behavior: {} },
    },
  });
  assert.equal(await editor.api.handleFile(new File(['# fs'], 'feishu.md', { type: 'text/markdown' }), { source: 'feishu-doc-import' }), true);

  const memSession = editor.api.getArticleSession();
  assert.equal(Object.prototype.hasOwnProperty.call(memSession, 'uploadedImageMap'), false, '内存 _articleSession 不得挂原始 uploadedImageMap');

  connectSessionRestore({
    capture: () => editor.api.captureSnapshot(),
    restore: snap => editor.api.restoreSnapshot(snap),
    rerender: () => Promise.resolve({ status: 'committed' }),
  });
  clearChannel('ft');
  assert.equal(captureChannel('ft'), true);
  const entry = [...editor.window.sessionStorage.items.entries()].find(([k]) => k.startsWith('fbif_draft:ft:ft-default:'));
  assert.ok(entry);
  const env = JSON.parse(entry[1]);
  assert.equal(
    Object.prototype.hasOwnProperty.call(env.editor_snapshot.closure_state.article_session, 'uploadedImageMap'),
    false,
    'sessionStorage 的 article_session 不得被 uploadedImageMap 污染',
  );
  const persistedMap = env.editor_snapshot.closure_state.uploaded_image_map || {};
  assert.ok(Object.keys(persistedMap).length >= 1);
  assert.ok(Object.keys(persistedMap).every(k => !k.startsWith('data:')), '持久化映射不得含原始 base64 键');

  editor.contentArea.querySelector('p').textContent = '飞书改字后正文';
  const copied = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(copied.ok, true, JSON.stringify(copied));
  assert.match(clipboard.writes.at(-1).html, /飞书改字后正文/);
  assert.match(clipboard.writes.at(-1).html, /cdn\.fbif\.test\/oss\/fs-clean\.png/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /data:image/);
});

test('网站 DOCX blob 与页脚本地素材首轮失败（含未配上传回显 data:）标红并拦复制，重试成功后轻编辑复制不误拦', async () => {
  const WEBP_BYTES = new Uint8Array([82, 73, 70, 70, 12, 0, 0, 0, 87, 69, 66, 80]);
  network.route(url => url.endsWith('/assets/fbif/bobo-card.webp'), () => new Response(WEBP_BYTES, { headers: { 'Content-Type': 'image/webp' } }));
  let uploadMode = 'echo-data';
  let ossSeq = 0;
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const entries = Object.entries(body.base64_images || {});
    if (uploadMode === 'echo-data') {
      // 还原未配置 WECHAT_UPLOAD_ENDPOINT 时后端 /api/oss-upload 回 200 且原样回显 data: 的真实形态
      return jsonResponse({ results: Object.fromEntries(entries) });
    }
    return jsonResponse({
      results: Object.fromEntries(entries.map(([k]) => [k, `https://cdn.fbif.test/oss/recovered-${++ossSeq}.png`])),
    });
  });

  const bottomBlocks = structuredClone(SITE_BOTTOM_BLOCKS_DEFAULT);
  bottomBlocks.presets = [{
    id: 'with_bobo',
    name: '含本地名片',
    tip_mode: 'never',
    order: ['biz_coop'],
    blocks: {
      biz_coop: {
        type: 'rich_html',
        enabled: true,
        fields: { html_lines: ['<p><img class="mc-img" src="/assets/fbif/bobo-card.webp" alt="Bobo"></p>'] },
      },
    },
  }];
  bottomBlocks.active_preset_id = 'with_bobo';
  const activeConfig = {
    preset: { id: 'ft-default', version: 1 },
    config: { skip_upload: true, modules: { bottom_blocks: bottomBlocks, asset_library: {} } },
    behavior: {},
  };
  const editor = openEditor(foodtalksSite, {
    url: '/ft/ft-default',
    engineConfig: activeConfig.config,
    windowProps: {
      _skipUpload: true,
      _activeRulePack: { id: 'ft-default', channel: 'ft', footerUrl: '' },
      _activeConfig: activeConfig,
    },
  });

  const docx = await makeLargeDocx('site-retry-blob.docx', 2, 1024);
  assert.equal(await editor.api.handleFile(docx), true);
  await waitFor(() => editor.state().retry.visible === true, { message: '未转存回显 data: 必须判定失败并显示重试上传' });

  // 预览 DOM 里是 blob: 与 /assets/fbif/bobo-card.webp，失败时都应标红框
  const previewImgs = Array.from(editor.contentArea.querySelectorAll('img'));
  assert.ok(previewImgs.some(img => (img.getAttribute('src') || '').startsWith('blob:')), '预览应保留 DOCX blob 图');
  assert.ok(previewImgs.some(img => (img.getAttribute('src') || '').includes('/assets/fbif/bobo-card.webp')), '预览应保留页脚本地素材图');
  for (const img of previewImgs) {
    assert.match(String(img.getAttribute('style') || ''), /#ff4d4f|255,\s*77,\s*79/i, `失败图应标红框: ${img.getAttribute('src')}`);
  }

  // 失败态下原生复制与轻编辑复制都必须拦住，绝不交付 data:/blob:/assets/
  assert.equal(await editor.api.copyContent(), false);
  assert.equal(editor.state().copy.label, '图片需重试');
  const blockedEdited = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(blockedEdited.ok, false);
  assert.equal(blockedEdited.blocked, true);
  assert.equal(clipboard.writes.length, 0);

  // 上传服务恢复后点重试上传：全部清红框，原生复制与轻编辑复制均放行且 0 blob/data/assets
  uploadMode = 'oss-ok';
  assert.equal(await editor.api.retryUpload(), true);
  assert.equal(editor.state().retry.visible, false);
  for (const img of editor.contentArea.querySelectorAll('img')) {
    assert.doesNotMatch(String(img.getAttribute('style') || ''), /outline-offset|#ff4d4f|255,\s*77,\s*79/i, '重试成功后应清掉所有红框');
  }

  assert.equal(await editor.api.copyContent(), true);
  const nativeHtml = clipboard.writes.at(-1).html;
  assert.equal((nativeHtml.match(/https:\/\/cdn\.fbif\.test\/oss\/recovered-/g) || []).length, 3);
  assert.doesNotMatch(nativeHtml, /blob:|data:image|\/assets\/fbif\/|fbif-site-footer-start|outline-offset/i);

  const firstP = editor.contentArea.querySelector('p');
  assert.ok(firstP);
  firstP.textContent = '重试恢复后轻编辑正文';
  const editedAfterRetry = await editor.api.copyEditedContent(editor.contentArea);
  assert.equal(editedAfterRetry.ok, true, `重试成功后轻编辑复制不应误拦: ${JSON.stringify(editedAfterRetry)}`);
  const editedHtml = clipboard.writes.at(-1).html;
  assert.match(editedHtml, /重试恢复后轻编辑正文/);
  assert.equal((editedHtml.match(/https:\/\/cdn\.fbif\.test\/oss\/recovered-/g) || []).length, 3);
  assert.doesNotMatch(editedHtml, /blob:|data:image|\/assets\/fbif\/|fbif-site-footer-start|outline-offset/i);
});

test('网站本地素材在 materialize 后刷新草稿并续传完成：轻编辑复制仍能映射成 OSS，且公众号渠道不写来源映射', async () => {
  const WEBP_BYTES = new Uint8Array([82, 73, 70, 70, 12, 0, 0, 0, 87, 69, 66, 80]);
  const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
  network.route(url => url.endsWith('/assets/fbif/bobo-card.webp'), () => new Response(WEBP_BYTES, { headers: { 'Content-Type': 'image/webp' } }));
  network.route(url => url.endsWith('/api/doc-cache/mid/img1.png'), () => new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } }));

  const holdUpload = deferred();
  let phase = 'hold';
  let seq = 0;
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const reply = () => jsonResponse({
      results: Object.fromEntries(Object.keys(body.base64_images || {}).map(k => [k, `https://cdn.fbif.test/oss/mid-${++seq}.png`])),
    });
    return phase === 'hold' ? holdUpload.promise.then(reply) : reply();
  });

  const editor1 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  let snapMid;
  try {
    await showArticle(editor1, '中段刷新映射', [
      '<p>中段刷新正文</p>',
      '<figure><img src="/api/doc-cache/mid/img1.png"></figure>',
      '<p><img src="/assets/fbif/bobo-card.webp"></p>',
    ]);
    // 等到 onMaterialized 把 _articleCopy 替换成 data: 但上传仍在途
    await waitFor(() => {
      const s = editor1.api.captureSnapshot();
      return s.closure_state.upload_done === false && /data:image\//.test(s.closure_state.article_copy);
    });
    snapMid = JSON.parse(JSON.stringify(editor1.api.captureSnapshot()));
  } finally {
    holdUpload.resolve();
  }

  phase = 'ok';
  const editor2 = openEditor(siteTemplate(), { url: '/ft/ft-default' });
  assert.equal(editor2.api.restoreSnapshot(snapMid), true);
  await waitFor(() => editor2.api.captureSnapshot().closure_state.upload_done === true, { message: '草稿恢复后应完成续传' });
  editor2.contentArea.querySelector('p').textContent = '刷新续传后改字';
  const copied = await editor2.api.copyEditedContent(editor2.contentArea);
  assert.equal(copied.ok, true, `中段刷新续传后轻编辑不应误拦: ${JSON.stringify(copied)}`);
  const html = clipboard.writes.at(-1).html;
  assert.match(html, /刷新续传后改字/);
  assert.equal((html.match(/https:\/\/cdn\.fbif\.test\/oss\/mid-/g) || []).length, 2);
  assert.doesNotMatch(html, /\/api\/doc-cache\/|\/assets\/fbif\/|data:image/);

  // 公众号渠道物理隔离：不持久化 lazy_image_origin_map，且 skip_upload 的 DOCX 照旧离线位图复制
  resetWorld();
  const mpEditor = openEditor(fakeTemplate({ id: 'fbif' }), {
    url: '/mp/fbif',
    windowProps: {
      _skipUpload: true,
      _activeRulePack: { id: 'fbif' },
      _activeConfig: { preset: { id: 'fbif', version: 1 }, config: { skip_upload: true, more_articles_default_cards: [] }, behavior: {} },
    },
  });
  assert.equal(await mpEditor.api.handleFile(await makeLargeDocx('mp-iso.docx', 1, 512)), true);
  await waitFor(() => mpEditor.api.captureSnapshot().closure_state.upload_done === true);
  const mpSnap = mpEditor.api.captureSnapshot();
  assert.equal(mpSnap.closure_state.uploaded_image_map, undefined);
  assert.equal(mpSnap.closure_state.lazy_image_origin_map, undefined);
  assert.equal(await mpEditor.api.copyContent(), true);
  assert.match(clipboard.writes.at(-1).html, /src="data:image\/png;base64,/);
  mpEditor.api.destroy();
});

test('网站 DOCX 在图片准备期间状态立即可见（无空态盲区）且不触发无用公众号更多文章代理请求', async () => {
  const blobHold = deferred();
  let heldOnce = false;
  network.route(url => url.startsWith('blob:'), async url => {
    if (!heldOnce) {
      heldOnce = true;
      await blobHold.promise;
    }
    return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9]), { headers: { 'Content-Type': 'image/png' } });
  });
  let ossIdx = 0;
  network.route(isBase64Upload, (url, init) => {
    const body = JSON.parse(String(init.body));
    const keys = Object.keys(body.base64_images || {});
    return jsonResponse({
      results: Object.fromEntries(keys.map(k => [
        k,
        k.startsWith('more_article') ? `https://cdn.fbif.test/oss/${k}.png` : `https://cdn.fbif.test/oss/prep-${++ossIdx}.png`,
      ])),
    });
  });

  const editor = openEditor(foodtalksSite, {
    url: '/ft/ft-default',
    windowProps: {
      _skipUpload: true,
      _activeRulePack: { id: 'ft-default', channel: 'ft', footerUrl: '' },
      _activeConfig: { preset: { id: 'ft-default', version: 1 }, config: { skip_upload: true }, behavior: {} },
    },
  });

  try {
    assert.equal(await editor.api.handleFile(await makeLargeDocx('site-prep-status.docx', 1, 512)), true);
    // materializeLazyImages 尚未完成前，状态栏必须已显示准备进度，不能留空造成交互/测试竞态盲区
    assert.match(editor.state().status, /准备图片|转存图片/, `图片准备中状态不应为空，实际: ${JSON.stringify(editor.state().status)}`);
    assert.equal(await editor.api.copyContent(), false);
    assert.equal(editor.state().copy.label, '图片准备中');
    assert.equal(network.requests.some(r => String(r.url).includes('/api/image-proxy')), false, '网站渠道空公众号页脚不应发更多文章代理请求');
  } finally {
    blobHold.resolve();
  }

  await waitFor(() => editor.state().status === '', { message: '全部上传完成后状态应清零' });
  assert.equal(await editor.api.copyContent(), true);
  assert.match(clipboard.writes.at(-1).html, /https:\/\/cdn\.fbif\.test\/oss\/prep-1\.png/);
  assert.doesNotMatch(clipboard.writes.at(-1).html, /blob:|data:image/);
});
