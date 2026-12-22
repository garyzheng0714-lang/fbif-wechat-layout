// 回归测试：handleBlocks 排完即刻激活（不再固定死等 200ms）+ 每篇导入稳定 articleId。
import test from 'node:test';
import assert from 'node:assert/strict';
import { openEditor, fakeTemplate, resetWorld } from './helpers/editor-host.mjs';

test.beforeEach(resetWorld);

test('handleBlocks 排版完成后立刻激活预览（无 200ms 固定等待），并分配稳定 articleId', async () => {
  const tpl = fakeTemplate({
    id: 'foodtalks-site',
    copyTarget: 'foodtalks-cms',
    processBlocks: data => ({
      title: data.title || '',
      lines: (data.blocks || []).map(b => `<p>${b.text || ''}</p>`),
      imgN: 0,
      headingN: 0,
    }),
  });
  const editor = openEditor(tpl);
  const t0 = performance.now();
  const ok = await editor.api.handleBlocks({ title: '', blocks: [{ text: '第一段纯文字正文' }] }, { bodyOnly: true });
  const elapsed = performance.now() - t0;

  assert.equal(ok, true);
  assert.equal(editor.state().view, 'article', 'handleBlocks 返回时应已立即激活预览，无需等待 200ms 定时器');
  assert.ok(elapsed < 180, `简单 blocks 排版不应被固定 200ms 定时器拖慢（实测 ${elapsed.toFixed(1)}ms）`);

  const firstSession = editor.api.getArticleSession();
  assert.ok(firstSession && firstSession.articleId > 0, '新导入稿件必须带正整数 articleId');
  const firstId = firstSession.articleId;

  // 同篇重排沿用同一个 articleId，不误判成换稿
  const rerendered = await editor.api.rerender();
  assert.equal(rerendered, true);
  assert.equal(editor.api.getArticleSession().articleId, firstId, '重排后 articleId 必须保持不变');

  // 连续粘贴第二篇同样无标题的纯文字稿，必须分配新的 articleId
  await editor.api.handleBlocks({ title: '', blocks: [{ text: '第二篇无标题正文' }] }, { bodyOnly: true });
  const secondId = editor.api.getArticleSession().articleId;
  assert.ok(secondId > firstId, `第二篇无标题稿应分配递增的新 articleId（got ${secondId} <= ${firstId}）`);
});
