// rule-packs/registry.js —公众号排版包注册表。
// 【生成文件】由 `go run . -emit-registry`（npm run gen:registry）从 api/account_catalog.go 生成，请勿手改。
// 账号元数据唯一真相在 accountCatalog()；改账号后跑 npm run gen:registry，启动期一致性校验兜底。

const assetQuery = new URL(import.meta.url).search;
const { parsePath } = await import('./url.js' + assetQuery);

export const DEFAULT_RULE_PACK_ID = 'fbif';

export const RULE_PACKS = Object.freeze({
  fbif: Object.freeze({
    id: 'fbif',
    templateId: 'fbif',
    defaultPresetId: 'default',
    accountName: 'FBIF食品饮料创新',
    previewAccountName: 'FBIF食品饮料创新',
    behaviorAccountName: 'FBIF',
    avatarUrl: 'fbif-avatar.webp',
    footerUrl: 'footer.html',
    location: '上海',
    channel: 'mp',
  }),
  // 独立渲染器；尾部由模板自身渲染，footerUrl 空串；footerPicker=ft-series 驱动侧栏系列尾部选择器。
  'foodtalks-series': Object.freeze({
    id: 'foodtalks-series',
    templateId: 'foodtalks-series',
    defaultPresetId: 'foodtalks-series-default',
    accountName: 'FoodTalks什么是系列',
    previewAccountName: 'FoodTalks什么是系列',
    behaviorAccountName: 'FoodTalks什么是系列',
    avatarUrl: 'fbif-avatar.webp',
    footerUrl: '',
    footerPicker: 'ft-series',
    location: '上海',
    channel: 'mp',
  }),
  // 复用公众号渲染器（templateId=fbif）；footerUrl 空串不追加 FBIF 页脚；avatar 待替换。
  wowfood: Object.freeze({
    id: 'wowfood',
    templateId: 'fbif',
    defaultPresetId: 'wowfood-default',
    accountName: 'WowFood爆品超市',
    previewAccountName: 'WowFood爆品超市',
    behaviorAccountName: 'WowFood爆品超市',
    avatarUrl: 'fbif-avatar.webp',
    footerUrl: '',
    location: '上海',
    channel: 'mp',
  }),
  // FoodTalks 主入口（与公众号物理隔离，红线 #19）；previewAccountName 是基石 62285 的 FBIF 署名而非 FoodTalks。
  'ft-default': Object.freeze({
    id: 'ft-default',
    templateId: 'foodtalks-site',
    defaultPresetId: 'ft-default-v1',
    accountName: 'FoodTalks',
    previewAccountName: 'FBIF食品饮料创新',
    behaviorAccountName: 'FoodTalks',
    avatarUrl: 'foodtalks-logo.svg',
    footerUrl: '',
    variantLabel: '常规资讯',
    location: '',
    channel: 'ft',
  }),
  // FoodTalks 内部「什么是系列」版式方案（parentAccountId=ft-default，左上角菜单不单独列项，对外接口保留 ft-series 兼容）。放 ft-default 之后保证 ft 渠道默认仍是 ft-default（红线#21）。
  'ft-series': Object.freeze({
    id: 'ft-series',
    templateId: 'foodtalks-site',
    defaultPresetId: 'ft-series-v1',
    accountName: 'FoodTalks·什么是系列',
    previewAccountName: 'FoodTalks什么是系列',
    behaviorAccountName: 'FoodTalks',
    avatarUrl: 'foodtalks-logo.svg',
    footerUrl: '',
    parentAccountId: 'ft-default',
    variantLabel: '什么是系列',
    location: '',
    channel: 'ft',
  }),
  // FoodTalks食品资讯公众号：排 FoodTalks 网站稿（《FoodTalks公众号排版规范（新）》，2026-10-27）；复用 foodtalks-series 渲染器，页脚走 bottom_blocks。
  'foodtalks-mp': Object.freeze({
    id: 'foodtalks-mp',
    templateId: 'foodtalks-series',
    defaultPresetId: 'foodtalks-mp-default',
    accountName: 'FoodTalks食品资讯',
    previewAccountName: 'FoodTalks食品资讯',
    behaviorAccountName: 'FoodTalks食品资讯',
    avatarUrl: 'foodtalks-logo.svg',
    footerUrl: '',
    location: '上海',
    channel: 'mp',
  }),
});

export function listRulePacks() {
  return Object.values(RULE_PACKS);
}

export function getRulePacksByChannel(channel) {
  return Object.values(RULE_PACKS).filter(pack => pack.channel === channel);
}

export function getRulePack(id = DEFAULT_RULE_PACK_ID) {
  return RULE_PACKS[id] || RULE_PACKS[DEFAULT_RULE_PACK_ID];
}

const CHANNEL_DEFAULTS = Object.freeze({
  mp: 'fbif',
  ft: 'ft-default',
});

export function getRulePackByPath(pathname) {
  const parsed = parsePath(pathname);
  if (!parsed) return getRulePack(DEFAULT_RULE_PACK_ID);
  const { channel, packId } = parsed;
  if (packId && RULE_PACKS[packId] && RULE_PACKS[packId].channel === channel) {
    return RULE_PACKS[packId];
  }
  const fallbackId = CHANNEL_DEFAULTS[channel];
  if (fallbackId && RULE_PACKS[fallbackId]) {
    return RULE_PACKS[fallbackId];
  }
  return getRulePack(DEFAULT_RULE_PACK_ID);
}
