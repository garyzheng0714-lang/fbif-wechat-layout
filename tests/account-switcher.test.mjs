import test from 'node:test';
import assert from 'node:assert/strict';

test('换账号热切换模板：同一个编辑器里当前文章按新模板重排，页脚读当前账号的', async () => {
  // WHY：账号切换后当前文章必须用新模板/新规则重排，但不能重建编辑会话；页脚不能在模块加载时按初始账号锁死。
  const { openEditor, fakeTemplate, network, waitFor } = await import('./helpers/editor-host.mjs');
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
});

test('跨渠道切换调用 importArticleInput：支持 blocks/md/docx 直接按目标模板排版，并立即登记输入防连切丢稿', async () => {
  const { openEditor, fakeTemplate } = await import('./helpers/editor-host.mjs');
  const target = fakeTemplate({ id: 'target-tpl', footer: '<section>目标账号页脚</section>' });
  const editor = openEditor(target, { windowProps: { _activeRulePack: { id: 'target-acct', footerUrl: '' } } });
  editor.window._footerVisibilityOverride = { enabled: false };
  editor.window._articleArtifactOverride = { card: false };
  editor.window._articleFooterProfileOverride = 'old-profile';

  const ok = await editor.api.importArticleInput({
    kind: 'blocks',
    payload: {
      title: '山姆麻薯改版',
      source_name: '消费者报道',
      blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '旧字正文段落' }] }],
    },
    isRepost: true,
    title: '山姆麻薯改版',
    textFixes: [{ wrong: '旧字', correct: '新字', evidence: '旧字正文段落' }],
  }, { origin: 'channel-switch' });

  assert.equal(ok, true);
  assert.equal(editor.state().view, 'article');
  assert.equal(editor.state().title, '山姆麻薯改版');
  assert.match(editor.previewText(), /新字正文段落/);
  assert.match(editor.previewHtml(), /目标账号页脚/);
  assert.equal(editor.window._footerVisibilityOverride, undefined, '旧渠道底部显隐覆盖不串入新渠道');
  assert.equal(editor.window._articleArtifactOverride, undefined, '旧渠道附件覆盖不串入新渠道');
  assert.equal(editor.window._articleFooterProfileOverride, undefined, '旧渠道作者规则不串入新渠道');
  assert.equal(editor.api.getLastRenderInput().kind, 'blocks');

  // 规则尚未就绪时就开始切换，应立即记下 _lastRenderInput，避免中途再切账号丢稿（红线 #25）
  let resolveRules;
  editor.window._activeRuleReady = false;
  editor.window._activeRuleReadyPromise = new Promise(resolve => { resolveRules = resolve; });
  const pending = editor.api.importArticleInput({
    kind: 'md',
    payload: '第二篇 Markdown 正文',
    isRepost: false,
    title: '第二篇',
  }, { origin: 'channel-switch' });
  assert.equal(editor.api.getLastRenderInput().kind, 'md');
  assert.equal(editor.api.getLastRenderInput().payload, '第二篇 Markdown 正文');
  editor.window._activeRuleReady = true;
  resolveRules();
  assert.equal(await pending, true);
  assert.match(editor.previewText(), /第二篇 Markdown 正文/);

  // rulesAlreadyReady=true（switchAccount 的 trackHydration 周期内）：即使 _activeRuleReadyPromise 未决也不自等死锁
  editor.window._activeRuleReady = false;
  editor.window._activeRuleReadyPromise = new Promise(() => {});
  const noDeadlock = await editor.api.importArticleInput({
    kind: 'blocks',
    payload: { title: '自动转载切版式', blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '什么是系列重排正文' }] }] },
    isRepost: true,
    title: '自动转载切版式',
  }, { origin: 'reprint-variant-switch', rulesAlreadyReady: true });
  assert.equal(noDeadlock, true);
  assert.match(editor.previewText(), /什么是系列重排正文/);
});
