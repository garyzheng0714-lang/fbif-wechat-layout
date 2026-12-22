// footer-panel.js — 编辑器左栏「底部区域」的单篇例外：算出面板该显示什么，以及每个开关改完后的新覆盖。
//
// 底部结构、排序、字段样式归规则后台；编辑器只做本篇例外：
//   (a) 「本文显示」总开关决定本篇是否输出文末模块，与预览、复制所见一致；
//   (b) 各模块只控制本篇显隐，间距块不出现在列表里；
//   (c) 「更多文章」模块下挂卡片编辑；
//   (d) 后台标了 frontend_editable 的图片块只能从素材库换图（红线 10）；
//   (e) 有作者规则的账号可切「自动 / 默认 / 某作者」，决定整套底部默认。
// 纯函数，不碰页面；界面在 frontend/src/editor/BottomPanel.tsx。
// 中性：只用中性合并引擎、注册表、素材缩略图，不 import 任何渠道渲染器（红线 19）。

const assetQuery = new URL(import.meta.url).search;
const { resolveBlocks, hasAnyOverride, stripReadonlyOverride } = await import('./block-merge.js' + assetQuery);
const {
  resolveBottomBlocksForArticle,
  resolveArticleFooterSelection,
  listArticleFooterProfiles,
  normalizeArticleFooterProfileOverride,
} = await import('../article-footer-defaults.js' + assetQuery);
const { getBlockType } = await import('./block-registry.gen.js' + assetQuery);
const { resolveAssetThumb } = await import('./asset-picker.js' + assetQuery);
const { assetAllowedInScope, assetIdOf, assetRef, normalizeAssets } = await import('../asset-library.js' + assetQuery);
const { hasSegmentLabel, segmentLabel } = await import('../footer-segments-defaults.js' + assetQuery);

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

// ---- 本篇图片覆盖：按账号存在本机（编辑页排版时 editor-session.js、控制层同用这个键） ----
export function blockOverrideKey(accountId) { return 'bb.override::' + accountId; }

export function loadBlockOverride(accountId, storage = globalThis.localStorage) {
  try { return JSON.parse(storage.getItem(blockOverrideKey(accountId)) || 'null') || {}; } catch { return {}; }
}

export function saveBlockOverride(accountId, override, storage = globalThis.localStorage) {
  try {
    if (hasAnyOverride(override)) storage.setItem(blockOverrideKey(accountId), JSON.stringify(override));
    else storage.removeItem(blockOverrideKey(accountId));
  } catch {}
}

// 旧版前端能改整段显隐、排序和任意块字段；现在结构归后台，只留 frontend_editable 块的图片覆盖。
// 模块没就绪时只剥与块无关的 enabled/order。幂等，返回新对象。
export function migrateBlockOverride(module, override) {
  const ov = isObj(override) ? override : {};
  const base = resolveBlocks(isObj(module) ? module : {}, {});
  if (!base.blocks.length) {
    const next = { ...ov };
    delete next.enabled;
    delete next.order;
    return next;
  }
  return stripReadonlyOverride(ov, new Set(base.blocks.filter(b => b.frontendEditable).map(b => b.id)));
}

// 写一个图片字段；等于后台默认就删掉（恢复默认）。
export function withImageField(override, blockId, key, value, isDefault) {
  const next = JSON.parse(JSON.stringify(isObj(override) ? override : {}));
  if (!isObj(next.overrides)) next.overrides = {};
  const block = isObj(next.overrides[blockId]) ? next.overrides[blockId] : {};
  const fields = isObj(block.fields) ? block.fields : {};
  if (isDefault) delete fields[key]; else fields[key] = value;
  if (Object.keys(fields).length) next.overrides[blockId] = { ...block, fields };
  else delete next.overrides[blockId];
  if (!Object.keys(next.overrides).length) delete next.overrides;
  return next;
}

function cleanVisibility(value) {
  if (!isObj(value)) return {};
  const out = {};
  if ([true, false, 'show', 'hide'].includes(value.enabled)) out.enabled = value.enabled;
  if (isObj(value.blocks)) {
    const blocks = {};
    for (const id of Object.keys(value.blocks)) {
      if ([true, false, 'show', 'hide'].includes(value.blocks[id])) blocks[id] = value.blocks[id];
    }
    if (Object.keys(blocks).length) out.blocks = blocks;
  }
  return out;
}

function finishVisibility(value) {
  const out = cleanVisibility(value);
  return Object.keys(out).length ? out : undefined;
}

function cleanArtifacts(value) {
  if (!isObj(value)) return {};
  const out = {};
  for (const id of Object.keys(value)) {
    const v = value[id];
    if ([true, false, 'show', 'hide', 'hidden'].includes(v)) {
      out[id] = v;
    } else if (isObj(v)) {
      const next = {};
      if (v.hidden === true || v.hidden === false) next.hidden = v.hidden;
      if (v.enabled === true || v.enabled === false) next.enabled = v.enabled;
      if (Object.keys(next).length) out[id] = next;
    }
  }
  return out;
}

function artifactOn(value, id, fallback = true) {
  const v = cleanArtifacts(value)[id];
  if (v === undefined) return fallback;
  if (v === true || v === 'show') return true;
  if (v === false || v === 'hide' || v === 'hidden') return false;
  if (isObj(v) && (v.hidden === false || v.enabled === true)) return true;
  if (isObj(v) && (v.hidden === true || v.enabled === false)) return false;
  return fallback;
}

// 作者规则里能单篇开关的「文中元素」：现在只有 Mote 参考文献前的署名图。
const ARTIFACTS = { mote_ref_author_card: '参考文献前署名图' };

function isMoteProfile(profile) {
  const id = String(profile && profile.id || '').toLowerCase();
  const name = String(profile && profile.name || '').toLowerCase();
  return id.includes('mote') || name.includes('mote');
}

function artifactIDs(profile) {
  const ids = Object.keys(cleanArtifacts(profile && profile.artifactVisibility)).filter(id => ARTIFACTS[id]);
  if (!ids.length && isMoteProfile(profile)) return ['mote_ref_author_card'];
  return ids;
}

function hasRenderableFooter(module) {
  if (!isObj(module) || module.enabled === false) return false;
  const layers = Array.isArray(module.presets) ? module.presets : [module];
  return layers.some(layer => isObj(layer) && isObj(layer.blocks)
    && Object.values(layer.blocks).some(block => isObj(block) && block.type !== 'spacer'));
}

// 区块叫什么（编辑页底部区域、后台「页脚默认结构」「文章默认方案」同一个叫法，红线 22）：
// 自定义名（和类型名一样的不算）> 页脚段名 > 标题 > 上方说明、图注 > 所用素材的名字 > 自定义名 > 类型名。
// 规则里的原样块（fields.title 是字）和合并后的块（fields.title.value）都认；blockID 缺省取 block.id。
export function blockDisplayLabel(block, type, assetLibrary, scope, blockID) {
  const custom = String(block && (block.displayName || block.display_name) || '').trim();
  const typeLabel = type && type.label;
  if (custom && custom !== String(typeLabel || '').trim()) return custom;
  const id = blockID == null ? block && block.id : blockID;
  if (hasSegmentLabel(id)) return segmentLabel(id);
  const field = key => {
    const f = block && isObj(block.fields) ? block.fields[key] : undefined;
    return isObj(f) ? f.value : f;
  };
  const rawTitle = field('title');
  const title = typeof rawTitle === 'string' ? rawTitle.replace(/^[\s/]+|[\s/]+$/g, '').trim() : '';
  if (title) return title;
  const intro = String(field('intro_text') || field('caption') || '').trim();
  if (intro) return intro;
  const assetID = assetIdOf(field('image'));
  const asset = assetID && normalizeAssets(assetLibrary).find(a => a.id === assetID && assetAllowedInScope(a, scope));
  if (asset) return String(asset.label || '').trim();
  return custom || typeLabel || (block && block.type) || '';
}

// footerPanelView：面板此刻该显示的全部内容。
//   module            规则里的 bottom_blocks
//   override          本篇图片覆盖（loadBlockOverride 读出的）
//   visibilityOverride / artifactOverride / profileOverride  引擎里本篇的三种例外
// 返回 { visible, footer, rules, rows, offNote, images, assets }，以及给 with* 用的 _ctx（都是纯数据，可以直接比较）。
export function footerPanelView({
  module,
  override,
  articleMeta,
  footerDefaults,
  visibilityOverride,
  artifactOverride,
  profileOverride,
  assetLibrary,
  accountId,
} = {}) {
  const mod = isObj(module) ? module : {};
  const visibility = cleanVisibility(visibilityOverride);
  const profileValue = normalizeArticleFooterProfileOverride(profileOverride);
  const args = { module: mod, articleMeta: articleMeta || {}, footerDefaults, contentOverride: override, profileOverride: profileValue };
  const base = resolveBottomBlocksForArticle(args);
  const resolved = resolveBottomBlocksForArticle({ ...args, visibilityOverride: visibility });
  const profile = resolved.articleFooterProfile;
  const hasFooter = hasRenderableFooter(mod);

  const profiles = listArticleFooterProfiles(footerDefaults);
  let rules = null;
  if (profiles.length) {
    const auto = resolveArticleFooterSelection({ articleMeta: articleMeta || {}, footerDefaults });
    rules = {
      value: profileValue || '',
      options: [
        { value: '', label: '自动', hint: '当前识别：' + (auto.autoProfile ? (auto.autoProfile.name || auto.autoProfile.id) : '通用默认') },
        { value: 'none', label: '默认', hint: '强制通用规则' },
        ...profiles.map(p => ({ value: p.id, label: p.name || p.id, hint: '强制套用' })),
      ],
    };
  }

  const artifactDefaults = cleanArtifacts(profile && profile.artifactVisibility);
  const rows = artifactIDs(profile).map(id => ({
    kind: 'artifact',
    id,
    label: ARTIFACTS[id],
    checked: artifactOn(artifactOverride, id, artifactOn(artifactDefaults, id, true)),
    exception: cleanArtifacts(artifactOverride)[id] !== undefined,
  }));
  const baseEnabled = Object.fromEntries((base.blocks || []).map(b => [b.id, !!b.enabled]));
  const footerOn = !!resolved.enabled;
  if (hasFooter && footerOn) {
    for (const block of resolved.blocks || []) {
      if (block.type === 'spacer') continue;
      const type = getBlockType(block.type) || { label: block.type };
      rows.push({
        kind: 'block',
        id: block.id,
        label: blockDisplayLabel(block, type, assetLibrary, accountId),
        checked: !!block.enabled,
        exception: block.id in baseEnabled && baseEnabled[block.id] !== !!block.enabled,
        moreArticles: block.type === 'more_articles' && !!block.enabled,
      });
    }
  }

  // 后台标了 frontend_editable 的图片块：本篇换图入口。
  const images = [];
  if (resolved.enabled !== false) {
    for (const block of resolved.blocks || []) {
      if (!block.enabled || block.type === 'more_articles' || !block.frontendEditable) continue;
      const type = getBlockType(block.type) || { label: block.type, fields: [] };
      const fields = (type.fields || []).filter(f => f.type === 'image').map(f => {
        const rf = block.fields[f.key] || { value: f.default, default: f.default };
        return { key: f.key, value: rf.value, default: rf.default, thumb: resolveAssetThumb(rf.value, assetLibrary, accountId) };
      });
      if (fields.length) images.push({ id: block.id, label: blockDisplayLabel(block, type, assetLibrary, accountId), fields });
    }
  }

  // 换图下拉里的素材：通用的和本账号的。
  const assets = images.length
    ? normalizeAssets(assetLibrary)
      .filter(a => a.url && assetAllowedInScope(a, accountId))
      .map(a => ({ id: a.id, label: String(a.label || a.id), thumb: resolveAssetThumb(assetRef(a.id), assetLibrary, accountId) }))
    : [];

  return {
    visible: hasFooter || rows.length > 0 || !!rules || images.length > 0,
    footer: hasFooter ? { enabled: footerOn } : null,
    rules,
    rows,
    offNote: hasFooter && !footerOn,
    images,
    assets,
    _ctx: { baseFooterEnabled: !!base.enabled, baseEnabled, visibility, artifactOverride: cleanArtifacts(artifactOverride), artifactDefaults },
  };
}

// 改「本文显示」：返回新的显隐覆盖（没有例外时是 undefined）。
export function withFooterEnabled(view, checked) {
  const next = cleanVisibility(view._ctx.visibility);
  if (checked === view._ctx.baseFooterEnabled) delete next.enabled;
  else next.enabled = checked ? 'show' : 'hide';
  return finishVisibility(next);
}

export function withBlockEnabled(view, id, checked) {
  const next = cleanVisibility(view._ctx.visibility);
  const blocks = { ...(next.blocks || {}) };
  const base = id in view._ctx.baseEnabled ? view._ctx.baseEnabled[id] : true;
  if (checked === base) delete blocks[id]; else blocks[id] = checked ? 'show' : 'hide';
  if (Object.keys(blocks).length) next.blocks = blocks; else delete next.blocks;
  return finishVisibility(next);
}

// 改作者规则里的文中元素：返回新的文中元素覆盖（没有例外时是 undefined）。
export function withArtifactEnabled(view, id, checked) {
  const next = { ...view._ctx.artifactOverride };
  if (checked === artifactOn(view._ctx.artifactDefaults, id, true)) delete next[id];
  else next[id] = checked ? 'show' : 'hide';
  return Object.keys(next).length ? next : undefined;
}
