import test from 'node:test';
import assert from 'node:assert/strict';

import { EDITOR_EVENTS } from '../public/js/events.js';
import { deferred } from './helpers/async.mjs';
import { fakeWindow, memoryStorage } from './helpers/browser.mjs';

// 打开一次网站编辑页：模块状态是新的，草稿存储沿用同一份，和刷新一样。rules 没给就是规则已经取好。
let pages = 0;
async function openPage(store, { rules, build = 'one', html = '' } = {}) {
  const drafts = await import('../public/js/session-restore.js?page=' + ++pages);
  const window = Object.assign(fakeWindow('https://layout.test/ft/ft-default'), {
    __APP_BUILD_INFO: { build }, _activeRulePack: { id: 'ft-default' }, _activeRuleReadyPromise: rules,
  });
  Object.assign(globalThis, { window, location: window.location, sessionStorage: store });
  const restored = [];
  const notices = [];
  drafts.connectSessionRestore({
    capture: () => ({ schema_version: 1, closure_state: {}, dom: { preview_visible: !!html, content_area_html: html } }),
    restore: snapshot => { html = snapshot.dom.content_area_html; restored.push(html); return true; },
    onNotice: notice => { if (notice) notices.push(notice); },
  });
  drafts.bindChannelSwitcher();
  const fire = name => window.dispatchEvent(new Event(name));
  const clear = () => { html = ''; fire(EDITOR_EVENTS.cleared); };
  return { window, restored, notices, fire, clear, open: () => drafts.restoreCurrentChannel(), confirm: () => drafts.restorePending() };
}

async function savedDraft() {
  const store = memoryStorage();
  (await openPage(store, { html: '旧稿' })).fire('beforeunload');
  assert.equal(store.length, 2);
  return store;
}

async function reopened(store) {
  const page = await openPage(store);
  await page.open();
  return page.restored;
}

for (const build of ['one', 'two']) {
  test('还在等规则就开始导入新稿，旧草稿不再盖上来，也不再弹旧提示，版本' + (build === 'one' ? '没变' : '变了'), async () => {
    const store = await savedDraft();
    const rules = deferred();
    const page = await openPage(store, { rules: rules.promise, build });
    const opening = page.open();
    page.fire(EDITOR_EVENTS.inputStarted);
    rules.resolve();
    assert.equal(await opening, false);
    assert.equal(await page.confirm(), false);
    assert.deepEqual([page.restored, page.notices], [[], []]);
  });
}

test('新稿没导成就刷新，旧草稿还在；用户自己清稿才删', async () => {
  const store = await savedDraft();
  const page = await openPage(store);
  page.fire(EDITOR_EVENTS.inputStarted);
  page.fire(EDITOR_EVENTS.inputFailed);
  page.fire('beforeunload');
  assert.deepEqual(await reopened(store), ['旧稿']);

  const next = await openPage(store);
  next.fire(EDITOR_EVENTS.inputStarted);
  next.clear();
  next.fire('beforeunload');
  assert.deepEqual(await reopened(store), []);
});

test('旧草稿还没放回来就刷新，草稿还在：规则没取到，或弹着提示没选', async () => {
  const store = await savedDraft();
  const waiting = await openPage(store, { rules: new Promise(() => {}) });
  void waiting.open();
  waiting.fire('beforeunload');
  assert.deepEqual(await reopened(store), ['旧稿']);

  const asking = await openPage(store, { build: 'two' });
  await asking.open();
  assert.equal(asking.notices.length, 1);
  asking.fire('beforeunload');
  assert.deepEqual(await reopened(store), ['旧稿']);
});

test('换到同一渠道的另一个账号清了稿、又没导成新的，再换回来刷新，清掉的稿不会回来', async () => {
  const store = await savedDraft();
  const page = await openPage(store);
  await page.open();
  assert.deepEqual(page.restored, ['旧稿']);
  page.window._activeRulePack = { id: 'ft-series' };
  page.clear();
  page.fire(EDITOR_EVENTS.inputStarted);
  page.fire(EDITOR_EVENTS.inputFailed);
  page.window._activeRulePack = { id: 'ft-default' };
  page.fire('beforeunload');
  assert.deepEqual(await reopened(store), []);
});
