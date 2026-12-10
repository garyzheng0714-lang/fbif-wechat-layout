import test from 'node:test';
import assert from 'node:assert/strict';

test('换账号热切换模板：同一个编辑器里当前文章按新模板重排，页脚读当前账号的', async () => {
  // WHY：账号切换后当前文章必须用新模板/新规则重排，但不能重建编辑会话；页脚不能在模块加载时按初始账号锁死。
  const { openEditor, fakeTemplate, network, waitFor, muteConsole, restoreConsole } = await import('./helpers/editor-host.mjs');
  muteConsole();
  try {
    network.route(url => url.endsWith('/footers/a.html'), () => new Response('<section>甲账号页脚</section>'));
    network.route(url => url.endsWith('/footers/b.html'), () => new Response('<section>乙账号页脚</section>'));
    const a = fakeTemplate({ id: 'account-a', footer: null });
    const b = fakeTemplate({ id: 'account-b', footer: null });
    const editor = openEditor(a, { windowProps: { _activeRulePack: { id: 'account-a', footerUrl: 'footers/a.html' } } });
    assert.equal(await editor.api.handleFile(new File(['正文'], '正文.md', { type: 'text/markdown' })), true);
    assert.match(editor.previewHtml(), /甲账号页脚/);

    editor.window._activeRulePack = { id: 'account-b', footerUrl: 'footers/b.html' };
    assert.equal(await editor.api.switchTemplate(b), true);
    await waitFor(() => /乙账号页脚/.test(editor.previewHtml()), { message: '切换后页脚没换成当前账号的' });
    assert.equal(editor.state().templateId, 'account-b');
    assert.equal(b.rendersOf('正文'), 1, '当前文章按新模板重排');
    assert.doesNotMatch(editor.previewHtml(), /甲账号页脚/);
    assert.match(editor.previewText(), /正文/);
    assert.equal(editor.events.filter(event => event.name === 'fbif:article-input-started').length, 1, '没有重新导入，编辑会话还是那一篇');
  } finally {
    restoreConsole();
  }
});
