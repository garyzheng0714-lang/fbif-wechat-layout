import test from 'node:test';
import assert from 'node:assert/strict';
import { clipboard, fakeTemplate, openEditor, resetWorld } from './helpers/editor-host.mjs';
import { EDITOR_EVENTS } from '../public/js/events.js';

test.beforeEach(resetWorld);

test('清空事件、空草稿恢复和下一篇复制均不夹带旧稿', async () => {
  const editor = openEditor(fakeTemplate(), { state: { footerEnabled: true } });
  const { api } = editor;
  const article = {
    article_html: '<p>甲稿预览</p>', article_copy: '<p>甲稿复制</p>',
    footer_html: '<p>甲稿页脚</p>', footer_copy: '<p>甲稿复制页脚</p>',
    upload_done: true,
  };
  assert.equal(api.restoreSnapshot({
    schema_version: 1, closure_state: article,
    dom: { preview_visible: true, content_area_html: article.article_html + article.footer_html },
  }), true);
  const before = api.captureSnapshot().closure_state;
  for (const name of ['article_html', 'article_copy', 'footer_html', 'footer_copy']) {
    assert.match(before[name], /甲稿/);
  }
  assert.equal(await api.copyContent(), true);
  assert.match(api.getClipboardHtml(), /甲稿复制/);
  const writes = clipboard.writes.length;
  let cleared;
  editor.window.addEventListener(EDITOR_EVENTS.cleared, () => {
    cleared = api.captureSnapshot();
  }, { once: true });
  api.clearArticle();

  for (const snap of [cleared, api.captureSnapshot()]) {
    const state = snap.closure_state;
    assert.deepEqual([state.article_html, state.article_copy, state.footer_html, state.footer_copy], ['', '', '', '']);
    assert.deepEqual(state.failed_srcs, []);
    assert.equal(state.article_session, null);
    assert.equal(snap.dom.content_area_html, '');
    assert.equal(snap.dom.preview_visible, false);
  }
  assert.equal(api.getClipboardHtml(), '');
  assert.equal(await api.copyContent(), false);
  assert.equal(api.restoreSnapshot(cleared), true);
  assert.equal(editor.previewText(), '');
  assert.equal(await api.copyContent(), false);
  assert.equal(clipboard.writes.length, writes);
  assert.equal(await api.handleBlocks({ title: '乙', blocks: [{ text: '乙稿正文' }] }), true);
  assert.match(editor.previewText(), /乙稿正文/);
  assert.equal(await api.copyContent(), true);
  assert.match(api.getClipboardHtml(), /乙稿正文/);
  assert.doesNotMatch(api.getClipboardHtml(), /甲稿/);
});

test('清空后直接复制也不会写出上一份正文', async () => {
  const { api } = openEditor(fakeTemplate());
  assert.equal(await api.handleBlocks({ title: '甲', blocks: [{ text: '甲稿正文' }] }), true);
  const writes = clipboard.writes.length;
  api.clearArticle();
  assert.equal(await api.copyContent(), false);
  assert.equal(clipboard.writes.length, writes);
});
