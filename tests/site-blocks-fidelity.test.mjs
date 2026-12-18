// site-blocks-fidelity.test.mjs — 守住 FoodTalks 多方案底部区块（bottom_blocks v2）的渲染保真。
// WHY：2026-12-18 彻底退役旧版 fbif_footer 页脚内容库，FoodTalks 底部统一为多方案 bottom_blocks；
// 常规原创/常规转载的 rich_html 区块保持与线上成品逐字节一致（红线 #20），项目推文等新方案走 titled_image 等语义化区块。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SITE_BOTTOM_BLOCKS_DEFAULT, ASSET_LIBRARY_DEFAULT } from '../public/js/footer-segments-defaults.js';
import { renderBottomBlocksHtml } from '../public/js/blocks/block-render.js';
import { siteBlockRenderers } from '../public/js/templates/site-blocks.js';

const ENABLED_SITE_BLOCKS = { ...SITE_BOTTOM_BLOCKS_DEFAULT, enabled: true };

test('常规原创全部启用：完整输出 5 段区块且无未解析素材占位符', () => {
  const out = renderBottomBlocksHtml(
    ENABLED_SITE_BLOCKS,
    { enabled: true, overrides: {} },
    siteBlockRenderers(ASSET_LIBRARY_DEFAULT, 'ft-default'),
    { presetId: 'fbif-original' },
  );
  assert.match(out, /商务合作/);
  assert.match(out, /\/assets\/fbif\/bobo-card\.webp/);
  assert.match(out, /加入微信群/);
  assert.match(out, /关注公众号/);
  assert.match(out, /FoodTalks logo/);
  assert.match(out, /点击获取更多/);
  assert.doesNotMatch(out, /\{\{asset/);
});

test('子集启用（仅 biz_coop + logo）：关闭区块不输出', () => {
  const overrides = {
    biz_coop: { enabled: true },
    join_group: { enabled: false },
    follow_account: { enabled: false },
    logo: { enabled: true },
    more_info: { enabled: false },
  };
  const out = renderBottomBlocksHtml(
    ENABLED_SITE_BLOCKS,
    { enabled: true, overrides },
    siteBlockRenderers(ASSET_LIBRARY_DEFAULT, 'ft-default'),
    { presetId: 'fbif-original' },
  );
  assert.match(out, /商务合作/);
  assert.match(out, /FoodTalks logo/);
  assert.doesNotMatch(out, /加入微信群/);
  assert.doesNotMatch(out, /关注公众号/);
  assert.doesNotMatch(out, /点击获取更多/);
});

test('项目推文方案（titled_image）：输出两张蓝色二维码横幅并支持单篇换图覆盖', () => {
  const out = renderBottomBlocksHtml(
    ENABLED_SITE_BLOCKS,
    { enabled: true, overrides: {} },
    siteBlockRenderers(ASSET_LIBRARY_DEFAULT, 'ft-default'),
    { presetId: 'project-article' },
  );
  assert.match(out, /<p style="color: #01396a; font-size: 20px;"><strong>关注FBIF食品创新展<\/strong><\/p>/);
  assert.match(out, /src="\/assets\/foodtalks-site\/fbif-expo-qr\.jpg"/);
  assert.match(out, /<p style="color: #01396a; font-size: 20px;"><strong>关注FBIF食品饮料创新公众号<\/strong><\/p>/);
  assert.match(out, /src="\/assets\/foodtalks-site\/fbif-mp-qr\.jpg"/);
  assert.match(out, /FoodTalks logo/);
  assert.match(out, /点击获取更多/);
  assert.doesNotMatch(out, /商务合作/);

  const replaced = renderBottomBlocksHtml(
    ENABLED_SITE_BLOCKS,
    {
      enabled: true,
      overrides: {
        follow_expo: {
          enabled: true,
          fields: { image: '{{asset#ft_footer_group_qr}}' },
        },
      },
    },
    siteBlockRenderers(ASSET_LIBRARY_DEFAULT, 'ft-default'),
    { presetId: 'project-article' },
  );
  assert.match(replaced, /6e309987660da9af009b89be08c4aa74ed78\.png/);
  assert.doesNotMatch(replaced, /fbif-expo-qr\.jpg/);
});

test('模块禁用（enabled=false）：区块渲染输出空串', () => {
  const out = renderBottomBlocksHtml(
    ENABLED_SITE_BLOCKS,
    { enabled: false, overrides: {} },
    siteBlockRenderers(ASSET_LIBRARY_DEFAULT, 'ft-default'),
    { presetId: 'fbif-original' },
  );
  assert.equal(out, '');
});

test('网站文字模块与图片区块共用底部语义（v2 单预设）', () => {
  const mod = {
    schema_version: 2, active_preset_id: 'default',
    presets: [{ id: 'default', order: ['tip', 'logo'], blocks: {
      tip: { type: 'text', enabled: true, fields: { content: '商务合作', font_size: 16, text_color: '#396FBC', italic: true, underline: true, align: 'center' } },
      logo: { type: 'image', enabled: true, fields: { image: 'https://static.foodtalks.cn/logo.png' } },
    } }],
  };
  const out = renderBottomBlocksHtml(
    mod,
    { enabled: true, overrides: {} },
    siteBlockRenderers(ASSET_LIBRARY_DEFAULT, 'ft-default'),
  );
  assert.match(out, /商务合作/);
  assert.match(out, /font-size: 16px/);
  assert.match(out, /font-style: italic/);
  assert.match(out, /text-decoration: underline/);
  assert.match(out, /static\.foodtalks\.cn\/logo\.png/);
});

test('网站 rich_html 页脚支持 fields.html_lines 替换素材且默认输出不漂', () => {
  const assetLibrary = {
    ...ASSET_LIBRARY_DEFAULT,
    assets: [
      ...ASSET_LIBRARY_DEFAULT.assets,
      {
        id: 'ft_footer_replacement_logo',
        type: 'image',
        usage: 'custom',
        label: '替换图',
        url: 'https://static.foodtalks.cn/replacement-logo.png',
        scope: 'ft-default',
      },
    ],
  };
  const mod = {
    schema_version: 2,
    enabled: true,
    active_preset_id: 'default',
    presets: [{ id: 'default', order: ['logo'], blocks: {
      logo: {
        type: 'rich_html',
        frontend_editable: true,
        enabled: true,
        fields: {
          html_lines: ['<p><img src="{{asset#ft_footer_logo}}" alt="old" /></p>'],
        },
      },
    } }],
  };

  const defaultOut = renderBottomBlocksHtml(
    mod,
    { enabled: true, overrides: {} },
    siteBlockRenderers(assetLibrary, 'ft-default'),
  );
  const restoredOut = renderBottomBlocksHtml(
    mod,
    { enabled: true, overrides: { logo: { enabled: true } } },
    siteBlockRenderers(assetLibrary, 'ft-default'),
  );
  const replacedOut = renderBottomBlocksHtml(
    mod,
    {
      enabled: true,
      overrides: {
        logo: {
          enabled: true,
          fields: {
            html_lines: ['<p><img src="{{asset#ft_footer_replacement_logo}}" alt="new" /></p>'],
          },
        },
      },
    },
    siteBlockRenderers(assetLibrary, 'ft-default'),
  );

  assert.equal(restoredOut, defaultOut, 'no fields override should keep the existing default/golden path stable');
  assert.match(defaultOut, /e155b7852c10a72f7b73157fdf9c4bf0\.png/);
  assert.match(replacedOut, /replacement-logo\.png/);
  assert.doesNotMatch(replacedOut, /e155b7852c10a72f7b73157fdf9c4bf0\.png/);
});

test('标题配图和单图拒绝未保存的危险值，URL、标题和颜色不会插入额外属性', () => {
  const renderers = siteBlockRenderers(ASSET_LIBRARY_DEFAULT);
  for (const type of ['image', 'titled_image']) {
    for (const image of ['javascript:alert(1)', '/bad/url', '//example.org/a.png', 'data:image/svg+xml;base64,AA==',
      'https://example.org/"onerror="bad', '{{asset#id" onerror="bad}}', 'https://example.org/<img>']) {
      const html = renderers[type]({ title: '标题', image, title_color: '#fff; background:url(javascript:x)' });
      assert.doesNotMatch(html, /<img|onerror|javascript|background:/);
    }
    for (const image of ['/assets/a.png', '/api/doc-cache/example', 'data:image/webp;base64,AA==', 'http://example.org/a.jpg']) {
      assert.match(renderers[type]({ image }), /<img/);
    }
    assert.match(renderers[type]({ image: 'https://example.org/a?b=1&c=2' }), /b=1&amp;c=2/);
  }
  assert.match(renderers.titled_image({ title: '<标题>', title_color: 'rgba(0, 23, 255, .5)' }), /rgba\(0, 23, 255, .5\).*&lt;标题&gt;/);
});

test('自适应二维码不回填素材库宽高；正数宽度同时写属性和样式', () => {
  const { titled_image } = siteBlockRenderers(ASSET_LIBRARY_DEFAULT);
  const image = '{{asset#ft_footer_fbif_expo_qr}}';
  for (const width of [0, '0']) {
    const html = titled_image({ image, width });
    assert.match(html, /fbif-expo-qr\.jpg/);
    assert.doesNotMatch(html, /\s(?:width|height)="|\swidth:\s*\d+px/);
    assert.match(html, /max-width: 100%; height: auto;/);
  }
  for (const width of [undefined, 600, '420']) {
    const html = titled_image({ image, width });
    assert.ok(html.includes('width="' + (width || 600) + '"'));
    assert.ok(html.includes('width: ' + (width || 600) + 'px; max-width: 100%; height: auto;'));
  }
});
