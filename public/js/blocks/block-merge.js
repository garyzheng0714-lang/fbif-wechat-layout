// block-merge.js — 底部区块「两层合并」中性纯函数（后台永久默认 ← 前台单篇覆盖）。
//
// 借鉴 Figma/Webflow 的「主组件默认 vs 实例逐字段覆盖」模型：
//   - 后台 config.modules.bottom_blocks = 主组件默认（order + 每块 enabled 默认 + 每块字段默认值）；
//   - 前台单篇 override 只存 diff = { enabled?, order?, overrides:{ <id>:{ enabled?, fields?:{<key>:val} } } }；
//   - 未被覆盖的 enabled/order/字段实时跟随后台默认（per-property selective override）。
//
// 本文件无 DOM、无 HTML 拼接、不 import 任何渠道渲染器——可安全被公众号与网站两侧共用（红线 #19）。
// 渲染由各渠道渲染器消费 resolveBlocks 的输出（flattenFields 取值），本文件只负责合并与覆盖标记。

const assetQuery = new URL(import.meta.url).search;
const { defaultFieldsForType } = await import('./block-registry.gen.js' + assetQuery);

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function sameArray(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// dedupe 保序去重——区块 id 在解析顺序里必须唯一，否则同一区块会被渲染多次
// （asset 重复解析、DOM 重复元素）。后台校验也拒绝重复，这里是前台覆盖的防御兜底。
function dedupe(arr) {
  const seen = new Set();
  const out = [];
  for (const x of arr) {
    if (!seen.has(x)) {
      seen.add(x);
      out.push(x);
    }
  }
  return out;
}

// resolveOneBlock 合并单个区块的默认与覆盖，输出字段级 {value, default, overridden}。
function resolveOneBlock(id, base, ov) {
  base = isObj(base) ? base : {};
  ov = isObj(ov) ? ov : {};
  const type = base.type || '';
  // enabled 契约：布尔值，缺省视为启用，仅显式 false 关闭。后台对 base.enabled 已校验为布尔；
  // 前台 override.enabled 在此严格 typeof 守卫，非布尔一律忽略（不让脏数据翻转开关）。
  const enabledDefault = base.enabled !== false;
  const enabledOv = typeof ov.enabled === 'boolean' ? ov.enabled : null;
  const enabled = enabledOv == null ? enabledDefault : enabledOv;

  // 字段默认值优先级：区块类型 schema 默认 < 后台 base.fields < 前台 override.fields。
  // key 集合取三者并集——override 独有的字段也必须出现在结果里（否则单篇覆盖被静默丢弃）。
  const schemaDefaults = defaultFieldsForType(type);
  const baseFields = isObj(base.fields) ? base.fields : {};
  const ovFields = base.frontend_editable === true && isObj(ov.fields) ? ov.fields : {};
  const keys = new Set([...Object.keys(schemaDefaults), ...Object.keys(baseFields), ...Object.keys(ovFields)]);
  const fields = {};
  for (const k of keys) {
    const def = (k in baseFields) ? baseFields[k] : schemaDefaults[k];
    const overridden = (k in ovFields);
    fields[k] = { value: overridden ? ovFields[k] : def, default: def, overridden };
  }
  return {
    id,
    type,
    enabled,
    enabledDefault,
    enabledOverridden: enabledOv != null && enabledOv !== enabledDefault,
    // 块级「允许前端编辑」：缺省 false=前端只读（结构/样式归后台预配）。前端据此决定是否长出换图入口。
    // 服务端默认（rule_defaults.go 按账号写）+ rule_bottom_blocks.go 白名单校验；前端零硬编码哪块可改。
    frontendEditable: base.frontend_editable === true,
    displayName: String(base.display_name || '').trim(),
    fields,
  };
}

// pickActivePreset 选 v2 模块的生效预设：按 presetId → active_preset_id → 首个预设。
// 渲染（activeLayer）、网站底部识别（foodtalks-site.js）、前端 footer override 映射（engine-config.js siteEngineConfig）
// 共用此选择，避免各处重写「找 active 预设」逻辑。空/非法模块或无预设时返回 {}。
export function pickActivePreset(mod, presetId) {
  const m = isObj(mod) ? mod : {};
  const presets = Array.isArray(m.presets) ? m.presets : [];
  const wantId = presetId || m.active_preset_id || (presets[0] && presets[0].id) || '';
  return presets.find(p => isObj(p) && p.id === wantId) || presets[0] || {};
}

// 与 Go foodtalks.NormalizeSourceName 一致，保留名称内部的其他字符。
export function normalizeSourceName(name) {
  return String(name || '').trim().replace(/[ 　]/g, '').toLowerCase();
}

export function presetDefaultShowTip(preset, isRepost = false) {
  return preset?.tip_mode === 'repost_only' ? !!isRepost : preset?.tip_mode !== 'never';
}

// resolveSitePreset 按「本篇显式指定 presetId → 来源号精确匹配 match_sources → 原创/转载匹配 match_repost → active_preset_id → 首个预设」
// 选出当前生效的底部拖尾方案。纯数据匹配，不含任何渠道或账号字面量（L1 中立层）。
export function resolveSitePreset(mod, { presetId = '', sourceName = '', isRepost = false } = {}) {
  const m = isObj(mod) ? mod : {};
  const presets = Array.isArray(m.presets) ? m.presets.filter(isObj) : [];
  if (!presets.length) return {};
  const explicit = String(presetId || '').trim();
  if (explicit) {
    const found = presets.find(p => p.id === explicit);
    if (found) return found;
  }
  const src = normalizeSourceName(sourceName);
  if (src) {
    const bySource = presets.find(p =>
      Array.isArray(p.match_sources) && p.match_sources.some(s => normalizeSourceName(s) === src)
    );
    if (bySource) return bySource;
  }
  const repostTag = isRepost ? 'repost' : 'original';
  const byRepost = presets.find(p => String(p.match_repost || '').trim() === repostTag);
  if (byRepost) return byRepost;
  return pickActivePreset(m);
}

// 已选过方案的排版流水线直接传 preset，编辑器也可单独按匹配条件调用。
export function resolveSiteTipState(mod, override, opts = {}) {
  if (!isObj(mod) || (!Array.isArray(mod.presets) && typeof mod.enabled !== 'boolean')) {
    return { configured: false, enabled: true };
  }
  const effectiveEnabled = typeof override?.enabled === 'boolean' ? override.enabled : mod.enabled !== false;
  if (!effectiveEnabled || !Array.isArray(mod.presets) || !mod.presets.length) {
    return { configured: true, enabled: false };
  }
  const explicit = typeof override?.show_tip === 'boolean' ? override.show_tip : override?.overrides?.tip?.enabled;
  const preset = opts.preset || resolveSitePreset(mod, opts);
  return { configured: true, enabled: typeof explicit === 'boolean' ? explicit : presetDefaultShowTip(preset, opts.isRepost) };
}

// FoodTalks 单篇可调整排序和开关。字段只允许覆盖后台明确开放的块。
export function sanitizeSiteOverride(preset, override) {
  if (!isObj(override?.overrides)) return override || {};
  const overrides = {};
  for (const [id, block] of Object.entries(override.overrides)) {
    if (!isObj(block) || (id !== 'tip' && !Object.hasOwn(preset?.blocks || {}, id))) continue;
    const entry = {};
    if (typeof block.enabled === 'boolean') entry.enabled = block.enabled;
    if (preset?.blocks?.[id]?.frontend_editable === true && isObj(block.fields)) entry.fields = block.fields;
    overrides[id] = entry;
  }
  return { ...override, overrides };
}

// activeLayer 取模块的「生效层」blocks/order（统一 v2 单格式）：从 presets[] 选生效预设的
//   order/blocks。v1 顶层 order/blocks 单布局已退役删除（2026-06-07 用户裁定彻底统一），不再支持。
//   块间距由 spacer 块承载（见 spec §4.2/§5），不再有 blank_line 自动空段，故无 gap 概念。
function activeLayer(mod, opts) {
  const preset = pickActivePreset(mod, opts && opts.presetId);
  return {
    blocks: isObj(preset.blocks) ? preset.blocks : {},
    order: Array.isArray(preset.order) ? preset.order : null,
  };
}

// resolveBlocks 合并后台默认模块与前台单篇覆盖，返回按解析顺序排列的区块列表。
//   defaultModule: config.modules.bottom_blocks（统一 v2 单格式）
//     { schema_version:2, enabled, active_preset_id, presets:[{id,name,order,blocks}] }
//     （v1 顶层 order/blocks 单布局已退役删除，2026-06-07 用户裁定彻底统一）
//   override:      { enabled?, order?, overrides:{ id:{enabled?, fields?} } }
//   opts:          { presetId? } —— v2 下显式选预设（由 engine/模板边界按 isRepost 映射传入，中性层不读全局）。
// 返回：{ enabled, enabledOverridden, orderOverridden, blocks:[ resolvedBlock ] }
export function resolveBlocks(defaultModule, override, opts = {}) {
  const mod = isObj(defaultModule) ? defaultModule : {};
  const ov = isObj(override) ? override : {};
  const layer = activeLayer(mod, opts);
  const baseBlocks = layer.blocks;
  const ovBlocks = isObj(ov.overrides) ? ov.overrides : {};

  // 解析顺序：生效层 order 过滤掉不存在的块 + 保序去重；缺省用 blocks 的键序。
  const baseOrder = dedupe(
    Array.isArray(layer.order) ? layer.order.filter(id => baseBlocks[id]) : Object.keys(baseBlocks)
  );

  let order = baseOrder;
  let orderOverridden = false;
  if (Array.isArray(ov.order) && ov.order.length) {
    const filtered = dedupe(ov.order.filter(id => baseBlocks[id]));
    // 后台在用户存了覆盖之后新增的块，追加到末尾（不丢新块）。
    const missing = baseOrder.filter(id => !filtered.includes(id));
    order = dedupe([...filtered, ...missing]);
    orderOverridden = !sameArray(order, baseOrder);
  }

  const moduleEnabled = mod.enabled !== false;
  const enabledOv = typeof ov.enabled === 'boolean' ? ov.enabled : null;
  const enabled = enabledOv == null ? moduleEnabled : enabledOv;

  const blocks = order.map(id => resolveOneBlock(id, baseBlocks[id], ovBlocks[id]));
  return {
    enabled,
    enabledOverridden: enabledOv != null && enabledOv !== moduleEnabled,
    orderOverridden,
    blocks,
  };
}

// flattenFields 把已解析区块的字段降成纯 { key: value } 映射，供渠道渲染器取值。
export function flattenFields(block) {
  const out = {};
  const fields = (block && block.fields) || {};
  for (const k in fields) out[k] = fields[k].value;
  return out;
}

// stripReadonlyOverride 剥离「已不可前端编辑」的存量单篇覆盖，返回新 override（纯函数）。
//   - 删整段 enabled / order（结构与排序移后台预配，前端不再可改）；
//   - 删 editableIds 之外块的整条覆盖（这些块前端只读，残留覆盖会渲出与后台默认不一致的孤儿态）；
//   - 删 editable 块里的 enabled（块级显隐也移后台），只保留其 fields（前端唯一会写的图片覆盖）。
// 用于前端简化后的存量迁移：老文章可能存了显隐/排序/字段覆盖，加载时一次性剥离，幂等。
export function stripReadonlyOverride(override, editableIds) {
  const ov = isObj(override) ? override : {};
  const ids = editableIds instanceof Set ? editableIds : new Set(editableIds || []);
  const out = {};
  if (isObj(ov.overrides)) {
    const overrides = {};
    for (const id of Object.keys(ov.overrides)) {
      if (!ids.has(id)) continue;
      const b = ov.overrides[id];
      if (isObj(b) && isObj(b.fields) && Object.keys(b.fields).length) {
        overrides[id] = { fields: { ...b.fields } };
      }
    }
    if (Object.keys(overrides).length) out.overrides = overrides;
  }
  return out;
}

// hasAnyOverride 报告该单篇覆盖是否含任何有效改动（用于「全部恢复默认」按钮显隐）。
export function hasAnyOverride(override) {
  const ov = isObj(override) ? override : {};
  if (typeof ov.enabled === 'boolean') return true;
  if (Array.isArray(ov.order) && ov.order.length) return true;
  const ovBlocks = isObj(ov.overrides) ? ov.overrides : {};
  for (const id in ovBlocks) {
    const b = ovBlocks[id];
    if (!isObj(b)) continue;
    if (typeof b.enabled === 'boolean') return true;
    if (isObj(b.fields) && Object.keys(b.fields).length) return true;
  }
  return false;
}
