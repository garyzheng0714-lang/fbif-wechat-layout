const ASSET_REF_RE = /\{\{asset(?::([a-z0-9_-]+)|#([a-z0-9_-]+))\}\}/ig;

function collectAssetRefs(value, path = [], out = []) {
  if (typeof value === 'string') {
    ASSET_REF_RE.lastIndex = 0;
    let match;
    while ((match = ASSET_REF_RE.exec(value))) {
      out.push({ id: match[2] || '', usage: match[1] || '', path: path.join('.') });
    }
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => collectAssetRefs(item, path.concat(String(i)), out));
    return out;
  }
  if (value && typeof value === 'object') {
    Object.keys(value).forEach(key => collectAssetRefs(value[key], path.concat(key), out));
  }
  return out;
}

export function buildAssetReferenceIndex(presets = [], assets = []) {
  const byUsage = new Map();
  for (const asset of assets || []) {
    if (!asset || !asset.id) continue;
    const usage = String(asset.usage || '').trim();
    if (!usage) continue;
    if (!byUsage.has(usage)) byUsage.set(usage, []);
    byUsage.get(usage).push(asset.id);
  }
  const index = {};
  for (const preset of presets || []) {
    const config = (preset && (preset.config || preset.raw_config)) || {};
    const refs = collectAssetRefs(config.modules || {});
    for (const ref of refs) {
      const ids = ref.id ? [ref.id] : (byUsage.get(ref.usage) || []);
      for (const id of ids) {
        if (!index[id]) index[id] = [];
        index[id].push({
          presetId: preset.id || '',
          presetName: preset.name || preset.id || '未命名规则',
          path: ref.path,
        });
      }
    }
  }
  return index;
}
