import test from 'node:test';
import assert from 'node:assert/strict';

import { EDITOR_EVENTS } from '../public/js/events.js';
import * as drafts from '../public/js/session-restore.js';
import { deferred } from './helpers/async.mjs';
import { fakeWindow, memoryStorage } from './helpers/browser.mjs';

const ACCOUNTS = { 甲: 'ft-default', 乙: 'ft-series' };
const ASKING = '问要不要恢复旧草稿';

// 编辑器接上草稿模块。importing 是正在导入、还没上屏的那篇，html 是预览里的。
function mountEditor(window, { rules, html = '' }) {
  const fire = name => window.dispatchEvent(new Event(name));
  let importing = '';
  let asking = false;
  window._activeRuleReadyPromise = rules;
  drafts.connectSessionRestore({
    capture: () => ({ schema_version: 1, closure_state: {}, dom: { preview_visible: !!html, content_area_html: html } }),
    restore: snapshot => { html = snapshot.dom.content_area_html; importing = ''; return true; },
    importing: () => !!importing,
    showing: () => !!html,
    onNotice: notice => { asking = !!notice; },
  });
  drafts.bindChannelSwitcher();
  const stop = name => { if (importing) { importing = ''; fire(name); } };
  const page = {
    open: () => drafts.restoreCurrentChannel(),
    seen: () => html || (asking ? ASKING : ''),
    start: text => { importing = text; fire(EDITOR_EVENTS.inputStarted); },
    finish: () => { html = importing || html; importing = ''; },
    fail: () => stop(EDITOR_EVENTS.inputFailed),
    cancel: () => stop(EDITOR_EVENTS.inputCancelled),
    clear: () => { html = importing = ''; fire(EDITOR_EVENTS.cleared); },
    // 换同渠道的账号：没导完的先作废，屏幕上的稿跟着过去。
    use: account => { page.cancel(); window._activeRulePack = { id: ACCOUNTS[account] }; },
    remount: options => mountEditor(window, options),
    leave: () => fire('beforeunload'),
  };
  return page;
}

// 打开一次网站编辑页，草稿存储沿用同一份，和刷新一样。rules 没给就是规则已经取好。
// 草稿模块全程用同一份，接上新编辑器就该从头算。每开一页另装一份的话，几百份都会算进覆盖率。
function openPage(store, { build = 'one', account = '甲', ...options } = {}) {
  const window = Object.assign(fakeWindow('https://layout.test/ft/' + ACCOUNTS[account]), {
    __APP_BUILD_INFO: { build }, _activeRulePack: { id: ACCOUNTS[account] },
  });
  Object.assign(globalThis, { window, location: window.location, sessionStorage: store });
  return mountEditor(window, options);
}

// 刷新后等它加载完，看到什么。
async function reload(page, store, options) {
  page.leave();
  const next = openPage(store, options);
  await next.open();
  return next.seen();
}

// 甲账号有一份没排完的旧稿。
async function savedDraft() {
  const store = memoryStorage();
  assert.equal(await reload(openPage(store, { html: '旧稿' }), store), '旧稿');
  return store;
}

// 打开 account 就照着 steps 一步步做，规则到「规则回来」那步才回。
async function play(store, account, steps) {
  let page, rules, opening;
  const load = () => {
    rules = deferred();
    page = openPage(store, { rules: rules.promise, account });
    opening = page.open();
  };
  const arrive = () => { rules.resolve(); return opening; };
  const actions = {
    开始导入: at => page.start('新稿' + at),
    导成: () => page.finish(),
    没导成: () => page.fail(),
    取消导入: () => page.cancel(),
    清稿: () => page.clear(),
    规则回来: arrive,
    刷新: () => { page.leave(); return load(); },
    换到甲: () => page.use('甲'),
    换到乙: () => page.use('乙'),
  };
  load();
  for (const [at, step] of steps.entries()) await actions[step](at);
  return { page, arrive };
}

function* sequences(length, steps = [], importing = false, waiting = true) {
  yield steps;
  if (steps.length === length) return;
  const then = (step, ...state) => sequences(length, [...steps, step], ...state);
  yield* then('开始导入', true, waiting);
  if (importing) for (const step of ['导成', '没导成', '取消导入']) yield* then(step, false, waiting);
  yield* then('清稿', false, waiting);
  if (waiting) yield* then('规则回来', importing, false);
  yield* then('刷新', false, true);
}

test('规则没回来就动手：最后看到的是最近排好的那篇，清过就是空的，再刷新也一样。三步以内的走法全走一遍', async () => {
  const saved = Object.fromEntries((await savedDraft()).items);
  const wrong = [];
  for (const steps of sequences(3)) {
    let expected = '旧稿';
    let latest = '';
    for (const [at, step] of steps.entries()) {
      if (step === '开始导入') latest = '新稿' + at;
      if (step === '导成') expected = latest;
      if (step === '清稿') expected = '';
    }
    const store = memoryStorage(saved);
    const { page, arrive } = await play(store, '甲', steps);
    await arrive();
    page.cancel();
    const seen = [page.seen(), await reload(page, store)];
    if (seen.some(text => text !== expected)) wrong.push(`${steps.join('、')}：应该看到「${expected}」，看到「${seen[0]}」，再刷新「${seen[1]}」`);
  }
  assert.deepEqual(wrong.slice(0, 5), []);
});

test('没加载完就换账号，再刷新：清掉和换掉的稿不回来，没看过的稿还在', async () => {
  const saved = Object.fromEntries((await savedDraft()).items);
  for (const [opened, steps, account, expected] of [
    // 甲存着旧稿，人在乙清过稿了，换回甲不该再看到它。
    ['乙', '换到甲', '甲', ''],
    ['乙', '规则回来、换到甲', '甲', ''],
    ['乙', '开始导入、规则回来、没导成、换到甲', '甲', ''],
    ['乙', '开始导入、规则回来、换到甲', '甲', ''],
    ['甲', '规则回来、换到乙、清稿、换到甲', '甲', ''],
    ['甲', '规则回来、换到乙、清稿、换到甲、开始导入、没导成', '甲', ''],
    ['甲', '开始导入、导成、换到乙、清稿、换到甲', '甲', ''],
    // 旧稿让着正在导入的新稿：换账号先放回来再跟着走，刷新也还在。
    ['甲', '开始导入、规则回来、换到乙', '乙', '旧稿'],
    ['乙', '换到甲、开始导入、规则回来', '甲', '旧稿'],
  ]) {
    const store = memoryStorage(saved);
    const { page } = await play(store, opened, steps.split('、'));
    assert.equal(await reload(page, store, { account }), expected, `打开${opened}：${steps}`);
  }
});

test('从别的渠道带着新稿过来，没等排好就刷新：这边存着的旧稿不回来', async () => {
  const store = await savedDraft();
  const before = openPage(store);
  await before.open();
  // 带着稿过来的不放旧草稿，接上就直接排新稿。
  const page = before.remount({});
  page.start('新稿');
  assert.equal(await reload(page, store), '');
});

test('发了新版、旧稿要先问：导成新稿就不问了，没导成再问，没选就刷新下次还问', async () => {
  for (const [end, expected] of [['finish', '新稿'], ['fail', ASKING], ['cancel', ASKING]]) {
    const store = await savedDraft();
    const page = openPage(store, { build: 'two' });
    page.start('新稿');
    await page.open();
    assert.equal(page.seen(), '');
    page[end]();
    assert.equal(page.seen(), expected);
    assert.equal(await reload(page, store, { build: 'two' }), expected);
  }
});

test('换了编辑器要重新等规则，上一个编辑器等着的那次不算数', async () => {
  const store = await savedDraft();
  const loaded = openPage(store);
  await loaded.open();
  const [before, now] = [deferred(), deferred()];
  const left = loaded.remount({ rules: before.promise });
  const leaving = left.open();
  const page = left.remount({ rules: now.promise });
  const opening = page.open();
  page.start('新稿');
  before.resolve();
  await leaving;
  page.fail();
  assert.equal(page.seen(), '');
  now.resolve();
  await opening;
  assert.equal(page.seen(), '旧稿');
});
