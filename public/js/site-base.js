// site-base.js — 页面挂在哪段路径下（BASE）：域名根上是 '/'，经 work.fbif.com/layout/ 打开是 '/layout/'。
// 唯一来源是 Go 发页面时按这次请求写进 <head> 的 <base href>（api/site_base.go）；页面里的相对地址（css/…、js/…）
// 浏览器都按它解析。没写的（不经 Go 的静态页、Node 里跑的测试和排版服务）按在根上算。
// 代码里拼站内地址一律 BASE + 'api/…'（同 feishu-login-guide 模板 web/fbif-user.ts 的 BASE），不写以 / 开头的站内路径
// （tests/site-base-paths.test.mjs 守着）。

export const BASE = readBase(globalThis.document);

export function readBase(documentRef) {
  const href = documentRef?.querySelector?.('base[href]')?.getAttribute('href') || '';
  return href.startsWith('/') && href.endsWith('/') ? href : '/';
}

// siteURL：规则、接口回来的站内地址是按站点根写的（/assets/…、/api/doc-cache/…，服务端和排版接口也这样认），
// 放进页面前换成挂在 BASE 下的地址；已经带 BASE 的和别的（https:、data:、blob:、空）原样回，换几次都一样。根上原样回。
export function siteURL(ref) {
  const value = String(ref ?? '');
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith(BASE)) return value;
  return BASE + value.slice(1);
}

// sitePath：反过来，页面上的一个地址（/ 开头的路径、本站完整网址）指向本站 BASE 下的话，回按站点根写的路径
// （/assets/x.png、/api/image-proxy?url=…），别的（外站、相对、data:、blob:）回 ''。判断「这是不是本站的图」只看它。
export function sitePath(src) {
  const value = String(src ?? '').trim();
  if (!/^(?:\/(?!\/)|https?:\/\/)/i.test(value)) return '';
  // 没有页面（Node）时只认按站点根写的，完整网址一律不算本站。
  const origin = globalThis.location?.origin || 'http://site.invalid';
  let url;
  try {
    url = new URL(value, origin + BASE);
  } catch {
    return '';
  }
  if (url.origin !== origin || !url.pathname.startsWith(BASE)) return '';
  return '/' + url.pathname.slice(BASE.length) + url.search;
}

// 构建号（?v=）只给内核文件防缓存，不留在页面地址里：拼回到这一页的地址、整理地址栏时都先去掉它，别的参数原样留着。
export function stripBuildVersionSearch(search) {
  const raw = String(search || '');
  const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  if (!params.has('v')) {
    return { changed: false, search: raw.startsWith('?') || raw === '' ? raw : `?${raw}` };
  }
  params.delete('v');
  const next = params.toString();
  return { changed: true, search: next ? `?${next}` : '' };
}
