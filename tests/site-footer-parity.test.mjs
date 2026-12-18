// FoodTalks 文章底部拖尾：守住统一多方案 bottom_blocks 主路径的字节级 golden 与多方案自动匹配语义。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ASSET_LIBRARY_DEFAULT,
  SITE_BOTTOM_BLOCKS_DEFAULT,
} from '../public/js/footer-segments-defaults.js';
import { installRenderGlobals } from './helpers/render-env.mjs';

installRenderGlobals();

const template = (await import('../public/js/templates/foodtalks-site.js?siteFooterParity=' + Date.now())).default;
const { createRenderContext } = await import('../public/js/render-context.js');

const GOLDEN_ALL_ON_FOOTER = new URL('./golden/site-footer-parity-all-on.footer.html', import.meta.url);

const ARTICLE = {
  title: '页脚一致性样例',
  blocks: [
    { k: 'txt', runs: [{ type: 'txt', text: '正文用于页脚一致性测试。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '提示：这是页脚一致性测试里的版权提示。' }] },
  ],
};

function renderArticleHtml({ config, data = ARTICLE, isRepost = false }) {
  return template.processBlocks(data, {
    context: createRenderContext({ engineConfig: config }),
    isRepost,
  }).lines.join('\n');
}

function extractFooterHtml(html) {
  const marker = '<p style="text-align: justify;">正文用于页脚一致性测试。</p>\n<p style="text-align: justify;"><br></p>\n';
  assert.ok(html.startsWith(marker), '测试文章正文锚点必须稳定，golden 才只锁页脚输出');
  return html.slice(marker.length);
}

function siteConfig(extra = {}) {
  return {
    ...extra,
    modules: {
      asset_library: ASSET_LIBRARY_DEFAULT,
      bottom_blocks: { ...SITE_BOTTOM_BLOCKS_DEFAULT, enabled: true },
      ...(extra.modules || {}),
    },
  };
}

test('FoodTalks 常规原创 all-on 输出锁定 golden（逐字节一致）', async () => {
  const footerHtml = extractFooterHtml(renderArticleHtml({ config: siteConfig() }));
  const golden = await readFile(GOLDEN_ALL_ON_FOOTER, 'utf8');
  assert.equal(footerHtml, golden, '常规原创 all-on 页脚输出必须与 golden 逐字节一致');
});

test('FoodTalks 单篇全关（enabled=false）不输出提示声明与任何底部区块', () => {
  const html = renderArticleHtml({
    config: siteConfig({
      _bottomBlocksOverride: { enabled: false, show_tip: false, overrides: {} },
    }),
  });
  assert.equal(html, '<p style="text-align: justify;">正文用于页脚一致性测试。</p>');
});

test('FoodTalks 项目推文方案：来源号 FBIF食品创新展 自动命中并抑制提示声明', () => {
  const html = renderArticleHtml({
    config: siteConfig(),
    data: { ...ARTICLE, source_name: 'FBIF食品创新展' },
    isRepost: false,
  });
  const footerHtml = extractFooterHtml(html);
  assert.doesNotMatch(footerHtml, /提示：/, '项目推文原创，不输出提示声明');
  assert.match(footerHtml, /关注FBIF食品创新展/);
  assert.match(footerHtml, /\/assets\/foodtalks-site\/fbif-expo-qr\.jpg/);
  assert.match(footerHtml, /关注FBIF食品饮料创新公众号/);
  assert.match(footerHtml, /\/assets\/foodtalks-site\/fbif-mp-qr\.jpg/);
  assert.match(footerHtml, /FoodTalks logo/);
  assert.match(footerHtml, /点击获取更多/);
  assert.doesNotMatch(footerHtml, /商务合作|加入微信群/);
});

test('FoodTalks 显式切换至转载简版方案：只输出提示声明与商务合作', () => {
  const html = renderArticleHtml({
    config: siteConfig({ _bottomBlocksPresetId: 'repost-simple' }),
    isRepost: true,
  });
  const footerHtml = extractFooterHtml(html);
  assert.match(footerHtml, /提示：/);
  assert.match(footerHtml, /商务合作/);
  assert.doesNotMatch(footerHtml, /加入微信群|关注公众号|FoodTalks logo|点击获取更多/);
});

const txt = text => ({ k: 'txt', runs: [{ type: 'txt', text }] });
const oldImage = id => ({ k: 'img', src: 'https://example.org/' + id + '.jpg' });
const project = { title: '展会指南', source_name: 'FBIF 食品创新展', blocks: [txt('正文段落。')] };

for (const [where, paragraphs] of [
  ['开头', ['提示：现场观众请携带身份证原件。', '正文段落。']],
  ['中间', ['正文。', '提示：现场观众请携带身份证原件。', '下一段。']],
  ['结尾', ['正文。', '提示：现场观众请携带身份证原件。']],
  ['提示单独一段', ['正文。', '提示：', '现场观众请携带身份证原件。']],
]) {
  test('项目原创关闭声明，保留普通提示和正文 ' + where, () => {
    const data = { ...project, blocks: paragraphs.map(txt) };
    const html = renderArticleHtml({ config: siteConfig(), data });
    for (const line of paragraphs) assert.ok(html.includes(line), line);
    assert.match(html, /fbif-expo-qr/);
    assert.doesNotMatch(html, /转载请联系出处|不代表FoodTalks立场/);
  });
}

test('项目转载按最终判定显示出处和两张二维码，后台预览与成品逐字一致', async () => {
  const { renderSiteTipPreviewHtml } = await import('../public/js/templates/foodtalks-site.js');
  const config = siteConfig({ tip_title_color: '#345678', tip_font_size: 18 });
  assert.equal(renderSiteTipPreviewHtml(config, { sourceName: project.source_name, title: project.title }), '');
  const preview = renderSiteTipPreviewHtml(config, { isRepost: true, sourceName: project.source_name, title: project.title });
  assert.match(preview, /#345678/);
  assert.match(preview, /font-size: 18px/);
  const html = renderArticleHtml({ config, isRepost: true, data: { ...project, provenance: { original: false } } });
  assert.ok(html.includes(preview));
  assert.match(html, /本文为转载/);
  assert.match(html, /fbif-expo-qr/);
  assert.match(html, /fbif-mp-qr/);
  const external = renderArticleHtml({ config, isRepost: true, data: { ...project, provenance: { original: false, source: '示例报' } } });
  assert.match(external, /本文为示例报原创/);
  const original = renderArticleHtml({ config, isRepost: true, data: { ...project, provenance: { original: true } } });
  assert.doesNotMatch(original, /提示：/);
  assert.match(original, /fbif-expo-qr/);
});

test('关闭两端对齐时预览与成品声明仍逐字一致', async () => {
  const { renderSiteTipPreviewHtml } = await import('../public/js/templates/foodtalks-site.js');
  const config = siteConfig({ justify_paragraphs: false });
  const options = { isRepost: true, sourceName: project.source_name, title: project.title };
  const preview = renderSiteTipPreviewHtml(config, options);
  assert.match(preview, /本文为转载/);
  assert.doesNotMatch(preview, /text-align: justify/);
  const html = renderArticleHtml({ config, isRepost: true, data: { ...project, provenance: { original: false } } });
  assert.ok(html.includes(preview));
});

test('面板只换图时沿用正文最终转载判定，手动改声明开关仍优先', async () => {
  const { readArticleFooterState, saveArticleFooterState } = await import('../public/js/site-footer-state.js');
  const { siteEngineConfig } = await import('../public/js/engine-config.js');
  const { modules } = siteConfig();
  const opts = { accountId: 'ft-default', bottomBlocks: modules.bottom_blocks, sourceName: project.source_name };
  const fields = { follow_expo: { image: 'https://example.org/article.png' } };
  const states = saveArticleFooterState({ ...opts, fields });
  const footerState = readArticleFooterState({ ...opts, states });
  assert.equal(footerState.segments.tip, false);
  assert.equal(footerState.override.overrides.tip, undefined);
  const config = siteEngineConfig({ modules, footerState });
  const result = template.processBlocks({ ...project, provenance: { original: false } }, {
    context: createRenderContext({ engineConfig: config }), isRepost: true,
  });
  assert.equal(result.siteIsRepost, true);
  assert.equal(result.footerPresetId, 'project-article');
  assert.match(result.lines.join(''), /本文为转载/);
  assert.match(result.lines.join(''), /article\.png/);
  const manual = saveArticleFooterState({ ...opts, fields, segments: { tip: true } });
  const manualConfig = siteEngineConfig({ modules, footerState: readArticleFooterState({ ...opts, states: manual }) });
  assert.match(renderArticleHtml({ config: manualConfig, data: project }), /提示：/);
});

test('单篇可重开已关闭模块，显式声明开关优先，锁图后直接传来的旧覆盖也失效', () => {
  const config = siteConfig({ _bottomBlocksOverride: { enabled: true, overrides: {
    tip: { enabled: true }, follow_expo: { fields: { image: 'https://example.org/stale.png' } },
  } } });
  config.modules.bottom_blocks = structuredClone(SITE_BOTTOM_BLOCKS_DEFAULT);
  config.modules.bottom_blocks.enabled = false;
  delete config.modules.bottom_blocks.presets[1].blocks.follow_expo.frontend_editable;
  const html = renderArticleHtml({ config, data: project });
  assert.match(html, /提示：/);
  assert.match(html, /fbif-expo-qr/);
  assert.doesNotMatch(html, /stale.png/);
  config._bottomBlocksOverride.show_tip = false;
  assert.doesNotMatch(renderArticleHtml({ config, data: project }), /提示：/);
});

test('默认拖尾可改，显式自建原创或转载条件仍有效，来源号优先于转载条件', async () => {
  const { resolveSitePreset, presetDefaultShowTip, normalizeSourceName } = await import('../public/js/blocks/block-merge.js');
  const bb = structuredClone(SITE_BOTTOM_BLOCKS_DEFAULT);
  bb.active_preset_id = 'repost-simple';
  assert.equal(normalizeSourceName(' FBIF 食品　创新展 '), 'fbif食品创新展');
  for (const isRepost of [true, false]) assert.equal(resolveSitePreset(bb, { isRepost }).id, 'repost-simple');
  assert.equal(presetDefaultShowTip({}, false), true);
  assert.equal(presetDefaultShowTip({ tip_mode: 'never' }, true), false);
  bb.presets[0].match_repost = 'repost';
  assert.equal(resolveSitePreset(bb, { isRepost: true }).id, 'fbif-original');
  assert.equal(resolveSitePreset(bb, { isRepost: true, sourceName: project.source_name }).id, 'project-article');
});

const importedProject = { ...project, blocks: [
  txt('关注FBIF食品创新展'), txt('这是正文，须完整保留。'),
  txt('关注FBIF食品创新展'), oldImage('expo-old'), txt('关注FBIF食品饮料创新公众号'), oldImage('mp-old'),
  oldImage('logo-old'), txt('点击获取更多全球食品资讯'),
] };

test('已排项目稿重新导入 FoodTalks 只出一套新二维码', () => {
  const html = renderArticleHtml({ config: siteConfig(), data: importedProject });
  assert.doesNotMatch(html, /-old\.jpg/);
  assert.equal(html.match(/fbif-(?:mp|expo)-qr\.jpg/g)?.length, 2);
  assert.match(html, /这是正文，须完整保留/);
});

test('项目稿转 FoodTalks食品资讯公众号丢弃旧标题、二维码和标志，保留正文同名段', async () => {
  const mp = (await import('../public/js/templates/foodtalks-series.js')).default;
  const { config, behavior } = JSON.parse(await readFile(new URL('../api/testdata/rule-presets/foodtalks-mp-default.json', import.meta.url)));
  const html = mp.processBlocks(importedProject, { context: createRenderContext({ engineConfig: { ...config, behavior } }) }).lines.join('\n');
  assert.doesNotMatch(html, /-old\.jpg|点击获取更多|关注FBIF食品饮料创新公众号/);
  assert.match(html, /这是正文，须完整保留/);
  assert.equal(html.match(/关注FBIF食品创新展/g)?.length, 1);
});
