// 页脚各段叫什么：规则后台（底部区块、页脚内容库）和编辑器（公众号底部区域、FoodTalks 拖尾）共用这一张表。
const LABELS: Record<string, string> = {
  tip: '提示声明',
  biz_coop: '商务合作',
  bd_card: 'BD 名片',
  coop_table: '相关合作表',
  join_group: '加入微信群',
  follow_account: '关注公众号',
  logo: '品牌标志',
  more_info: '获取更多内容',
}

/** 段的中文名；表里没有的（自定义段）原样给键名。 */
export const segmentLabel = (key: string) => LABELS[key] ?? key

/** 表里有这个段的中文名。 */
export const hasSegmentLabel = (key: string) => key in LABELS
