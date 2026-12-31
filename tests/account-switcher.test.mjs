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

// 自动转载页的正文由页面放进预览，引擎还没有会话。首次换版按点下去那一刻的正文排，等结果的工夫用户还能改字。
async function reprintPage(html) {
  const { openEditor, fakeTemplate } = await import('./helpers/editor-host.mjs');
  const template = fakeTemplate({ id: 'ft-series' });
  const { api, contentArea, previewHtml } = openEditor(template, { url: '/ft/ft-series?publish_job=42' });
  contentArea.innerHTML = html;
  let round = 0;
  return {
    api, contentArea, previewHtml,
    // 停在排版半路，finish() 才出结果。
    switchLayout(text) {
      const title = '第' + ++round + '次';
      const held = template.hold(title);
      const done = api.importArticleInput({ kind: 'blocks', payload: { title, lines: ['<p>' + text + '</p>'] }, bodyOnly: true, isRepost: true },
        { origin: 'reprint-variant-switch', rulesAlreadyReady: true });
      return { finish: () => { held.resolve(); return done; } };
    },
  };
}

test('转载稿首次换版等待时又改了正文，保留屏幕上的，不用旧结果盖掉，再切按新正文排', async () => {
  const before = '<p>售价15元</p><p><img src="/a.png"></p>';
  for (const [name, change] of [
    ['改价格', root => { root.querySelector('p').textContent = '售价150元'; }],
    ['加粗', root => { root.querySelector('p').innerHTML = '售价<strong>15元</strong>'; }],
    ['改样式', root => { root.querySelector('p').setAttribute('style', 'color:red'); }],
    ['换图', root => { root.querySelector('img').setAttribute('src', '/b.png'); }],
    ['删段', root => { root.querySelector('p').remove(); }],
    ['点进段落准备打字', root => { root.querySelector('p').classList.add('ed-inline-editing'); }],
  ]) {
    const { api, contentArea, switchLayout } = await reprintPage(before);
    const first = switchLayout('售价15元');
    change(contentArea);
    const edited = contentArea.innerHTML;
    assert.equal(await first.finish(), false, name);
    // 没换成会退回原版式，这时的重排也不能把旧正文放回来。
    assert.equal((await api.rerenderWithStatus()).status, 'noop', name);
    assert.equal(contentArea.innerHTML, edited, name);
    assert.equal(await switchLayout('售价150元').finish(), true, name);
    assert.match(contentArea.textContent, /售价150元/, name);
  }
});

test('转载稿首次换版等待时只是配图加载完、高亮消失，照常换', async () => {
  const { contentArea, previewHtml, switchLayout } = await reprintPage('<p class="ed-site-flash">售价15元</p><p><img src="/a.png" class="wx-img-loading"></p>');
  const first = switchLayout('售价15元');
  for (const marked of contentArea.querySelectorAll('[class]')) marked.removeAttribute('class');
  assert.equal(await first.finish(), true);
  assert.equal(previewHtml(), '<p>售价15元</p>');
});

test('转载稿首次换版没出结果又切一次，按最新正文排，迟到的结果不算', async () => {
  const { api, contentArea, previewHtml, switchLayout } = await reprintPage('<p>售价15元</p>');
  const first = switchLayout('售价15元');
  contentArea.innerHTML = '<p>售价150元</p>';
  api.invalidatePendingWork();
  assert.equal(api.getLastRenderInput(), null, '没有旧输入，编辑器才会从预览重新取稿');
  const second = switchLayout('售价150元');
  assert.equal(await second.finish(), true);
  assert.equal(await first.finish(), false);
  assert.equal(previewHtml(), '<p>售价150元</p>');
});
