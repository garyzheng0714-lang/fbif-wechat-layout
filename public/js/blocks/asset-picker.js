// asset-picker.js — 区块字段里的素材引用（{{asset#id}}、{{asset:usage}} 或直接网址）解析成缩略图地址。
// 选图的界面在 frontend（AssetSelect），这里只留解析：编辑页底部区域、后台区块和页脚库都用它。
//
// 中性：只读 config.modules.asset_library 数据，不 import 任何渲染器（红线 #19）。

import { siteURL } from '../site-base.js';

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function assetsOf(lib) {
  if (Array.isArray(lib)) return lib;
  if (isObj(lib) && Array.isArray(lib.assets)) return lib.assets;
  return [];
}
function inScope(a, scope) {
  if (!scope) return true; // 无 scope（后台管理员视图）：列出全部素材
  const s = (a && a.scope) || 'global';
  return s === 'global' || s === scope;
}

// resolveAssetThumb 把字段值（{{asset#id}} / {{asset:usage}} / 直接 url）解析成可显示的缩略图 url。
export function resolveAssetThumb(value, assetLibrary, scope = 'global') {
  const v = String(value == null ? '' : value).trim();
  if (!v) return '';
  const m = /^\{\{asset(?::([a-z0-9_-]+)|#([a-z0-9_-]+))\}\}$/i.exec(v);
  if (!m) return siteURL(v); // 直接 url
  const byUsage = m[1];
  const byId = m[2];
  for (const a of assetsOf(assetLibrary)) {
    if (!inScope(a, scope)) continue;
    if (byId && a.id === byId) return siteURL(a.url);
    if (byUsage && a.usage === byUsage) return siteURL(a.url);
  }
  return '';
}
