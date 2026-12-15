// footer-segments-defaults.js — 页脚库前端【降级常量】（服务端 /api/rules 无响应时兜底）。
//
// 真相以服务端 /api/rules 的 config.modules.fbif_footer 为准（规则后台可编辑）；
// 这里只是离线/接口异常时的 fallback，取自 Go 生成的 rule-defaults.gen.js。
// 结构对齐服务端：segments[key] = { html_lines: [...] }。

import { FOODTALKS_SITE_ACCOUNT_ID, SITE_FOOTER_LIBRARY } from './rule-defaults.gen.js';

export { ASSET_LIBRARY_DEFAULT } from './asset-library-defaults.js';

export const FOOTER_SEGMENT_ORDER_DEFAULT = [...SITE_FOOTER_LIBRARY.segment_order];

// FoodTalks 页脚里的图按这一组素材取：两个 FoodTalks 账号同用，页脚渲染、后台页脚库、编辑页拖尾都按它。
export const SITE_FOOTER_ASSET_SCOPE = FOODTALKS_SITE_ACCOUNT_ID;

// 页脚各段叫什么：规则后台（底部区块、页脚内容库）和编辑器（公众号底部区域、FoodTalks 拖尾）共用这一张表。
const SEGMENT_LABELS = Object.freeze(Object.assign(Object.create(null), {
  tip: '提示声明',
  biz_coop: '商务合作',
  bd_card: 'BD 名片',
  coop_table: '相关合作表',
  join_group: '加入微信群',
  follow_account: '关注公众号',
  logo: '品牌标志',
  more_info: '获取更多内容',
}));

/** 段的中文名；表里没有的（自定义段）原样给键名。 */
export function segmentLabel(key) {
  return hasSegmentLabel(key) ? SEGMENT_LABELS[key] : key;
}

/** 表里有这个段的中文名。 */
export function hasSegmentLabel(key) {
  return typeof key === 'string' && key in SEGMENT_LABELS;
}

// 段顺序与预设里各段的顺序照网页原来的排法：先「提示声明」，再按 segment_order。
export const FOOTER_SEGMENTS_DEFAULT = Object.fromEntries(FOOTER_SEGMENT_ORDER_DEFAULT.map(key => [
  key, { html_lines: [...SITE_FOOTER_LIBRARY.segments[key].html_lines] },
]));

export const FOOTER_PRESETS_DEFAULT = SITE_FOOTER_LIBRARY.presets.map(preset => ({
  id: preset.id,
  name: preset.name,
  segments: Object.fromEntries(['tip', ...FOOTER_SEGMENT_ORDER_DEFAULT].map(key => [key, preset.segments[key]])),
}));
