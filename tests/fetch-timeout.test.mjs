// fetch-timeout 验证「网络卡死不让 UI 永久转圈」这一意图：
// 超时必须主动 abort 并抛出可读中文提示，成功/普通错误必须原样透传，
// 否则上层无法据此恢复按钮、给提示或回退本地缓存。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { fetchWithTimeout } from '../public/js/fetch-timeout.js';
import { fetchMoreArticleMetaCached } from '../public/js/more-articles-meta.js';

test('成功响应原样透传（不被超时包装干扰）', async () => {
  const resp = await fetchWithTimeout('/x', { method: 'POST' }, {
    fetchImpl: async (url, opts) => ({ ok: true, url, hasSignal: !!opts.signal }),
  });
  assert.equal(resp.ok, true);
  assert.equal(resp.url, '/x');
  assert.equal(resp.hasSignal, true, '应注入 AbortSignal 供超时打断');
});

test('超时必须 abort 底层请求并抛出中文提示', async () => {
  let aborted = false;
  const fetchImpl = (_url, opts) => new Promise((_resolve, reject) => {
    opts.signal.addEventListener('abort', () => {
      aborted = true;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  });
  await assert.rejects(
    fetchWithTimeout('/x', {}, { fetchImpl, timeoutMs: 10, timeoutMessage: '抓取超时，请检查网络后重试' }),
    /抓取超时/,
  );
  assert.equal(aborted, true, '超时应触发 AbortController.abort()');
});

async function checkDeadline(t, ms, start) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals = [];
  const request = t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_resolve, reject) => {
    signals.push(signal);
    signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
  }));
  const pending = start();
  await setImmediate();
  assert.equal(signals.length, 1);
  t.mock.timers.tick(ms - 1);
  await setImmediate();
  assert.equal(signals[0].aborted, false, '到期前不能取消');
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(signals[0].aborted, true, '到期必须取消');
  await pending;
  return request;
}

test('默认超时在 20000 毫秒触发', async t => {
  await checkDeadline(t, 20000, () => assert.rejects(fetchWithTimeout('/x'), /请求超时/));
});

test('同一文章共用请求，15000 毫秒超时后允许重试', async t => {
  const url = 'https://mp.weixin.qq.com/s/timeout-retry';
  const request = await checkDeadline(t, 15000, () => Promise.all(
    [url, ' ' + url + ' '].map(link => assert.rejects(fetchMoreArticleMetaCached(link), /获取文章信息超时/)),
  ));
  request.mock.mockImplementation(async () => ({ ok: true, json: async () => ({ title: '重试成功' }) }));
  assert.equal((await fetchMoreArticleMetaCached(url)).title, '重试成功');
  assert.equal(request.mock.callCount(), 2);
});

test('非超时错误原样冒泡（不被误判成超时）', async () => {
  const fetchImpl = async () => { throw new Error('boom-network'); };
  await assert.rejects(fetchWithTimeout('/x', {}, { fetchImpl }), /boom-network/);
});
