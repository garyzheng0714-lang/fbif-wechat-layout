import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAssetRefs } from '../public/js/asset-library.js';

test('resolveAssetRefs: usage 引用命中后替换 src，保留已有尺寸保证默认页脚字节稳定', () => {
  const lines = [
    '<p><img class="mc-img" src="{{asset:qr_group}}" alt="00" width="600" height="267" /></p>',
  ];
  const out = resolveAssetRefs(lines, {
    assets: [{
      id: 'ft_footer_group_qr',
      type: 'image',
      usage: 'qr_group',
      scope: 'global',
      url: 'https://static.foodtalks.cn/image/news/qr.png',
      width: 320,
      height: 120,
    }],
  }, 'ft-default');

  assert.deepEqual(out, [
    '<p><img class="mc-img" src="https://static.foodtalks.cn/image/news/qr.png" alt="00" width="600" height="267" /></p>',
  ]);
});

test('resolveAssetRefs: id 精确引用可为缺尺寸 img 回填 width/height', () => {
  const out = resolveAssetRefs([
    '<p><img src="{{asset#hero_banner}}" alt="" /></p>',
  ], {
    assets: [{
      id: 'hero_banner',
      type: 'image',
      usage: 'banner',
      scope: 'global',
      url: 'https://static.foodtalks.cn/image/news/hero.jpg',
      width: 300,
      height: 120,
    }],
  }, 'ft-default');

  assert.equal(out[0], '<p><img src="https://static.foodtalks.cn/image/news/hero.jpg" alt="" width="300" height="120" /></p>');
});

test('resolveAssetRefs: scope 过滤阻止网站渠道读取公众号专属素材', () => {
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const out = resolveAssetRefs([
      '<p><img src="{{asset:qr_group}}" /></p>',
    ], {
      assets: [{
        id: 'mp_qr',
        type: 'image',
        usage: 'qr_group',
        scope: 'fbif',
        url: 'https://static.foodtalks.cn/image/news/mp-only.png',
      }],
    }, 'ft-default');

    assert.doesNotMatch(out[0], /mp-only/, '网站渠道不能解析 fbif scope 的素材');
    assert.match(out[0], /data:image\/gif/, '未命中时降级透明占位，避免输出原始占位符');
  } finally {
    console.warn = originalWarn;
  }
});

test('resolveAssetRefs: 默认素材库含系列素材且仅 foodtalks-series scope 可见', async () => {
  const { ASSET_LIBRARY_DEFAULT } = await import('../public/js/asset-library-defaults.js');
  const seriesAssets = ASSET_LIBRARY_DEFAULT.assets.filter(asset => asset.id.startsWith('ft_series_'));
  assert.equal(seriesAssets.filter(asset => asset.id.startsWith('ft_series_group_')).length, 18);
  assert.equal(seriesAssets.every(asset => asset.scope === 'foodtalks-series'), true);
});

test('FoodTalks 两个版式共用素材；按来源、开关和换图覆盖核对缺少的素材', async () => {
  const { assetAllowedInScope, findMissingBottomBlockAssets } = await import('../public/js/asset-library.js');
  const { ASSET_LIBRARY_DEFAULT, SITE_BOTTOM_BLOCKS_DEFAULT } = await import('../public/js/footer-segments-defaults.js');
  assert.equal(assetAllowedInScope({ scope: 'ft-series' }, 'ft-default'), true);
  assert.equal(assetAllowedInScope({ scope: 'ft-default' }, 'ft-series'), true);
  assert.equal(assetAllowedInScope({ scope: 'foodtalks-series' }, 'ft-default'), false);
  const mod = structuredClone(SITE_BOTTOM_BLOCKS_DEFAULT);
  const lib = ASSET_LIBRARY_DEFAULT.assets.filter(a => a.id !== 'ft_footer_fbif_expo_qr');
  const check = overrides => findMissingBottomBlockAssets(mod, { overrides }, lib, 'ft-series', { sourceName: 'FBIF 食品创新展' });
  assert.deepEqual(check({}), [{ presetId: 'project-article', blockId: 'follow_expo', assetId: 'ft_footer_fbif_expo_qr' }]);
  assert.deepEqual(check({ follow_expo: { enabled: false } }), []);
  const changed = { follow_expo: { fields: { image: '{{asset#ft_footer_group_qr}}' } } };
  assert.deepEqual(check(changed), []);
  mod.presets[1].blocks.follow_expo.frontend_editable = false;
  assert.equal(check(changed).length, 1);
  assert.deepEqual(findMissingBottomBlockAssets(mod, {}, lib, 'ft-default', {}), []);
  const noLogo = lib.filter(a => a.id !== 'ft_footer_logo');
  assert.deepEqual(findMissingBottomBlockAssets(mod, {}, noLogo, 'ft-default', {}), [{ presetId: 'fbif-original', blockId: 'logo', assetId: 'ft_footer_logo' }]);
});

test('什么是系列缺省或空素材库用内置图，缺图报实际命中的方案', async () => {
  const { findMissingBottomBlockAssets } = await import('../public/js/asset-library.js');
  const mod = { schema_version: 2, enabled: true, active_preset_id: 'default', presets: [{
    id: 'default', order: ['card'], blocks: {
      card: { type: 'image', enabled: true, fields: { image: '{{asset#ft_series_card_eileen}}' } },
    },
  }] };
  const check = (lib, scope = 'foodtalks-series') => findMissingBottomBlockAssets(mod, null, lib, scope, { presetId: 'repost' });
  for (const lib of [undefined, null, {}, [], { assets: [] }]) assert.deepEqual(check(lib), []);
  const expected = [{ presetId: 'default', blockId: 'card', assetId: 'ft_series_card_eileen' }];
  assert.deepEqual(check(undefined, 'foodtalks-mp'), expected);
  assert.deepEqual(check({ assets: [{ id: 'other', url: '/assets/custom.jpg' }] }), expected);
});
