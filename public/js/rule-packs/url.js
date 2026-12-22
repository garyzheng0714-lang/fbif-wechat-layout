// rule-packs/url.js — 渠道路径解析，地址栏路由只经这里。
// 渠道路径形如 <BASE>mp/<packId> 或 <BASE>ft/<packId>（BASE 见 ../site-base.js：根上是 /，挂在 /layout/ 下就带上它）。

const assetQuery = new URL(import.meta.url).search;
const { BASE } = await import('../site-base.js' + assetQuery);

const KNOWN_CHANNELS = Object.freeze(new Set(['mp', 'ft']));

export function parsePath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith(BASE)) return null;
  const segments = pathname.slice(BASE.length).split('/').filter(Boolean);
  if (segments.length === 0) return null;
  const channel = segments[0];
  if (!KNOWN_CHANNELS.has(channel)) return null;
  const packId = segments[1] && segments[1].length > 0 ? decodeURIComponent(segments[1]) : null;
  return { channel, packId };
}

export function buildPath(channel, packId) {
  if (!KNOWN_CHANNELS.has(channel)) {
    throw new Error(`buildPath: unknown channel "${channel}"; expected one of ${[...KNOWN_CHANNELS].join(', ')}`);
  }
  if (!packId || typeof packId !== 'string') {
    throw new Error(`buildPath: packId is required, got ${JSON.stringify(packId)}`);
  }
  return `${BASE}${channel}/${encodeURIComponent(packId)}`;
}

export const CHANNELS = Object.freeze([...KNOWN_CHANNELS]);
