// asset-library.js — resolve structured asset references in rule modules.
// Kept standalone so renderers can use asset ids without importing each other.

const assetQuery = new URL(import.meta.url).search;
const { siteURL } = await import('./site-base.js' + assetQuery);
import { FOODTALKS_SITE_ACCOUNT_ID, FOODTALKS_SERIES_SITE_ACCOUNT_ID } from './rule-defaults.gen.js';
import { defaultAssetsForScope } from './asset-library-defaults.js';
const { pickActivePreset, resolveBlocks, resolveSitePreset, sanitizeSiteOverride, flattenFields } = await import('./blocks/block-merge.js' + assetQuery);

const siteScopes = new Set([FOODTALKS_SITE_ACCOUNT_ID, FOODTALKS_SERIES_SITE_ACCOUNT_ID]);

const TRANSPARENT_PLACEHOLDER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cleanID(value) {
  return String(value == null ? '' : value).trim();
}

function isSafeAssetURL(value) {
  const url = String(value == null ? '' : value).trim();
  if (!url || /[\x00-\x20\x7F"'<>\\]/.test(url)) return false;
  if (url.startsWith('/')) return !url.startsWith('//');
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

// 素材按 scope 分组：没写 scope 的算通用（global），通用的哪个账号都能用。
export function assetAllowedInScope(asset, scope) {
  const assetScope = cleanID(asset && asset.scope) || 'global';
  const targetScope = cleanID(scope) || 'global';
  return assetScope === 'global' || assetScope === targetScope || (siteScopes.has(assetScope) && siteScopes.has(targetScope));
}

// 素材库写成数组或 { assets: [...] } 都认，只留对象。
export function normalizeAssets(assetLibrary) {
  if (Array.isArray(assetLibrary)) return assetLibrary.filter(isPlainObject);
  if (isPlainObject(assetLibrary) && Array.isArray(assetLibrary.assets)) {
    return assetLibrary.assets.filter(isPlainObject);
  }
  return [];
}

// 规则里按编号引用素材的写法 {{asset#素材编号}}（换图写的就是它）；按用途引用的 {{asset:用途}} 只在渲染时认。
export const ASSET_ID_REF = /^\{\{asset#([a-z0-9_-]+)\}\}$/i;

/** {{asset#id}} 里的素材编号；不是这个写法给空串。 */
export function assetIdOf(value) {
  const match = ASSET_ID_REF.exec(String(value == null ? '' : value).trim());
  return match ? match[1] : '';
}

/** 素材编号写回 {{asset#id}}；空编号给空串（不放图片）。 */
export function assetRef(id) {
  return id ? `{{asset#${id}}}` : '';
}

function warnMissingAsset(ref) {
  if (typeof console !== 'undefined' && console.warn) {
    console.warn('[asset-library] unresolved asset ref:', ref);
  }
}

function findAsset(assets, ref, scope) {
  const id = cleanID(ref.id);
  const usage = cleanID(ref.usage);
  for (const asset of assets) {
    if (!assetAllowedInScope(asset, scope)) continue;
    if (id && cleanID(asset.id) === id) return asset;
    if (!id && usage && cleanID(asset.usage) === usage) return asset;
  }
  return null;
}

function refFromToken(token) {
  const match = String(token || '').match(/^\{\{asset(?::([a-z0-9_-]+)|#([a-z0-9_-]+))\}\}$/i);
  if (!match) return null;
  return match[2] ? { id: match[2] } : { usage: match[1] };
}

function assetURL(asset, ref) {
  const url = String(asset && asset.url || '').trim();
  if (isSafeAssetURL(url)) return siteURL(url); // /assets/… 按页面挂的路径放进正文
  warnMissingAsset(ref);
  return TRANSPARENT_PLACEHOLDER;
}

function dimensionAttr(asset, key) {
  const n = Number(asset && asset[key]);
  return Number.isFinite(n) && n > 0 ? String(Math.round(n)) : '';
}

function appendMissingDimensionAttrs(imgTag, asset) {
  let out = imgTag;
  const width = dimensionAttr(asset, 'width');
  const height = dimensionAttr(asset, 'height');
  const insert = [];
  if (width && !/\swidth\s*=/i.test(out)) insert.push(`width="${width}"`);
  if (height && !/\sheight\s*=/i.test(out)) insert.push(`height="${height}"`);
  if (!insert.length) return out;
  return out.replace(/\s*\/?>$/, match => ' ' + insert.join(' ') + match);
}

function resolveImgTag(tag, assets, scope) {
  const srcMatch = tag.match(/\ssrc\s*=\s*(["'])(\{\{asset(?::[a-z0-9_-]+|#[a-z0-9_-]+)\}\})\1/i);
  if (!srcMatch) return tag;
  const ref = refFromToken(srcMatch[2]);
  const asset = ref ? findAsset(assets, ref, scope) : null;
  if (!asset) {
    warnMissingAsset(ref || srcMatch[2]);
  }
  const url = asset ? assetURL(asset, ref) : TRANSPARENT_PLACEHOLDER;
  const withSrc = tag.replace(srcMatch[0], ` src=${srcMatch[1]}${url}${srcMatch[1]}`);
  return asset ? appendMissingDimensionAttrs(withSrc, asset) : withSrc;
}

// 发布渲染和缺图检查共用。已有自定义素材时，不用内置素材替它补缺图。
export function effectiveAssetLibrary(assetLibrary, scope) {
  const assets = defaultAssetsForScope(scope);
  if (!assets.length || normalizeAssets(assetLibrary).length) return assetLibrary;
  return { schema_version: 1, assets };
}

export function resolveAssetRefs(htmlLines, assetLibrary, scope = 'global') {
  const lines = Array.isArray(htmlLines) ? htmlLines : [];
  const assets = normalizeAssets(assetLibrary);
  return lines.map(line => {
    let out = String(line == null ? '' : line);
    out = out.replace(/<img\b[^>]*\ssrc\s*=\s*["']\{\{asset(?::[a-z0-9_-]+|#[a-z0-9_-]+)\}\}["'][^>]*>/gi,
      tag => resolveImgTag(tag, assets, scope));
    return out.replace(/\{\{asset(?::([a-z0-9_-]+)|#([a-z0-9_-]+))\}\}/gi, token => {
      const ref = refFromToken(token);
      const asset = ref ? findAsset(assets, ref, scope) : null;
      if (!asset) {
        warnMissingAsset(ref || token);
        return TRANSPARENT_PLACEHOLDER;
      }
      return assetURL(asset, ref);
    });
  });
}

// 仅核对本篇实际启用的图片和自定义 HTML，不把未启用方案、普通文字里的占位符当作缺图。
export function findMissingBottomBlockAssets(bottomBlocks, override, assetLibrary, scope, opts = {}) {
  const site = siteScopes.has(scope);
  const preset = site ? resolveSitePreset(bottomBlocks, opts) : pickActivePreset(bottomBlocks, opts.presetId);
  const presetId = preset?.id || opts.presetId;
  const resolved = resolveBlocks(bottomBlocks, site ? sanitizeSiteOverride(preset, override) : override, { presetId });
  if (!resolved.enabled) return [];
  const assets = normalizeAssets(effectiveAssetLibrary(assetLibrary, scope));
  const missing = [];
  for (const block of resolved.blocks) {
    if (!block.enabled) continue;
    const fields = flattenFields(block);
    const value = block.type === 'rich_html' ? fields.html_lines : fields.image;
    const tokens = String(value || '').match(/\{\{asset[#:][a-z0-9][a-z0-9_-]{0,63}\}\}/gi) || [];
    for (const token of new Set(tokens)) {
      const ref = refFromToken(token);
      const asset = findAsset(assets, ref, scope);
      if (!asset || !isSafeAssetURL(asset.url)) {
        missing.push({ presetId, blockId: block.id, assetId: ref.id || ref.usage });
      }
    }
  }
  return missing;
}
