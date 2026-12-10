// 载体胶囊（文章 / 贴图，2026-10-27 用户裁定）：只在公众号编辑器，排在账号旁边；
// 文章 = 账号自己的模板，贴图 = templates/sticker.js；偏好存 localStorage，切账号、刷新都保留。

import test from 'node:test';
import assert from 'node:assert/strict';
import { createCarrier, readStoredCarrier, CARRIER_OPTIONS, CARRIER_STORAGE_KEY } from '../public/js/carrier.js';

function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: key => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('默认是文章；记住上次选的载体，存的值不认识就回到文章', () => {
  assert.equal(readStoredCarrier(memoryStorage()), 'article');
  assert.equal(readStoredCarrier(memoryStorage({ [CARRIER_STORAGE_KEY]: 'sticker' })), 'sticker');
  assert.equal(readStoredCarrier(memoryStorage({ [CARRIER_STORAGE_KEY]: 'video' })), 'article');
  assert.equal(readStoredCarrier(null), 'article');

  const restored = createCarrier({ storage: memoryStorage({ [CARRIER_STORAGE_KEY]: 'sticker' }) });
  assert.equal(restored.value, 'sticker');
  assert.equal(restored.templateFor('fbif'), 'sticker', '贴图与账号无关，固定用贴图模板');
  assert.equal(restored.templateFor('foodtalks-series'), 'sticker');

  const fresh = createCarrier({ storage: memoryStorage() });
  assert.equal(fresh.templateFor('fbif'), 'fbif', '文章用账号自己的模板');
  assert.equal(fresh.templateFor('foodtalks-series'), 'foodtalks-series');
});

test('载体是二选一：文章、贴图两项；选了立刻显示、存下来，换一次重排一次，点已选的不重排', async () => {
  assert.deepEqual(CARRIER_OPTIONS, [
    { value: 'article', label: '文章' },
    { value: 'sticker', label: '贴图' },
  ]);
  const storage = memoryStorage();
  const changes = [];
  const shown = [];
  const carrier = createCarrier({
    storage,
    onChange: async () => { changes.push(carrier.value); return true; },
    onValue: value => shown.push(value),
  });
  assert.equal(carrier.value, 'article');

  const switching = carrier.select('sticker');
  assert.deepEqual(shown, ['sticker'], '点下去立刻显示选中，不等重排');
  assert.equal(storage.getItem(CARRIER_STORAGE_KEY), 'sticker');
  assert.equal(await switching, 'committed');
  assert.deepEqual(changes, ['sticker']);

  assert.equal(await carrier.select('sticker'), 'noop');
  assert.equal(await carrier.select('video'), 'noop', '不认识的载体不切');
  assert.deepEqual(changes, ['sticker'], '点已选中的那项不重排');
  assert.deepEqual(shown, ['sticker']);
});

test('过期的切换不提交：快速 文章→贴图→文章，只有最后一次算数', async () => {
  const storage = memoryStorage();
  const pending = [];
  const carrier = createCarrier({
    storage,
    onChange: ({ stale }) => {
      const task = deferred();
      pending.push({ task, stale, target: carrier.value });
      return task.promise;
    },
  });

  const toSticker = carrier.select('sticker');
  const backToArticle = carrier.select('article');
  assert.equal(pending[0].stale(), true, '第一次切换在第二次开始时就过期了');
  assert.equal(pending[1].stale(), false);
  pending[1].task.resolve(true);
  pending[0].task.resolve(true);
  assert.equal(await toSticker, 'superseded');
  assert.equal(await backToArticle, 'committed');
  assert.equal(carrier.value, 'article');
  assert.equal(storage.getItem(CARRIER_STORAGE_KEY), 'article');
});

test('切换失败回到原载体，存的值也回去', async () => {
  const storage = memoryStorage();
  const shown = [];
  const carrier = createCarrier({
    storage,
    onChange: async () => { throw new Error('模板加载失败'); },
    onValue: value => shown.push(value),
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await carrier.select('sticker'), 'failed');
  } finally {
    console.warn = warn;
  }
  assert.equal(carrier.value, 'article');
  assert.equal(storage.getItem(CARRIER_STORAGE_KEY), 'article');
  assert.deepEqual(shown, ['sticker', 'article'], '先乐观切过去，失败再显示回原载体');
});

test('重排返回 false 也算没切成：回到原载体', async () => {
  const storage = memoryStorage({ [CARRIER_STORAGE_KEY]: 'sticker' });
  const carrier = createCarrier({ storage, onChange: async () => false });
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await carrier.select('article'), 'failed');
  } finally {
    console.warn = warn;
  }
  assert.equal(carrier.value, 'sticker');
  assert.equal(storage.getItem(CARRIER_STORAGE_KEY), 'sticker');
});
