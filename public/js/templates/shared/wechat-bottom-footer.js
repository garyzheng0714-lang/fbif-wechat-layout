// 公众号两个模板（fbif.js、foodtalks-series.js）的底部区块：engine.loadBaseFooterHtml 经模板的 renderBottomFooter 调这里。
// 规则里没有 bottom_blocks 或关了回 null，engine 退回 footerUrl；否则按本篇 override、原创/转载预设出整段底部。
// 区块怎么画由模板自己给（红线 19：mpBlockRenderers 与系列渲染器各在各的模板侧）。
// 两边有意不同：fbif 先经 prepareBottomBlocksForArticle 套作者方案和本篇显隐（context.overrides 的
// footerVisibility、articleFooterProfile），返回里多带 articleFooterProfile；系列不认这两项。
//   opts          { isRepost, context }：context 是这次排版的 RenderContext（render-context.js），
//                 账号定素材库按哪个号取，overrides.bottomBlocks 是本篇底部区块覆盖
//   modules       这个账号规则原样的 modules（render-context.js contextRuleModules）
//   defaultScope  context 里没有账号时素材库按哪个号取
//   render({ module, override, scope, presetId }) → { html, ...随结果一起返回的字段 }
export function renderWechatBottomFooter({ isRepost, context }, { modules, defaultScope, render }) {
  const bb = modules.bottom_blocks;
  if (!bb || typeof bb !== 'object' || bb.enabled === false) return null;
  const scope = (context.pack && context.pack.id) || defaultScope;
  const override = context.overrides.bottomBlocks;
  // v2 双预设：来源决定原创/转载（v1 模块忽略 presetId，行为不变）。
  const presetId = isRepost ? 'repost' : 'original';
  const { html, ...extra } = render({ module: bb, override, scope, presetId });
  // isV2：engine 据此对 v2 跳过 applyRepostTransform（codex #4）。
  return { html, isV2: Number(bb.schema_version) >= 2, ...extra };
}
