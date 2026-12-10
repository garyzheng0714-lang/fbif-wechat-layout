import test from 'node:test';
import assert from 'node:assert/strict';
import { openEditor, fakeTemplate, resetWorld, muteConsole, restoreConsole } from './helpers/editor-host.mjs';

test('连续导入两篇后，草稿只保留当前稿的重排输入', async () => {
  muteConsole();
  resetWorld();
  try {
    const editor = openEditor(fakeTemplate());
    for (const text of ['第一篇正文', '第二篇正文']) {
      assert.equal(await editor.api.handleFile(new File([text], '文章.md', { type: 'text/markdown' })), true);
    }
    const input = editor.api.captureSnapshot().closure_state.last_render_input;
    assert.equal(input.kind, 'md');
    assert.equal(input.payload, '第二篇正文');
  } finally {
    restoreConsole();
  }
});
