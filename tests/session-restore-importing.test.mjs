// 页面刚打开、规则还没回来：旧草稿没放回来，人已经能贴字、清稿、换账号，也可能又刷新一次。
// 草稿模块管两头：空着离开时，还没放回来的草稿不删；已经贴好的字，旧草稿不盖上去。
// 这时传的文件和链接由编辑器排在旧草稿后面导，见 frontend/tests/draft-restore-importing.test.tsx。
import test from 'node:test';
import assert from 'node:assert/strict';

import { EDITOR_EVENTS } from '../public/js/events.js';
import * as drafts from '../public/js/session-restore.js';
import { deferred } from './helpers/async.mjs';
import { fakeWindow, memoryStorage } from './helpers/browser.mjs';

const ACCOUNTS = { 甲: 'ft-default', 乙: 'ft-series' };
const ASKING = '问要不要恢复旧稿';

// 编辑器接上草稿模块，html 是预览里的。
function mountEditor(window, { rules, html = '' }) {
  const fire = name => window.dispatchEvent(new Event(name));
  let asking = false;
  window._activeRuleReadyPromise = rules;
  drafts.connectSessionRestore({
    capture: () => ({ schema_version: 1, closure_state: {}, dom: { preview_visible: !!html, content_area_html: html } }),
    restore: snapshot => { html = snapshot.dom.content_area_html; return true; },
    showing: () => !!html,
    onNotice: notice => { asking = !!notice; },
  });
  drafts.bindChannelSwitcher();
  return {
    open: () => drafts.restoreCurrentChannel(),
    seen: () => [html, asking && ASKING].filter(Boolean).join('，还在'),
    start: () => fire(EDITOR_EVENTS.inputStarted),
    paste: text => { fire(EDITOR_EVENTS.inputStarted); html = text; },
    clear: () => { html = ''; fire(EDITOR_EVENTS.cleared); },
    // 换同渠道的账号，屏幕上的稿跟着过去。
    use: account => { window._activeRulePack = { id: ACCOUNTS[account] }; },
    remount: options => mountEditor(window, options),
    leave: () => fire('beforeunload'),
  };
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

// 甲账号有一份没排完的旧稿，每次取一份新的存储。
let saved;
async function savedDraft() {
  if (!saved) {
    const store = memoryStorage();
    assert.equal(await reload(openPage(store, { html: '旧稿' }), store), '旧稿');
    saved = Object.fromEntries(store.items);
  }
  return memoryStorage(saved);
}

// 打开页面就照着 steps 一步步做，规则到「规则回来」那步才回。
async function play(store, steps, options) {
  let page, rules, opening;
  const load = () => {
    rules = deferred();
    page = openPage(store, { ...options, rules: rules.promise });
    opening = page.open();
  };
  const arrive = () => { rules.resolve(); return opening; };
  const actions = {
    贴新稿: at => page.paste('新稿' + at),
    传文件没成: () => page.start(),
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

function* sequences(length, steps = [], waiting = true) {
  yield steps;
  if (steps.length === length) return;
  const then = (step, next) => sequences(length, [...steps, step], next);
  yield* then('贴新稿', waiting);
  yield* then('清稿', waiting);
  yield* then(waiting ? '规则回来' : '传文件没成', false);
  yield* then('刷新', true);
}

test('规则没回来就动手：最后看到的是最近那篇，清过就是空的，再刷新也一样。四步以内的走法全走一遍', async () => {
  const wrong = [];
  for (const steps of sequences(4)) {
    let expected = '旧稿';
    for (const [at, step] of steps.entries()) {
      if (step === '贴新稿') expected = '新稿' + at;
      if (step === '清稿') expected = '';
    }
    const store = await savedDraft();
    const { page, arrive } = await play(store, steps);
    await arrive();
    const seen = [page.seen(), await reload(page, store)];
    if (seen.some(text => text !== expected)) wrong.push(`${steps.join('、')}：应该看到「${expected}」，看到「${seen[0]}」，再刷新「${seen[1]}」`);
  }
  assert.deepEqual(wrong.slice(0, 5), []);
});

test('没加载完就换账号，再刷新：清掉和换掉的稿不回来', async () => {
  for (const [opened, steps, account, expected] of [
    // 甲存着旧稿，人在乙清过稿了，换回甲不该再看到它。
    ['乙', '换到甲', '甲', ''],
    ['乙', '规则回来、换到甲', '甲', ''],
    ['甲', '规则回来、换到乙、清稿、换到甲', '甲', ''],
    ['甲', '规则回来、换到乙、清稿、换到甲、传文件没成', '甲', ''],
    ['甲', '贴新稿、换到乙、清稿、换到甲', '甲', ''],
    ['甲', '规则回来、换到乙', '乙', '旧稿'],
  ]) {
    const store = await savedDraft();
    const { page } = await play(store, steps.split('、'), { account: opened });
    assert.equal(await reload(page, store, { account }), expected, `打开${opened}：${steps}`);
  }
});

test('从别的渠道带着新稿过来，没等排好就刷新：这边存着的旧稿不回来', async () => {
  const store = await savedDraft();
  const before = openPage(store);
  await before.open();
  // 带着稿过来的不放旧草稿，接上就直接排新稿。
  const page = before.remount({});
  page.start();
  assert.equal(await reload(page, store), '');
});

test('发了新版、旧稿要先问：没选就刷新，下次还问；贴了新稿或清掉就不问了', async () => {
  const build = 'two';
  for (const [opened, steps, now, next] of [
    ['甲', '规则回来', ASKING, ASKING],
    ['乙', '换到甲、规则回来', ASKING, ASKING],
    ['甲', '规则回来、传文件没成', '', ASKING],
    ['甲', '贴新稿、规则回来', '新稿0', '新稿0'],
    ['甲', '规则回来、贴新稿', '新稿1', '新稿1'],
    ['甲', '规则回来、清稿', '', ''],
  ]) {
    const store = await savedDraft();
    const { page } = await play(store, steps.split('、'), { account: opened, build });
    assert.deepEqual([page.seen(), await reload(page, store, { build })], [now, next], `打开${opened}：${steps}`);
  }
});

test('换了编辑器要重新等规则，上一个编辑器等着的那次不算数', async () => {
  const store = await savedDraft();
  const [before, now] = [deferred(), deferred()];
  const left = openPage(store, { rules: before.promise });
  const leaving = left.open();
  const page = left.remount({ rules: now.promise });
  const opening = page.open();
  before.resolve();
  await leaving;
  assert.equal(page.seen(), '');
  now.resolve();
  await opening;
  assert.equal(page.seen(), '旧稿');
});
