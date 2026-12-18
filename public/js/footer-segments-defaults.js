// footer-segments-defaults.js — FoodTalks 底部拖尾前端降级常量与段名称映射。
//
// 真相以服务端 /api/rules 的 config.modules.bottom_blocks 为准（规则后台可编辑）；
// 这里提供离线/接口异常时的兜底默认值（取自 Go 生成的 rule-defaults.gen.js）与通用区块段名称。

import { FOODTALKS_SITE_ACCOUNT_ID, SITE_PROJECT_ASSETS, SITE_BOTTOM_BLOCKS } from './rule-defaults.gen.js';

import { ASSET_LIBRARY_DEFAULT as baseAssets } from './asset-library-defaults.js';
export const ASSET_LIBRARY_DEFAULT = { ...baseAssets, assets: [...baseAssets.assets, ...SITE_PROJECT_ASSETS] };

export const SITE_BOTTOM_BLOCKS_DEFAULT = SITE_BOTTOM_BLOCKS;

// FoodTalks 页脚里的图按这一组素材取：常规版式与什么是系列版式同用。
export const SITE_FOOTER_ASSET_SCOPE = FOODTALKS_SITE_ACCOUNT_ID;

// 页脚各段叫什么：规则后台与编辑器（公众号底部区域、FoodTalks 拖尾）共用这一张表。
const SEGMENT_LABELS = Object.freeze(Object.assign(Object.create(null), {
  tip: '提示声明',
  biz_coop: '商务合作',
  bd_card: 'BD 名片',
  coop_table: '相关合作表',
  join_group: '加入微信群',
  follow_account: '关注公众号',
  follow_expo: '关注FBIF食品创新展',
  follow_fbif_mp: '关注FBIF食品饮料创新公众号',
  logo: '品牌标志',
  more_info: '获取更多内容',
}));

/** 段的中文名；表里没有的（自定义段）原样给键名。 */
export function segmentLabel(key) {
  return hasSegmentLabel(key) ? SEGMENT_LABELS[key] : key;
}

export function hasSegmentLabel(key) {
  return typeof key === 'string' && key in SEGMENT_LABELS;
}
