// 网页的规则默认值只由 Go 写（api/rule_defaults_emit.go → public/js/rule-defaults.gen.js，启动期逐字节比对）。
// 这里核两件事：网页兜底确实取自生成文件；改不了的地方（公众号模板 fbif.js / mp-blocks.js 与 wx-theme.css，
// 红线 19 不动）里写死的同一批默认值仍与生成文件一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BODY_FALLBACK_FONTS, FBIF_CONFIG, FOODTALKS_MP_BEHAVIOR, FOODTALKS_SITE_ACCOUNT_ID, MORE_ARTICLES_DEFAULT_CARDS,
  RULE_FIELD_LIMITS, SERIES_BEHAVIOR, SERIES_CONFIG, SERIES_MATERIALS, SITE_FOOTER_LIBRARY, SITE_IMAGE_WIDTH, SITE_RULE_FALLBACK,
} from '../public/js/rule-defaults.gen.js';
import {
  FOOTER_PRESETS_DEFAULT, FOOTER_SEGMENTS_DEFAULT, FOOTER_SEGMENT_ORDER_DEFAULT, SITE_FOOTER_ASSET_SCOPE,
} from '../public/js/footer-segments-defaults.js';
import { SYSTEM_DEFAULT_RECOMMENDED_CARDS } from '../public/js/more-articles-config.js';
import * as series from '../public/js/foodtalks-series-defaults.js';
import { listEditableRuleFields } from '../public/js/rule-document.js';
import { adaptiveImageWidth } from '../public/js/image-width.js';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const fbifFontStack = `mp-quote, 'PingFang SC', ${BODY_FALLBACK_FONTS}`;

test('FoodTalks 页脚库兜底取自生成文件', () => {
  assert.equal(SITE_FOOTER_ASSET_SCOPE, FOODTALKS_SITE_ACCOUNT_ID);
  assert.deepEqual(FOOTER_SEGMENT_ORDER_DEFAULT, SITE_FOOTER_LIBRARY.segment_order);
  assert.deepEqual(plain(FOOTER_SEGMENTS_DEFAULT), SITE_FOOTER_LIBRARY.segments);
  assert.deepEqual(plain(FOOTER_PRESETS_DEFAULT), SITE_FOOTER_LIBRARY.presets);
});

test('更多文章默认卡片取自生成文件', () => {
  assert.deepEqual(plain(SYSTEM_DEFAULT_RECOMMENDED_CARDS), MORE_ARTICLES_DEFAULT_CARDS);
  assert.ok(Object.isFrozen(SYSTEM_DEFAULT_RECOMMENDED_CARDS) && SYSTEM_DEFAULT_RECOMMENDED_CARDS.every(Object.isFrozen));
});

test('什么是系列、FoodTalks食品资讯兜底取自生成文件', () => {
  for (const [key, value] of Object.entries(series.SERIES_COLORS)) assert.equal(value, SERIES_CONFIG[key], key);
  for (const [key, value] of Object.entries(series.SERIES_SIZES)) assert.equal(value, Number(SERIES_CONFIG[key]), key);
  for (const group of [series.SERIES_REGEX, series.SERIES_FRONTMATTER]) {
    for (const [key, value] of Object.entries(group)) assert.equal(value, SERIES_BEHAVIOR.params[key].default, key);
  }
  for (const [key, value] of Object.entries(series.SERIES_TEMPLATES)) assert.equal(value, SERIES_BEHAVIOR.templates[key], key);
  assert.deepEqual([...series.SERIES_CAPTION_KEYWORDS], SERIES_BEHAVIOR.lists.image_caption_keywords);
  for (const [key, value] of Object.entries(series.SITE_ARTICLE_REGEX)) assert.equal(value, FOODTALKS_MP_BEHAVIOR.params[key].default, key);
  for (const [key, value] of Object.entries(series.SITE_ARTICLE_TEMPLATES)) assert.equal(value, FOODTALKS_MP_BEHAVIOR.templates[key], key);
  assert.deepEqual(plain(series.SERIES_MATERIALS_DEFAULT), SERIES_MATERIALS);
  // 侧栏选择器按这个顺序列品类和名片。
  assert.deepEqual(Object.keys(series.SERIES_GROUPS), Object.keys(SERIES_MATERIALS.groups));
  assert.deepEqual(Object.keys(series.SERIES_CARDS), Object.keys(SERIES_MATERIALS.cards));
});

test('规则表单的取值范围和默认值取自生成文件（两端对齐见差别考卷）', () => {
  for (const field of listEditableRuleFields()) {
    if (field.key === 'justify_paragraphs') continue;
    assert.equal(field.default, FBIF_CONFIG[field.key], field.key);
    if (field.type === 'number') assert.deepEqual({ min: field.min, max: field.max }, RULE_FIELD_LIMITS[field.key], field.key);
  }
});

test('网站图宽缺省档位取自生成文件', () => {
  assert.deepEqual(SITE_RULE_FALLBACK[FOODTALKS_SITE_ACCOUNT_ID].config.image, SITE_IMAGE_WIDTH);
  assert.equal(adaptiveImageWidth(1200, 800), SITE_IMAGE_WIDTH.landscape_px);
  assert.equal(adaptiveImageWidth(161, 163), SITE_IMAGE_WIDTH.qr_px);
  assert.equal(adaptiveImageWidth(100, 472), SITE_IMAGE_WIDTH.long_px);
  assert.equal(adaptiveImageWidth(500, 500), SITE_IMAGE_WIDTH.portrait_px);
});

test('公众号模板 fbif.js 写死的表格默认值与 Go 内置规则一致（模板不动，只核对）', () => {
  const fbif = source('public/js/templates/fbif.js');
  const colors = [...fbif.matchAll(/ruleColor\(cfg, '(\w+)', '(#[0-9a-fA-F]{6})'\)/g)];
  assert.equal(colors.length, 3);
  for (const [, key, value] of colors) assert.equal(value.toLowerCase(), FBIF_CONFIG[key].toLowerCase(), key);
  const fontSize = fbif.match(/getRuleNumber\(cfg, 'table_font_size'\) \|\| (\d+)/);
  assert.equal(fontSize[1], FBIF_CONFIG.table_font_size);
  const padding = fbif.match(/padRaw >= 0 \? padRaw : (\d+)/);
  assert.equal(padding[1], FBIF_CONFIG.table_cell_padding);
});

test('公众号正文主题 wx-theme.css 的变量与 Go 内置规则一致（样式表不动，只核对）', () => {
  const css = source('public/css/wx-theme.css');
  const root = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
  const vars = Object.fromEntries([...root.matchAll(/--wx-([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.replace(/\s+/g, ' ').trim()]));
  assert.equal(vars['font-stack'], fbifFontStack);
  delete vars['font-stack'];
  assert.ok(Object.keys(vars).length >= 13);
  for (const [name, value] of Object.entries(vars)) {
    const key = name.replace(/-/g, '_');
    assert.equal(value.replace(/(px|em)$/, '').toLowerCase(), String(FBIF_CONFIG[key]).toLowerCase(), key);
  }
});

test('公众号底部区块 mp-blocks.js 与网页复制内联的字体栈和 Go 一致（模板不动，只核对）', () => {
  const mpBlocks = source('public/js/templates/mp-blocks.js').match(/const FONT_FAMILY = '([^']+)'/)[1];
  assert.equal(mpBlocks.replaceAll('&quot;', "'"), fbifFontStack);
});
