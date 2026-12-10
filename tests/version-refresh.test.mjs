import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  createVersionRefreshController,
  decideVersionRefresh,
  stripBuildVersionFromLocation,
  stripBuildVersionSearch,
} from '../public/js/version-refresh.js';

test('build version is stripped from page search without dropping other params', () => {
  assert.deepEqual(stripBuildVersionSearch(''), { changed: false, search: '' });
  assert.deepEqual(stripBuildVersionSearch('?account=fbif'), { changed: false, search: '?account=fbif' });
  assert.deepEqual(stripBuildVersionSearch('?v=bff485e'), { changed: true, search: '' });
  assert.deepEqual(stripBuildVersionSearch('?v=bff485e&account=legacy'), { changed: true, search: '?account=legacy' });
  assert.deepEqual(stripBuildVersionSearch('?account=legacy&v=bff485e'), { changed: true, search: '?account=legacy' });
});

test('page location drops the build version stamp for bookmarks', () => {
  const calls = [];
  const locationRef = {
    pathname: '/mp/fbif',
    search: '?v=bff485e863bfd353b13359b04e17e77db0cd5ed3',
    hash: '',
  };
  const historyRef = {
    replaceState(_state, _title, url) { calls.push(url); },
  };
  assert.equal(stripBuildVersionFromLocation({ locationRef, historyRef }), true);
  assert.deepEqual(calls, ['/mp/fbif']);
  locationRef.search = '';
  assert.equal(stripBuildVersionFromLocation({ locationRef, historyRef }), false);
  assert.deepEqual(calls, ['/mp/fbif']);
});

test('version refresh policy reloads only clean editors', () => {
  assert.equal(decideVersionRefresh({ currentBuildId: 'a', latestBuildId: 'a', isDevBuild: false, hasUnsavedWork: true }), 'none');
  assert.equal(decideVersionRefresh({ currentBuildId: 'a', latestBuildId: 'b', isDevBuild: false, hasUnsavedWork: false }), 'reload');
  assert.equal(decideVersionRefresh({ currentBuildId: 'a', latestBuildId: 'b', isDevBuild: false, hasUnsavedWork: true }), 'prompt');
  assert.equal(decideVersionRefresh({ currentBuildId: 'a', latestBuildId: 'b', isDevBuild: true, hasUnsavedWork: false }), 'none');
});

test('dirty editor gets a user-controlled update prompt and persists before refresh', async () => {
  const events = [];
  let refreshAction;
  const controller = createVersionRefreshController({
    currentBuildId: 'old',
    isDevBuild: false,
    loadVersionInfo: async () => ({ build: 'new' }),
    hasUnsavedWork: () => true,
    onUpdate(action) { events.push('prompt'); refreshAction = action; },
    persistDraft() { events.push('persist'); },
    reload() { events.push('reload'); },
    win: {},
    doc: {},
  });

  assert.equal(await controller.checkNow(), 'prompt');
  assert.deepEqual(events, ['prompt']);
  refreshAction();
  assert.deepEqual(events, ['prompt', 'persist', 'reload']);
});

test('clean editor reloads automatically without showing a prompt', async () => {
  const events = [];
  const controller = createVersionRefreshController({
    currentBuildId: 'old',
    isDevBuild: false,
    loadVersionInfo: async () => ({ build: 'new' }),
    hasUnsavedWork: () => false,
    onUpdate() { events.push('prompt'); },
    persistDraft() { events.push('persist'); },
    reload() { events.push('reload'); },
    win: {},
    doc: {},
  });

  assert.equal(await controller.checkNow(), 'reload');
  assert.deepEqual(events, ['persist', 'reload']);
});

test('older overlapping version check cannot override the latest intent', async () => {
  const resolvers = [];
  const events = [];
  const controller = createVersionRefreshController({
    currentBuildId: 'old',
    isDevBuild: false,
    loadVersionInfo: () => new Promise(resolve => resolvers.push(resolve)),
    hasUnsavedWork: () => false,
    onUpdate() { events.push('prompt'); },
    persistDraft() { events.push('persist'); },
    reload() { events.push('reload'); },
    win: {},
    doc: {},
  });

  const first = controller.checkNow();
  const second = controller.checkNow();
  resolvers[1]({ build: 'old' });
  assert.equal(await second, 'none');
  resolvers[0]({ build: 'new' });
  assert.equal(await first, 'stale');
  assert.deepEqual(events, []);
});

test('只在切回标签页、拿到焦点、从往返缓存回来时问版本号，不定时轮询', () => {
  const listeners = [];
  const target = { addEventListener(name) { listeners.push(name); }, removeEventListener() {}, setInterval() { listeners.push('interval'); } };
  createVersionRefreshController({
    currentBuildId: 'a',
    isDevBuild: false,
    loadVersionInfo: async () => ({ build: 'a' }),
    hasUnsavedWork: () => false,
    onUpdate() {},
    win: target,
    doc: target,
  }).start();
  assert.deepEqual(listeners.sort(), ['focus', 'pageshow', 'visibilitychange']);
});

test('本地开发模式给新加载的排版内核使用新的构建号', async () => {
  const source = await readFile(new URL('../frontend/src/lib/kernel.ts', import.meta.url), 'utf8');
  assert.match(source, /rawBuildId === 'dev'/);
  assert.match(source, /buildId: isDev \? `dev-\$\{Date\.now\(\)\}` : rawBuildId/);
  // 内核地址只在 kernelURL 一处拼：带上这次的构建号
  assert.match(source, /`\$\{path\}\?v=\$\{encodeURIComponent\(buildId\)\}`, document\.baseURI/);
  assert.match(source, /export async function kernel<T>[\s\S]*?kernelURL\(`js\/\$\{path\}`, buildId\)/);
});
