import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

import {
  authFetch,
  ensureAuthenticatedSession,
  feishuGrantURL,
  loadCurrentUser,
  logoutSession,
  takeFeishuGrantResult,
  watchLoginOnReturn,
} from '../public/js/auth-session.js';

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function locationRef(search = '?v=bff485e&account=legacy', userAgent = 'Mozilla/5.0 Chrome/130') {
  const assigned = [];
  return {
    assigned,
    windowRef: {
      navigator: { userAgent },
      location: {
        pathname: '/mp/fbif',
        search,
        hash: '',
        assign(target) { assigned.push(target); },
      },
      history: {
        state: null,
        replaced: '',
        replaceState(_state, _title, url) { this.replaced = url; },
      },
    },
  };
}

const bodyRef = { body: { classList: { remove() {}, add() {} } } };

test('统一登录接管登录和回调，公开目录没有第二套登录页', () => {
  for (const file of ['login.html', 'auth-callback.html', 'js/login.js', 'css/auth-login.css']) {
    assert.equal(existsSync(new URL('../public/' + file, import.meta.url)), false, file);
  }
});

test('没登录时去统一登录，next 不带版本号', async () => {
  const { windowRef, assigned } = locationRef();
  const result = await ensureAuthenticatedSession({
    windowRef,
    documentRef: bodyRef,
    fetchImpl: async () => jsonResponse({ error: 'login_required', login_url: '/auth/login' }, 401),
  });
  assert.equal(result, null);
  assert.deepEqual(assigned, [`/auth/login?next=${encodeURIComponent('/mp/fbif?account=legacy')}`]);
});

test('飞书客户端里没登录直接走飞书登录，不用再点', async () => {
  const { windowRef, assigned } = locationRef('', 'Mozilla/5.0 Lark/7.30 Feishu');
  await ensureAuthenticatedSession({
    windowRef,
    documentRef: bodyRef,
    fetchImpl: async () => jsonResponse({ error: 'login_required' }, 401),
  });
  assert.deepEqual(assigned, [`/auth/feishu/fbif/login?next=${encodeURIComponent('/mp/fbif')}`]);
});

test('登录服务连不上不当没登录：不跳登录页，报错', async () => {
  const { windowRef, assigned } = locationRef();
  await assert.rejects(ensureAuthenticatedSession({
    windowRef,
    documentRef: bodyRef,
    fetchImpl: async () => jsonResponse({ error: 'login_service_unavailable' }, 503),
  }));
  assert.deepEqual(assigned, []);
});

test('loadCurrentUser 只带同源 cookie、不带令牌，读 /api/auth/me', async () => {
  let requested;
  const user = { id: 'FJY632B9P3E:on_test', name: '张三', auth_mode: 'feishu', feishu: 'ok', capabilities: { feishu_documents: true } };
  const result = await loadCurrentUser({
    fetchImpl: async (url, options) => {
      requested = { url, options };
      return jsonResponse({ user });
    },
  });
  assert.equal(requested.url, '/api/auth/me');
  assert.equal(requested.options.credentials, 'same-origin');
  assert.equal(requested.options.headers, undefined);
  assert.deepEqual(result, user);
});

function memoryStorage() {
  const items = new Map();
  return {
    getItem: key => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
  };
}

const notGranted = { id: 'FJY632B9P3E:on_test', name: '张三', auth_mode: 'feishu', feishu: 'required', capabilities: { feishu_documents: true } };

test('飞书登录了还没授权云文档：一打开就去授权，回到当前页面；同一个标签页 10 分钟内只自动跳一次', async () => {
  const { windowRef, assigned } = locationRef();
  windowRef.sessionStorage = memoryStorage();
  const open = () => ensureAuthenticatedSession({ windowRef, documentRef: bodyRef, fetchImpl: async () => jsonResponse({ user: notGranted }) });
  assert.equal(await open(), null);
  assert.deepEqual(assigned, [`/auth/feishu-grant?next=${encodeURIComponent('/mp/fbif?account=legacy')}`]);
  assert.deepEqual(await open(), notGranted);
  assert.equal(assigned.length, 1);
});

test('不自动去授权：刚从授权页回来没授权成、记不下跳过没有、已授权、账号密码登录', async () => {
  const cases = [
    ['?feishu_grant=denied', notGranted, memoryStorage()],
    ['', notGranted, undefined],
    ['', { ...notGranted, feishu: 'ok' }, memoryStorage()],
    ['', { ...notGranted, auth_mode: 'password', feishu: 'none', capabilities: { feishu_documents: false } }, memoryStorage()],
  ];
  for (const [search, user, storage] of cases) {
    const { windowRef, assigned } = locationRef(search);
    windowRef.sessionStorage = storage;
    assert.deepEqual(await ensureAuthenticatedSession({ windowRef, documentRef: bodyRef, fetchImpl: async () => jsonResponse({ user }) }), user);
    assert.deepEqual(assigned, []);
  }
});

test('授权飞书地址带回当前页面', () => {
  const { windowRef } = locationRef('?v=abc&account=foodtalks-mp&feishu_grant=denied');
  assert.equal(feishuGrantURL(windowRef), `/auth/feishu-grant?next=${encodeURIComponent('/mp/fbif?account=foodtalks-mp')}`);
});

test('从飞书授权页回来没授权成：读出原因，地址上的结果去掉', () => {
  const { windowRef } = locationRef('?account=fbif&feishu_grant=mismatch');
  assert.match(takeFeishuGrantResult(windowRef), /不是同一个人/);
  assert.equal(windowRef.history.replaced, '/mp/fbif?account=fbif');
});

test('地址上没有授权结果时什么都不读、不改地址', () => {
  const { windowRef } = locationRef('?account=fbif');
  assert.equal(takeFeishuGrantResult(windowRef), '');
  assert.equal(windowRef.history.replaced, '');
});

// 回归：新界面点退出登录后页面纹丝不动（真用检查 2026-12-10）；旧界面退完去登录页。
test('退出登录走统一登录的退出，退完去登录页、登回来回到当前页；登录中心连不上也照样去', async () => {
  const calls = [];
  const { windowRef, assigned } = locationRef('?account=fbif', 'Mozilla/5.0 Lark/7.0');
  await logoutSession({
    windowRef,
    fetchImpl: async (url, options) => {
      calls.push([url, options.method, options.credentials]);
      return new Response(null, { status: 204 });
    },
  });
  assert.deepEqual(calls, [['/auth/feishu/logout', 'POST', 'same-origin']]);
  assert.deepEqual(assigned, ['/auth/login?next=%2Fmp%2Ffbif%3Faccount%3Dfbif']);
  await logoutSession({ windowRef, fetchImpl: async () => { throw new TypeError('offline'); } });
  assert.equal(assigned.length, 2);
});

// 切回标签页：造一个带事件的 document / window，手动触发 visibilitychange。
async function returnToTab(status) {
  const { windowRef, assigned } = locationRef();
  const handlers = {};
  const documentRef = {
    visibilityState: 'visible',
    addEventListener(name, fn) { handlers[name] = fn; },
    removeEventListener() {},
  };
  windowRef.addEventListener = (name, fn) => { handlers[name] = fn; };
  windowRef.removeEventListener = () => {};
  let calls = 0;
  const urls = [];
  watchLoginOnReturn({
    windowRef,
    documentRef,
    fetchImpl: async (url) => { calls += 1; urls.push(url); return jsonResponse({}, status); },
  });
  handlers.visibilitychange();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { assigned, urls, get calls() { return calls; }, handlers };
}

test('切回标签页：问登录中心的 /api/me（顺带续上登录），401 去登录', async () => {
  const { assigned, calls, urls } = await returnToTab(401);
  assert.equal(calls, 1);
  assert.deepEqual(urls, ['/api/me']);
  assert.deepEqual(assigned, [`/auth/login?next=${encodeURIComponent('/mp/fbif?account=legacy')}`]);
});

test('切回标签页：200 不跳', async () => {
  const { assigned, calls } = await returnToTab(200);
  assert.equal(calls, 1);
  assert.deepEqual(assigned, []);
});

test('切回标签页：503 不跳', async () => {
  const { assigned } = await returnToTab(503);
  assert.deepEqual(assigned, []);
});

test('pageshow 只有从缓存还原才查', async () => {
  const tab = await returnToTab(200);
  const { handlers } = tab;
  handlers.pageshow({ persisted: false });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(tab.calls, 1);
  handlers.pageshow({ persisted: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(tab.calls, 2);
});

test('接口回 401（登录过期、别处退出）：去登录、回到这一页，调用方不往下走', async () => {
  const { windowRef, assigned } = locationRef();
  let settled = false;
  authFetch('/api/rules/presets', {}, { windowRef, fetchImpl: async () => jsonResponse({ error: 'login_required' }, 401) })
    .then(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(settled, false);
  assert.deepEqual(assigned, [`/auth/login?next=${encodeURIComponent('/mp/fbif?account=legacy')}`]);
});

test('接口回 403、200 照常交给调用方，不去登录', async () => {
  const { windowRef, assigned } = locationRef();
  for (const status of [200, 403, 503]) {
    const response = await authFetch('/api/x', {}, { windowRef, fetchImpl: async () => jsonResponse({}, status) });
    assert.equal(response.status, status);
  }
  assert.deepEqual(assigned, []);
});
