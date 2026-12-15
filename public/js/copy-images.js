// copy-images.js — 复制层里的图：认图床、把站内图读成图片数据、按整值换图片地址。
// 排版内核（engine.js：排版接口、发布流水线）和网页的上传（uploader.js）、更多文章卡片共用；不上传、不碰页面。
import { fetchWithTimeout } from './fetch-timeout.js';

const assetQuery = new URL(import.meta.url).search;
const { sitePath } = await import('./site-base.js' + assetQuery);

const WECHAT_IMAGE_HOSTS = new Set([
  'mmbiz.qpic.cn',
  'mmecoa.qpic.cn',
  'mmbiz.qlogo.cn',
  'wx.qlogo.cn',
]);

export function isMmbizUrl(url) {
  try {
    const u = new URL(String(url || ''));
    return /^https?:$/i.test(u.protocol) && WECHAT_IMAGE_HOSTS.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isBitmapDataImageUrl(url) {
  return /^data:image\/(?:png|jpe?g|gif|webp)[;,]/i.test(String(url || '').trim());
}

export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// Fetch a blob: or server cache URL and encode it as a base64 data URL so the
// skip-upload copy path can paste usable image bytes instead of page-local URLs.
async function imageRefToDataUrl(src) {
  const resp = await fetchWithTimeout(src, {}, { timeoutMs: 20000, timeoutMessage: '图片下载超时' });
  if (!resp.ok) throw new Error('fetch ' + src + ' -> ' + resp.status);
  const blob = await resp.blob();
  const mime = blob.type || 'image/png';
  const base64 = arrayBufferToBase64(await blob.arrayBuffer());
  return 'data:' + mime + ';base64,' + base64;
}

// 本站的图（Word 图片缓存、图片代理、素材）微信取不到，复制前转存；按站点根判断，挂在 /layout/ 下也一样（sitePath）。
function isMaterializableImageRef(src) {
  const value = String(src || '').trim();
  if (value.startsWith('blob:')) return true;
  return /^\/(?:api\/doc-cache\/|api\/image-proxy(?:\?|$)|assets\/)/.test(sitePath(value));
}

// 图片地址只认 src="…" 或 src='…' 的整个属性值：按整值找、按整值换。整篇按字符串替换会把只差末尾参数的
// 另一张图一起改坏；只认双引号会漏掉单引号写的图（2026-12-01 Codex 复审）。
const SRC_ATTR_RE = /src=(?:"([^"]*)"|'([^']*)')/g;

export function collectSrcs(html, keep) {
  const out = new Set();
  for (const m of html.matchAll(SRC_ATTR_RE)) {
    const src = m[1] ?? m[2];
    if (keep(src)) out.add(src);
  }
  return [...out];
}

export function replaceSrcs(html, map) {
  if (!map.size) return html;
  return html.replace(SRC_ATTR_RE, (whole, dq, sq) => {
    const src = dq ?? sq;
    if (!map.has(src)) return whole;
    const q = dq !== undefined ? '"' : "'";
    return `src=${q}${map.get(src)}${q}`;
  });
}

// only 给了就只读这几张（重试时是上次失败的）。
export async function materializeLazyImages(articleCopy, footerCopy, { onProgress, onLog, only = null } = {}) {
  const allHtml = articleCopy + '\n' + footerCopy;

  // Materialize in-browser and server-cached image refs to base64 at copy time.
  //  - blob: URLs  → in-memory Blobs created by parser.js for local .docx
  //  - /api/doc-cache/* → server-side cache for images stripped from .doc→.docx
  //    conversions (preserves original bytes, parallel download, fast text render)
  // In both cases a one-time fetch + FileReader roundtrip yields the data URL
  // that the OSS upload path can consume.
  const pending = collectSrcs(allHtml, src => isMaterializableImageRef(src) && (!only || only.has(src)));
  onProgress && onProgress(0, pending.length);

  let done = 0;
  const resolved = new Map();
  const failed = new Set();

  // Each image starts one browser-side task immediately: 10 images = 10 concurrent
  // reads, 20 images = 20. /api/doc-cache/* is a plain cached byte read, not the
  // expensive upload API, so it must not inherit the upload concurrency limit.
  // Substitution stays outside these tasks so completion order cannot affect HTML.
  await Promise.all(pending.map(async src => {
    try {
      resolved.set(src, await imageRefToDataUrl(src));
    } catch (err) {
      onLog && onLog('error', '图片转 base64 失败', { url: src.slice(0, 60), err: String(err) });
      failed.add(src);
    }
    done++;
    onProgress && onProgress(done, pending.length);
  }));

  // Keep the original document order so failure reporting and retries stay stable.
  const failedSrcs = pending.filter(src => failed.has(src));
  articleCopy = replaceSrcs(articleCopy, resolved);
  footerCopy = replaceSrcs(footerCopy, resolved);

  // replacements 让预览就绪门把回填结果写回 imgCache，重渲染不再退回占位。
  return { articleCopy, footerCopy, total: pending.length, failed: failedSrcs.length, failedSrcs, replacements: resolved };
}

// 页脚素材相对路径绝对化：规则里的 /assets/... 引用只在排版站内有效，
// 进公众号草稿/网站 CMS 前补全为线上域名（随后由发布方逐图转存到目标图床）。
export function absolutizeAssetURLs(html, origin) {
  return html.replace(/src="\/(?!\/)/g, 'src="' + origin + '/');
}
