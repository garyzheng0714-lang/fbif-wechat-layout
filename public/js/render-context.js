// render-context.js — 一次排版用的账号与规则（RenderContext）。调用方各自建好，交给 engine.js 和模板：
// 网页编辑器（editor-session.js，从编辑器控制层写的页面全局取）、发布流水线（render-service/render.mjs）、
// 排版接口（render-service/layout.mjs）。模板和内核只读传进来的这一份，同一进程里几篇先后排也互不串。
//   pack          账号包（rule-packs/registry.js 的一项）
//   rawRule       规则原样 { preset, config, behavior }（rule-presets.js activeRuleState）
//   engineConfig  排版配置（engine-config.js mpEngineConfig / siteEngineConfig）
//   overrides     本篇手改：bottomBlocks 底部区块覆盖、footerVisibility 底部显隐、
//                 articleFooterProfile 作者方案、articleArtifact 正文里按作者出的附件显隐
const assetQuery = new URL(import.meta.url).search;
const { ruleConfigFor, ruleBehaviorFor } = await import('./rule-presets.js' + assetQuery);
const { ruleModulesOf } = await import('./engine-config.js' + assetQuery);

export function createRenderContext({ pack = null, rawRule = null, engineConfig = {}, overrides = {} } = {}) {
  return Object.freeze({
    pack: pack || null,
    rawRule: rawRule || null,
    engineConfig: engineConfig || {},
    overrides: Object.freeze({
      bottomBlocks: overrides.bottomBlocks,
      footerVisibility: overrides.footerVisibility,
      articleFooterProfile: overrides.articleFooterProfile,
      articleArtifact: overrides.articleArtifact,
    }),
  });
}

// 同一份账号与规则，换掉其中几项本篇手改（只换 patch 里写了的）。
export function withOverrides(ctx, patch) {
  return createRenderContext({ ...ctx, overrides: { ...ctx.overrides, ...patch } });
}

// 排版读的扁平规则参数、行为（规则后台可配；没有规则用默认）。
export function contextRuleConfig(ctx) {
  return ruleConfigFor(ctx.rawRule);
}

export function contextRuleBehavior(ctx) {
  return ruleBehaviorFor(ctx.rawRule);
}

// 底部区块、素材库、作者方案这些结构化模块读规则原样（扁平参数里没有 .modules）。
export function contextRuleModules(ctx) {
  return ruleModulesOf(ctx.rawRule);
}

// 行为模板里的 {{account.name}} / {{account.id}}：没有账号按 FBIF。
export function contextAccount(ctx) {
  const pack = ctx.pack;
  return {
    name: (pack && pack.behaviorAccountName) || 'FBIF',
    id: (pack && pack.id) || 'fbif',
  };
}
