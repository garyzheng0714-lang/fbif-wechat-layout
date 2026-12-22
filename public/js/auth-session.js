// 登录由入口统一拦截（2026-11-20 起）：入口（nginx）每个请求先问 FBIF 登录中心，没登录的页面由中心跳去登录、接口回 401；
// /auth/*、/api/me 入口直接转给登录中心。本项目没有登录页、不存令牌，这里只管页面开着以后（照 feishu-login-guide 模板
// web/fbif-user.ts，写成 JS 放在内核，新旧界面同一份，和项目自己的「我是谁」/api/auth/me 合在这一处）：
// - 调接口都走 authFetch：401（登录过期、在别处退出、离职被停）就去登录，登完回到这一页。
// - 标签页切回来问一次登录中心的 /api/me（顺带续上登录），401 就去登录。
// 飞书登录了还没授权云文档的，接着自动去授权（autoGrantFeishu）。
// 挂在 work.fbif.com/layout/ 下时登录中心的路径也在这段路径下（/layout/auth/login、/layout/api/me）：都拿 BASE 拼（同模板）。

const assetQuery = new URL(import.meta.url).search;
const { BASE } = await import('./site-base.js' + assetQuery);

// authFetch 调本项目接口都走它（模板的 api()）：401 时去登录，不往下走（返回的 Promise 不再落定）。
export async function authFetch(input, init = {}, {
  fetchImpl = globalThis.fetch,
  windowRef = globalThis.window,
} = {}) {
  const response = await fetchImpl(input, {
    ...init,
    credentials: 'same-origin',
  });
  if (response.status === 401 && windowRef?.location) {
    navigate(windowRef, loginURL(windowRef));
    return new Promise(() => {});
  }
  return response;
}

// loadCurrentUser 读本项目的「我是谁」（角色、能力、飞书授权状态）；没登录回 null，由调用方去登录。
export async function loadCurrentUser({
  fetchImpl = globalThis.fetch,
} = {}) {
  const response = await fetchImpl(BASE + 'api/auth/me', { method: 'GET', cache: 'no-store', credentials: 'same-origin' });
  if (response.status === 401) return null;
  if (!response.ok) {
    throw new Error('账号服务暂不可用');
  }
  const payload = await response.json();
  return payload.user || null;
}

function currentReturnTo(windowRef) {
  const location = windowRef?.location;
  if (!location) return BASE + 'mp/fbif';
  const params = new URLSearchParams(location.search || '');
  params.delete('v');
  params.delete('feishu_grant');
  const search = params.toString();
  return `${location.pathname || BASE + 'mp/fbif'}${search ? `?${search}` : ''}${location.hash || ''}`;
}

function inFeishu(windowRef) {
  return /Lark|Feishu/i.test(String(windowRef?.navigator?.userAgent || ''));
}

// loginURL 是没登录时去的地方（都由登录中心处理）：浏览器里去登录页（账号密码、飞书都在那页），飞书客户端里直接走飞书免登、不用点。
export function loginURL(windowRef = globalThis.window) {
  const start = BASE + (inFeishu(windowRef) ? 'auth/feishu/fbif/login' : 'auth/login');
  return `${start}?next=${encodeURIComponent(currentReturnTo(windowRef))}`;
}

// feishuGrantURL 是授权飞书的地址：授权一次，之后服务端替他续，回到当前页面。
export function feishuGrantURL(windowRef = globalThis.window) {
  return `${BASE}auth/feishu-grant?next=${encodeURIComponent(currentReturnTo(windowRef))}`;
}

const FEISHU_GRANT_RESULTS = {
  denied: '飞书授权没完成：你没有同意授权',
  failed: '飞书授权没成功，请稍后再试',
  mismatch: '授权的飞书账号和登录的不是同一个人，请用自己的飞书账号授权',
  unavailable: '这个账号授权不了飞书',
};

// takeFeishuGrantResult 读授权回来时地址上的 feishu_grant=（没成功的那几种），读到就从地址上去掉，返回要提示的话。
export function takeFeishuGrantResult(windowRef = globalThis.window) {
  const location = windowRef?.location;
  if (!location) return '';
  const params = new URLSearchParams(location.search || '');
  const result = params.get('feishu_grant');
  if (!result) return '';
  params.delete('feishu_grant');
  const search = params.toString();
  windowRef.history?.replaceState?.(windowRef.history.state, '', `${location.pathname}${search ? `?${search}` : ''}${location.hash || ''}`);
  return FEISHU_GRANT_RESULTS[result] || '';
}

function navigate(windowRef, target) {
  if (windowRef?.location?.assign) {
    windowRef.location.assign(target);
  } else if (windowRef?.location) {
    windowRef.location.href = target;
  }
}

const AUTO_GRANT_KEY = 'fbif_feishu_grant_auto_at';
const AUTO_GRANT_QUIET_MS = 10 * 60 * 1000;

// autoGrantFeishu：飞书登录的人默认授权云文档（2026-11-11 用户：「飞书云文档授权应该是默认授权的」）——还没授权就直接去授权页，
// 飞书客户端里不用点，浏览器里飞书问一次同不同意，之后服务端替他续。刚从授权页回来没授权成（地址上带 feishu_grant=）不再跳、
// 菜单里写原因；同一个标签页 10 分钟内只自动跳一次，记不下来就不跳，免得来回跳。
function autoGrantFeishu(windowRef, user) {
  if (user.auth_mode !== 'feishu' || user.feishu !== 'required' || !user.capabilities?.feishu_documents) return false;
  if (new URLSearchParams(windowRef?.location?.search || '').has('feishu_grant')) return false;
  try {
    const store = windowRef.sessionStorage;
    const now = Date.now();
    if (now - Number(store.getItem(AUTO_GRANT_KEY) || 0) < AUTO_GRANT_QUIET_MS) return false;
    store.setItem(AUTO_GRANT_KEY, String(now));
  } catch {
    return false;
  }
  navigate(windowRef, feishuGrantURL(windowRef));
  return true;
}

// 已打开的标签页切回来时问一次登录中心的 /api/me（入口直接转给中心，顺带续上登录）：别处退出后，这里不用等用户点什么才发现。
// 只在 visibilitychange（变可见）和 pageshow（整页从缓存还原）时各问一次，不轮询；
// 只有 401 才跳登录，断网、超时、5xx 都当没发生；上一次还没回来就不再发。返回卸载函数。
export function watchLoginOnReturn({
  windowRef = globalThis.window,
  documentRef = globalThis.document,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!documentRef?.addEventListener || !windowRef?.addEventListener) return () => {};
  let inflight = false;
  const check = async () => {
    if (inflight) return;
    inflight = true;
    try {
      const response = await fetchImpl(BASE + 'api/me', { method: 'GET', cache: 'no-store', credentials: 'same-origin' });
      if (response.status === 401) navigate(windowRef, loginURL(windowRef));
    } catch {
      // 断网、超时：不能当没登录
    } finally {
      inflight = false;
    }
  };
  const onVisible = () => {
    if (documentRef.visibilityState === 'visible') check();
  };
  const onPageShow = (event) => {
    if (event?.persisted) check();
  };
  documentRef.addEventListener('visibilitychange', onVisible);
  windowRef.addEventListener('pageshow', onPageShow);
  return () => {
    documentRef.removeEventListener('visibilitychange', onVisible);
    windowRef.removeEventListener('pageshow', onPageShow);
  };
}

let stopWatching = null;

export async function ensureAuthenticatedSession({
  windowRef = globalThis.window,
  documentRef = globalThis.document,
  fetchImpl = globalThis.fetch,
} = {}) {
  const user = await loadCurrentUser({ fetchImpl });
  if (!user) {
    navigate(windowRef, loginURL(windowRef));
    return null;
  }
  if (autoGrantFeishu(windowRef, user)) return null;
  stopWatching ??= watchLoginOnReturn({ windowRef, documentRef, fetchImpl });
  return user;
}

// logoutSession 退出（登录中心处理）：这个浏览器里经飞书登的，别的项目也一起退出。
// 退完（登录中心连不上也一样）去登录页，登回来回到当前页面；去普通登录页，不走飞书免登，免得一退又自动登回来。
export async function logoutSession({
  fetchImpl = globalThis.fetch,
  windowRef = globalThis.window,
} = {}) {
  await fetchImpl(BASE + 'auth/feishu/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => undefined);
  windowRef?.location?.assign(`${BASE}auth/login?next=${encodeURIComponent(currentReturnTo(windowRef))}`);
}
