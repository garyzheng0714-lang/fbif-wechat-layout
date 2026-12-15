// 载体切换在真引擎上跑一遍：editor-session.js 的 initApp + 真模板（fbif / sticker），
// 粘贴、切载体、复制、草稿恢复都走编辑器同一批操作，只把剪贴板换成记录器（tests/helpers/editor-host.mjs）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { openEditor, loadTemplate, clipboard, settle, waitFor, PASTE_TAIL } from './helpers/editor-host.mjs';

const SAMPLE = '“这是啥？”\n\n“马冬莓。”\n\n……行了，别问了。\n\n大九酿造展位：3C馆 K30（3楼，「马冬莓」等你！）';
const STICKER_HTML = '<p>“这是啥？”<br><br>“马冬莓。”<br><br>……行了，别问了。<br><br>大九酿造展位：3C馆 K30（3楼，「马冬莓」等你！）</p>';
const fbif = await loadTemplate('fbif');
const sticker = await loadTemplate('sticker');
const quiet = console.log;

// 粘贴不等排完就返回；等这篇上屏（article-session-activated），别按固定毫秒猜，机器忙时会没排完就往下查。
async function pasteArticle(editor) {
  const activated = () => editor.events.filter(event => event.name === 'fbif:article-session-activated').length;
  const before = activated();
  editor.api.handleText(SAMPLE);
  await waitFor(() => activated() > before, { message: '粘贴后没排完' });
  assert.match(editor.contentArea.innerHTML, /马冬莓/);
}

async function copy(editor) {
  const before = clipboard.writes.length;
  assert.equal(await editor.api.copyContent(), true);
  assert.equal(clipboard.writes.length, before + 1);
  return clipboard.writes.at(-1);
}

test.before(() => { console.log = () => {}; });
test.after(() => { console.log = quiet; });

test('切到贴图：按缓存原文重排成一个 <p>，复制原样写它；切回文章与原来逐字一样', async () => {
  const page = openEditor(fbif);
  await pasteArticle(page);
  const articlePreview = page.contentArea.innerHTML;
  const articleCopy = await copy(page);
  assert.match(articleCopy.html, /<section/);
  assert.ok(articleCopy.html.endsWith(PASTE_TAIL), '文章复制仍带零高度光标段');

  await page.api.switchTemplate(sticker);
  await settle(20);
  assert.equal(page.contentArea.getAttribute('data-template'), 'sticker');
  assert.equal(page.state().templateId, 'sticker');
  assert.equal(page.contentArea.innerHTML.replace(/<!--[\s\S]*?-->/g, ''), STICKER_HTML);
  assert.equal(page.state().bodyOnly, true, '贴图只排正文：不出标题与底栏');
  assert.equal(page.state().title, '');
  assert.deepEqual(await copy(page), { html: STICKER_HTML, text: SAMPLE });

  await page.api.switchTemplate(fbif);
  await settle(20);
  assert.equal(page.contentArea.getAttribute('data-template'), 'fbif');
  assert.equal(page.contentArea.innerHTML, articlePreview);
  assert.deepEqual(await copy(page), articleCopy, '文章复制与切换前逐字一样');
});

test('连着切两次只认最后一次：先切贴图又马上切回文章，预览是文章', async () => {
  const page = openEditor(fbif);
  await pasteArticle(page);
  const articlePreview = page.contentArea.innerHTML;

  const toSticker = page.api.switchTemplate(sticker);
  const backToArticle = page.api.switchTemplate(fbif);
  await Promise.all([toSticker, backToArticle]);
  await settle(20);
  assert.equal(page.contentArea.getAttribute('data-template'), 'fbif');
  assert.equal(page.contentArea.innerHTML, articlePreview);
});

test('贴图下的草稿刷新后恢复成贴图预览，复制照样是贴图那份', async () => {
  const before = openEditor(sticker);
  await pasteArticle(before);
  assert.equal(before.contentArea.innerHTML.replace(/<!--[\s\S]*?-->/g, ''), STICKER_HTML);
  const snapshot = JSON.parse(JSON.stringify(before.api.captureSnapshot()));

  const after = openEditor(sticker);
  assert.equal(after.api.restoreSnapshot(snapshot), true);
  assert.equal(after.contentArea.innerHTML.replace(/<!--[\s\S]*?-->/g, ''), STICKER_HTML);
  assert.deepEqual(await copy(after), { html: STICKER_HTML, text: SAMPLE });
});

test('导入框里粘进来的链接随草稿保存：刷新后框里的字和链接都回来', async () => {
  const links = [{ text: '马冬莓', href: 'https://mp.weixin.qq.com/s/abc' }];
  const before = openEditor(fbif);
  await pasteArticle(before);
  before.host.set({ input: { text: SAMPLE, links } });
  const snapshot = JSON.parse(JSON.stringify(before.api.captureSnapshot()));

  const after = openEditor(fbif);
  assert.equal(after.api.restoreSnapshot(snapshot), true);
  assert.deepEqual(after.state().input, { text: SAMPLE, links });
});

test('文章草稿在贴图载体下恢复：按贴图从原文重排，不留文章预览', async () => {
  const before = openEditor(fbif);
  await pasteArticle(before);
  const snapshot = JSON.parse(JSON.stringify(before.api.captureSnapshot()));

  const after = openEditor(sticker);
  assert.equal(after.api.restoreSnapshot(snapshot), true);
  await settle(20);
  assert.equal(after.contentArea.innerHTML.replace(/<!--[\s\S]*?-->/g, ''), STICKER_HTML);
  assert.deepEqual(await copy(after), { html: STICKER_HTML, text: SAMPLE });
});

// 校对里点「改正」（红线 49）：同一台真引擎上跑，改的只是这一处，预览、复制、贴图那份都跟着改。
const TYPO_FIX = { wrong: '马冬莓', correct: '马冬梅', evidence: '“马冬莓。”' };

test('校对改正：只改原句里那一处，预览和复制都是改过的；撤销后与原来逐字一样', async () => {
  const page = openEditor(fbif);
  await pasteArticle(page);
  const original = page.contentArea.innerHTML;
  const originalCopy = await copy(page);

  assert.equal(await page.api.setTextFixes([TYPO_FIX]), true);
  await settle(20);
  const fixedText = page.contentArea.textContent;
  assert.match(fixedText, /“马冬梅。”/);
  assert.match(fixedText, /「马冬莓」等你/, '别处同样的字不动');
  const session = page.api.getArticleSession();
  assert.deepEqual(session.result.appliedTextFixes, [TYPO_FIX]);
  assert.match(session.result.sourceLines.join('\n'), /“马冬莓。”/, '没改过的原文留着，校对按它认是不是同一篇');
  const fixedCopy = await copy(page);
  assert.match(fixedCopy.html, /“马冬梅。”/);
  assert.doesNotMatch(fixedCopy.html, /“马冬莓。”/);

  await page.api.switchTemplate(sticker);
  await settle(20);
  assert.deepEqual(await copy(page), {
    html: STICKER_HTML.replace('“马冬莓。”', '“马冬梅。”'),
    text: SAMPLE.replace('“马冬莓。”', '“马冬梅。”'),
  }, '切到贴图改正还在，贴图自己的剪贴板内容也改了');
  await page.api.switchTemplate(fbif);
  await settle(20);

  assert.equal(await page.api.setTextFixes([]), true);
  await settle(20);
  assert.equal(page.contentArea.innerHTML, original);
  assert.deepEqual(await copy(page), originalCopy);
});

test('校对改正跟着草稿走，新导入一篇自然清空', async () => {
  const before = openEditor(fbif);
  await pasteArticle(before);
  await before.api.setTextFixes([TYPO_FIX]);
  await settle(20);
  const snapshot = JSON.parse(JSON.stringify(before.api.captureSnapshot()));

  const after = openEditor(fbif);
  assert.equal(after.api.restoreSnapshot(snapshot), true);
  assert.match(after.contentArea.textContent, /“马冬梅。”/);
  assert.deepEqual(after.api.getArticleSession().result.appliedTextFixes, [TYPO_FIX]);
  assert.match((await copy(after)).html, /“马冬梅。”/);

  await pasteArticle(after);
  assert.match(after.contentArea.textContent, /“马冬莓。”/);
  assert.equal(after.api.getArticleSession().result.appliedTextFixes, undefined);
});
