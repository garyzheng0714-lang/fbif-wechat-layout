import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const moduleURL = new URL('../public/js/session-restore.js', import.meta.url).href;
const routeURL = 'data:text/javascript,' + encodeURIComponent(
  'export const parsePath = path => ({ channel: path.slice(1) });'
);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === moduleURL && specifier === './rule-packs/url.js') {
      return { shortCircuit: true, url: routeURL };
    }
    return nextResolve(specifier, context);
  },
});
const drafts = await import(moduleURL).finally(() => hooks.deregister());

async function pending(t, { pretty = false } = {}) {
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
    removeItem: key => entries.delete(key),
  };
  const location = { pathname: '/ft', search: '' };
  const win = {
    location, sessionStorage: storage, _activeRulePack: { id: 'alpha' },
    _activeConfig: { preset: { id: 'fixture', version: 1 } },
  };
  for (const [key, value] of Object.entries({ window: win, location, sessionStorage: storage })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  let now = Date.UTC(2025, 3, 1);
  t.mock.method(Date, 'now', () => now);
  const snapshot = {
    schema_version: 1, timestamp: now, closure_state: { article_copy: '正文' },
    dom: { preview_visible: true, content_area_html: '<p>正文</p>' },
  };
  const calls = [];
  const notices = [];
  drafts.connectSessionRestore({
    capture: () => snapshot,
    restore: value => { calls.push(value); return true; },
    rerender: async opts => { calls.push(opts); },
    onNotice: notice => notices.push(notice),
  });
  t.after(() => drafts.connectSessionRestore());
  assert.equal(drafts.captureChannel('ft'), true);
  const draftKey = [...entries.keys()].find(k => JSON.parse(entries.get(k))?.editor_snapshot);
  const indexKey = [...entries.keys()].find(k => k !== draftKey && JSON.parse(entries.get(k))?.document_id);
  assert.ok(draftKey && indexKey);
  const envelope = JSON.parse(entries.get(draftKey));
  if (pretty) entries.set(draftKey, JSON.stringify(envelope, null, 2));
  win._activeConfig.preset.version = 2;
  assert.equal(await drafts.restoreCurrentChannel(), false);
  assert.equal(notices.length, 1);
  assert.ok(notices[0]?.mismatches?.length);
  assert.deepEqual(calls, []);
  return {
    win, location, entries, storage, indexKey, draftKey, envelope, snapshot, notices, calls,
    nearExpiry(delta) { now = Date.parse(envelope.expires_at) + delta; },
  };
}

async function rejected(state) {
  const before = [...state.entries];
  assert.equal(await drafts.restorePending(true), false);
  assert.deepEqual(state.calls, []);
  assert.equal(state.notices.length, 2);
  assert.equal(state.notices[1], null);
  assert.deepEqual([...state.entries], before);
  assert.equal(await drafts.restorePending(), false);
  assert.equal(state.notices.length, 2);
}

test('换号后不读新账号存储，切回也不能再次确认', async t => {
  const s = await pending(t);
  s.win._activeRulePack.id = 'beta';
  const read = t.mock.method(s.storage, 'getItem');
  await rejected(s);
  assert.equal(read.mock.callCount(), 0);
  s.win._activeRulePack.id = 'alpha';
  assert.equal(await drafts.restorePending(), false);
  assert.deepEqual(s.calls, []);
});

test('同账号换渠道后拒绝恢复', async t => {
  const s = await pending(t);
  s.location.pathname = '/mp';
  await rejected(s);
});

test('索引已指向新文档时不触碰存储', async t => {
  const s = await pending(t);
  s.entries.set(s.indexKey, JSON.stringify({ document_id: 'other' }));
  await rejected(s);
});

test('同一文档重存，内容指纹不变也不能恢复旧快照', async t => {
  const s = await pending(t);
  s.envelope.editor_snapshot.host_state = { changed: true };
  s.entries.set(s.draftKey, JSON.stringify(s.envelope));
  await rejected(s);
});

test('挂起后只剩索引，不能恢复内存中的旧稿', async t => {
  const s = await pending(t);
  s.entries.delete(s.draftKey);
  await rejected(s);
});

test('挂起期间失去存储访问权时撤掉通知', async t => {
  const s = await pending(t);
  s.storage.getItem = () => { throw new Error('storage unavailable'); };
  await rejected(s);
});

test('读取快照时恰好到期也不恢复', async t => {
  const s = await pending(t);
  s.nearExpiry(-1);
  const read = s.storage.getItem;
  s.storage.getItem = key => {
    if (key === s.draftKey) s.nearExpiry(0);
    return read(key);
  };
  await rejected(s);
});

test('到期前按当前规则确认一次，只重排一次', async t => {
  const s = await pending(t);
  s.nearExpiry(-1);
  assert.equal(await drafts.restorePending(true), true);
  assert.equal(await drafts.restorePending(true), false);
  assert.deepEqual(s.calls, [s.snapshot, { __detailedOutcome: true }]);
  assert.equal(s.notices.at(-1), null);
});

test('初检时带缩进、确认时未变的有效快照仍可按原样恢复', async t => {
  const s = await pending(t, { pretty: true });
  assert.equal(await drafts.restorePending(false), true);
  assert.deepEqual(s.calls, [s.snapshot]);
  assert.equal(s.notices.at(-1), null);
});
