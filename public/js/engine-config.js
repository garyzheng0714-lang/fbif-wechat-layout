// 把当前规则（扁平参数 + 行为 + 模块开关）拼成排版引擎的渲染配置（RenderContext.engineConfig，见 render-context.js）。
// 编辑器（frontend/src/editor/controller.ts）拿页面上的现状调；接口排版（render-service/layout.mjs）拿「新导入、没手改过」的状态调，
// 两边因此逐字一样。
const assetQuery = new URL(import.meta.url).search;
const { pickActivePreset } = await import('./blocks/block-merge.js' + assetQuery);

// 公众号：扁平参数 + 服务端行为；页脚由模板按 bottom_blocks 自己出。
export function mpEngineConfig({ flat, behavior }) {
  return {
    ...flat,
    behavior: behavior || {},
  };
}

// 服务端激活规则的原始 config：含 normalizeRuleConfig 不认的账号专属参数（系列模板的 h1_font_size 等）
// 与结构化模块（素材库、底部区块）。normalizeRuleConfig 只重建通用字段，这些会被丢掉。
export function ruleConfigOf(activeConfig) {
  const ac = activeConfig || {};
  let cfg = (ac.preset && (ac.preset.raw_config || ac.preset.config)) || ac.config || {};
  if (cfg && cfg.config && cfg.config.modules) cfg = cfg.config; // 兼容 schema_version 2 嵌套
  return (cfg && typeof cfg === 'object') ? cfg : {};
}

export function ruleModulesOf(activeConfig) {
  const cfg = ruleConfigOf(activeConfig);
  return (cfg.modules && typeof cfg.modules === 'object') ? cfg.modules : {};
}

function disabledFooterSegments(segments, order = []) {
  const next = {};
  for (const key of ['tip', ...order, ...Object.keys(segments || {})]) {
    if (key) next[key] = 0;
  }
  return next;
}

function footerSegmentEnabledForBlock(id, block, effectiveSegments, footerEnabled) {
  if (!footerEnabled) return false;
  if (effectiveSegments && Object.prototype.hasOwnProperty.call(effectiveSegments, id)) {
    return !!effectiveSegments[id];
  }
  return !(block && block.enabled === false);
}

// FoodTalks：扁平参数（muted_color 等）并入顶层，底部拖尾完全走统一 bottom_blocks 多方案模型。
//   footerState    编辑器（site-footer-state.js readArticleFooterState）传入的当前方案与开关；无界面排版（layout.mjs）不传则按规则自动匹配方案
//   segmentFields  本篇手改过的块字段（{块ID: fields}，含换图与 BD 名片），没换过传 {}
export function siteEngineConfig({
  flat,
  prevModules = {},
  behavior,
  modules,
  footerState = null,
  segmentFields = {},
}) {
  const serverAssets = (modules.asset_library && typeof modules.asset_library === 'object') ? modules.asset_library : {};
  const serverBottomBlocks = modules.bottom_blocks;
  let bottomBlocksOverride;
  let bottomBlocksPresetId = '';

  if (footerState && serverBottomBlocks && typeof serverBottomBlocks === 'object') {
    const footerEnabled = !!footerState.enabled;
    const footerActiveSegments = footerState.segments || {};
    const footerOrder = Array.isArray(footerState.order) ? footerState.order : [];
    const effectiveFooterSegments = footerEnabled ? footerActiveSegments : disabledFooterSegments(footerActiveSegments, footerOrder);
    bottomBlocksPresetId = String(footerState.presetId || '');
    const bbActive = pickActivePreset(serverBottomBlocks, bottomBlocksPresetId);
    const bbOrder = Array.isArray(bbActive.order) ? bbActive.order : [];
    const bbBlocks = bbActive && typeof bbActive.blocks === 'object' ? bbActive.blocks : {};
    const overrides = {};
    for (const id of bbOrder) {
      if (id === 'tip') continue;
      overrides[id] = { enabled: footerSegmentEnabledForBlock(id, bbBlocks[id], effectiveFooterSegments, footerEnabled) };
      const fields = segmentFields[id] ?? footerState.override?.overrides?.[id]?.fields;
      if (bbBlocks[id]?.frontend_editable === true && fields && Object.keys(fields).length) {
        overrides[id].fields = fields;
      }
    }
    // 面板可能早于正文来源判定。未手改的声明开关交给排版时的最终原创/转载结论。
    const tip = effectiveFooterSegments.tip;
    bottomBlocksOverride = {
      enabled: footerEnabled,
      ...(tip == null || !!tip === footerState.defaultShowTip ? {} : { show_tip: !!tip }),
      overrides,
    };
    if (footerOrder.length) {
      bottomBlocksOverride.order = footerOrder.filter(k => k !== 'tip');
    }
  }

  return {
    ...flat,
    behavior: behavior || {},
    ...(bottomBlocksPresetId ? { _bottomBlocksPresetId: bottomBlocksPresetId } : {}),
    ...(bottomBlocksOverride ? { _bottomBlocksOverride: bottomBlocksOverride } : {}),
    modules: {
      ...prevModules,
      asset_library: serverAssets,
      ...(serverBottomBlocks && typeof serverBottomBlocks === 'object' ? { bottom_blocks: serverBottomBlocks } : {}),
      // 网站渠道 h2 默认不输出 mctoc 锚点 id —— FoodTalks 后台生成目录时会自己加
      // （用户 2026-05-30 确认），基石 news/62285 的 h2 也不带 id。默认关，避免与后台冲突。
      mctoc: prevModules.mctoc || { enabled: false },
    },
  };
}
