// site-footer-state.js — FoodTalks 底部拖尾面板的多方案单篇状态（基于统一 bottom_blocks v2）。
//
// 编辑器把 states 放进本篇草稿。旧本机缓存只用于显式读取或清理，不参与文章级助手。

const assetQuery = new URL(import.meta.url).search;
const { resolveSitePreset, presetDefaultShowTip, sanitizeSiteOverride } = await import('./blocks/block-merge.js' + assetQuery);
const { SITE_BOTTOM_BLOCKS_DEFAULT } = await import('./footer-segments-defaults.js' + assetQuery);

export const FOOTER_LEGACY_STORAGE_KEYS = Object.freeze({
  enabled: 'ft.footer.enabled',
  segments: 'ft.footer.segments',
  order: 'ft.footer.order',
  signature: 'ft.footer.signature',
});

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function safeStorage(storage) {
  return storage || (typeof localStorage !== 'undefined' ? localStorage : null);
}

function storagePrefix(accountId) {
  return `ft.footer.bottom_blocks.v2::${String(accountId || 'default')}::`;
}

export function footerStateStorageKey(accountId, presetId = 'default') {
  return storagePrefix(accountId) + String(presetId || 'default');
}

export function isBottomBlocksReady(bottomBlocks) {
  return isObj(bottomBlocks) && Array.isArray(bottomBlocks.presets) && bottomBlocks.presets.length > 0;
}

export function footerPresetList(bottomBlocks = {}, fallbackBottomBlocks = SITE_BOTTOM_BLOCKS_DEFAULT) {
  if (isBottomBlocksReady(bottomBlocks)) return bottomBlocks.presets.filter(isObj);
  return Array.isArray(fallbackBottomBlocks?.presets) ? fallbackBottomBlocks.presets.filter(isObj) : [];
}

function presetBlockOrder(preset) {
  const blocks = isObj(preset?.blocks) ? preset.blocks : {};
  const raw = Array.isArray(preset?.order) ? preset.order : Object.keys(blocks);
  const seen = new Set();
  const out = [];
  for (const key of raw) {
    const id = String(key || '').trim();
    if (!id || id === 'tip' || !isObj(blocks[id]) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function footerPanelSignature(bottomBlocks = {}, preset = {}) {
  const order = presetBlockOrder(preset);
  const blocks = isObj(preset?.blocks) ? preset.blocks : {};
  return JSON.stringify({
    preset: String(preset?.id || ''),
    enabled: bottomBlocks?.enabled !== false,
    tip_mode: preset?.tip_mode || 'always',
    order,
    blocks: order.map(id => [id, blocks[id]?.enabled !== false, String(blocks[id]?.type || ''), blocks[id]?.frontend_editable === true]),
  });
}

function defaultParts(bottomBlocks, { presetId = '', sourceName = '', isRepost = false } = {}, fallbackBottomBlocks = SITE_BOTTOM_BLOCKS_DEFAULT) {
  const mod = isBottomBlocksReady(bottomBlocks) ? bottomBlocks : fallbackBottomBlocks;
  const preset = resolveSitePreset(mod, { presetId, sourceName, isRepost });
  const blockOrder = presetBlockOrder(preset);
  const blocks = isObj(preset?.blocks) ? preset.blocks : {};
  const segments = { tip: presetDefaultShowTip(preset, isRepost) };
  for (const id of blockOrder) {
    segments[id] = blocks[id]?.enabled !== false;
  }
  return {
    mod,
    preset,
    presetId: String(preset?.id || 'default'),
    signature: footerPanelSignature(mod, preset),
    order: ['tip', ...blockOrder],
    segments,
    enabled: mod?.enabled !== false,
  };
}

function normalizeOrder(order, defaultOrder) {
  const known = new Set(defaultOrder);
  const out = Array.isArray(order) && order.length ? [...new Set(order.filter(k => known.has(k)))] : [];
  for (const key of defaultOrder) {
    if (!out.includes(key)) out.push(key);
  }
  return out;
}

function segmentsFromOverride(override, defaultSegments, defaultOrder) {
  const out = {};
  const ovBlocks = isObj(override && override.overrides) ? override.overrides : {};
  for (const key of [...defaultOrder, ...Object.keys(defaultSegments || {}), ...Object.keys(ovBlocks)]) {
    if (!key) continue;
    if (isObj(ovBlocks[key]) && typeof ovBlocks[key].enabled === 'boolean') {
      out[key] = ovBlocks[key].enabled;
    } else if (Object.prototype.hasOwnProperty.call(defaultSegments, key)) {
      out[key] = defaultSegments[key];
    }
  }
  return out;
}

function cleanFields(fields) {
  if (!isObj(fields)) return null;
  const out = {};
  for (const key of Object.keys(fields)) {
    if (fields[key] !== undefined) out[key] = fields[key];
  }
  return Object.keys(out).length ? out : null;
}

function overrideFromParts({ enabled, segments, order, fields }) {
  const overrides = {};
  for (const key of [...(Array.isArray(order) ? order : []), ...Object.keys(segments || {})]) {
    if (!key || Object.prototype.hasOwnProperty.call(overrides, key)) continue;
    const block = { enabled: !!(segments && segments[key]) };
    const blockFields = cleanFields(isObj(fields) ? fields[key] : null);
    if (blockFields) block.fields = blockFields;
    overrides[key] = block;
  }
  return {
    enabled: !!enabled,
    order: Array.isArray(order) ? order.slice() : [],
    overrides,
  };
}

function stateFromParts(parts) {
  return {
    signature: parts.signature,
    override: overrideFromParts(parts),
  };
}

function readJson(storage, key, fallback) {
  try {
    const raw = storage && storage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function removeLegacyKeys(storage, accountId) {
  if (!storage) return;
  for (const key of [...Object.values(FOOTER_LEGACY_STORAGE_KEYS), `ft.footer.bottom_blocks.override::${String(accountId || 'default')}`]) {
    try {
      if (storage.getItem(key) !== null) storage.removeItem(key);
    } catch {}
  }
}

function normalizedState(raw, defaults) {
  if (!isObj(raw) || raw.signature !== defaults.signature || !isObj(raw.override)) {
    return stateFromParts(defaults);
  }
  const override = sanitizeSiteOverride(defaults.preset, raw.override);
  const segments = segmentsFromOverride(override, defaults.segments, defaults.order);
  if (typeof override.show_tip === 'boolean') segments.tip = override.show_tip;
  return stateFromParts({
    signature: defaults.signature,
    enabled: typeof override.enabled === 'boolean' ? override.enabled : defaults.enabled,
    order: normalizeOrder(override.order, defaults.order),
    segments,
    fields: Object.fromEntries(Object.entries(override.overrides || {}).map(([id, b]) => [id, b.fields])),
  });
}

function stateToStore(state, defaults) {
  // 只记本篇改过的声明开关，否则切换原创/转载时应重新按策略计算。
  const { overrides } = state.override;
  if (overrides.tip?.enabled !== defaults.segments.tip) return state;
  const blocks = { ...overrides };
  delete blocks.tip;
  return { ...state, override: { ...state.override, overrides: blocks } };
}

function panel(defaults, state) {
  return {
    bottomBlocks: defaults.mod,
    preset: defaults.preset,
    presetId: defaults.presetId,
    presets: footerPresetList(defaults.mod),
    enabled: state.override.enabled,
    segments: segmentsFromOverride(state.override, defaults.segments, defaults.order),
    order: state.override.order,
    override: state.override,
    signature: state.signature,
  };
}

function panelDefaults(opts) {
  return defaultParts(opts.bottomBlocks, opts, opts.fallbackBottomBlocks);
}

function savedState(opts, defaults) {
  const state = stateFromParts({
    signature: defaults.signature,
    enabled: opts.enabled ?? defaults.enabled,
    segments: { ...defaults.segments, ...opts.segments },
    order: normalizeOrder(opts.order, defaults.order),
    fields: opts.fields,
  });
  return normalizedState(state, defaults);
}

// 纯函数；states 是本篇草稿里的普通 JSON 对象。新稿传 {}，切方案时沿用同一份 states。
export function readArticleFooterState(opts = {}) {
  const defaults = panelDefaults(opts);
  const key = footerStateStorageKey(opts.accountId, defaults.presetId);
  const raw = isBottomBlocksReady(opts.bottomBlocks) ? opts.states?.[key] : null;
  const state = stateToStore(normalizedState(raw, defaults), defaults);
  return { ...panel(defaults, state), defaultShowTip: defaults.segments.tip };
}

export function saveArticleFooterState(opts = {}) {
  if (!isBottomBlocksReady(opts.bottomBlocks)) return null;
  const defaults = panelDefaults(opts);
  const key = footerStateStorageKey(opts.accountId, defaults.presetId);
  const state = savedState(opts, defaults);
  return { ...opts.states, [key]: stateToStore(state, defaults) };
}

function writeState(storage, key, state) {
  try { storage?.setItem(key, JSON.stringify(state)); } catch {}
}

export function readFooterPanelState(opts = {}) {
  if (!isBottomBlocksReady(opts.bottomBlocks)) return readArticleFooterState(opts);
  const storage = safeStorage(opts.storage);
  const defaults = panelDefaults(opts);
  const key = footerStateStorageKey(opts.accountId, defaults.presetId);
  const raw = readJson(storage, key, null);
  const state = normalizedState(raw, defaults);
  removeLegacyKeys(storage, opts.accountId);
  const stored = stateToStore(state, defaults);
  if (JSON.stringify(stored) !== JSON.stringify(raw)) writeState(storage, key, stored);
  return panel(defaults, state);
}

export function saveFooterPanelState({ bottomBlocks, ...opts } = {}) {
  if (!isBottomBlocksReady(bottomBlocks)) return null;
  const storage = safeStorage(opts.storage);
  const defaults = panelDefaults({ ...opts, bottomBlocks });
  const state = savedState(opts, defaults);
  writeState(storage, footerStateStorageKey(opts.accountId, defaults.presetId), stateToStore(state, defaults));
  removeLegacyKeys(storage, opts.accountId);
  return state.override;
}

export function clearFooterPanelStates({ storage = safeStorage(), accountId, bottomBlocks, fallbackBottomBlocks = SITE_BOTTOM_BLOCKS_DEFAULT } = {}) {
  if (!storage) return;
  removeLegacyKeys(storage, accountId);
  const prefix = storagePrefix(accountId);
  const keys = new Set([footerStateStorageKey(accountId)]);
  for (const mod of [bottomBlocks, fallbackBottomBlocks]) {
    for (const preset of footerPresetList(mod, {})) keys.add(footerStateStorageKey(accountId, preset.id));
  }
  // localStorage 还可能有已从后台删除的旧方案。
  try {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) keys.add(key);
    }
  } catch {}
  for (const key of keys) {
    try { storage.removeItem(key); } catch {}
  }
}
