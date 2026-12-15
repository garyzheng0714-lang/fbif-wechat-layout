// 浏览器那几样的假货（存储、网页窗口、接口回包），全仓一份。

// localStorage / sessionStorage：items 是底下那张表，测试可以直接看。
export function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: key => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => { items.set(key, String(value)); },
    removeItem: key => { items.delete(key); },
    clear: () => { items.clear(); },
    key: index => [...items.keys()][index] ?? null,
    get length() { return items.size; },
  };
}

// 一个网页窗口：地址、history.replaceState（记在 replaced 上）、事件收发。
export function fakeWindow(href = 'https://layout.test/mp/fbif') {
  const events = new EventTarget();
  const location = {};
  const go = next => {
    const url = new URL(next, location.href || href);
    Object.assign(location, { href: url.href, pathname: url.pathname, search: url.search, hash: url.hash });
  };
  go(href);
  const win = {
    location,
    history: {
      state: { keep: true },
      replaceState(state, _title, url) {
        win.replaced = { state, url };
        go(url);
      },
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  };
  return win;
}

export function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}
