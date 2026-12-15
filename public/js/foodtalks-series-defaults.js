// foodtalks-series-defaults.js — FoodTalks「什么是」系列排版【降级常量】。
//
// 真相以服务端 /api/rules 的 foodtalks-series 账号 config / config.behavior /
// config.modules.ft_series_materials 为准（规则后台可编辑——红线：规则不硬编码）；
// 这里只是离线 / 接口异常 / 字段缺失时的 fallback，颜色、字号、识别正则、文案、素材取自
// Go 生成的 rule-defaults.gen.js（什么是系列与 FoodTalks食品资讯公众号的内置规则）。
//
// 与 FBIF（wx-theme.css / fbif.js）和 FoodTalks 网站（foodtalks-site.js）物理隔离：
// 本文件不被那两侧 import，也不 import 它们。

import { FOODTALKS_MP_BEHAVIOR, SERIES_BEHAVIOR, SERIES_CONFIG, SERIES_MATERIALS } from './rule-defaults.gen.js';

const pick = (source, keys, map = value => value) => Object.freeze(Object.fromEntries(keys.map(key => [key, map(source[key])])));
const paramDefaults = (behavior, keys) => pick(behavior.params, keys, param => param.default);

// ── 视觉默认（《策划文公众号排版标准》）──
export const SERIES_COLORS = pick(SERIES_CONFIG, ['heading_color', 'text_color', 'muted_color', 'link_color', 'footer_note_color']);

export const SERIES_SIZES = pick(SERIES_CONFIG, [
  'font_size', 'h1_font_size', 'h2_font_size', 'toc_title_size', 'caption_font_size', 'attribution_font_size', 'footer_note_font_size',
], Number);

// 正文行高 / 两端缩进 / 段后空行间距（与 wx-theme.css 默认一致 = 统一观感）。
export const SERIES_LAYOUT = Object.freeze({
  line_height: 1.75,
  margin_x: 8,    // 两端缩进 8（规范《二·全文设置》）
  image_margin_x: 0, // 图片两端缩进：什么是系列满列；规则 image_margin_x 可改（FoodTalks食品资讯与正文同为 8）
  gap: 20,        // 标题前后 / 块间空行
  font_stack: "mp-quote, 'PingFang SC', system-ui, -apple-system, BlinkMacSystemFont, 'Helvetica Neue', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', Arial, sans-serif",
});

// ── 识别正则默认（红线下放：behavior.params.<key>.default，缺省降级到此）──
// 注意：客户端用 new RegExp 编译；服务端可用 (?i) 前缀表达大小写不敏感（compileSeriesRegex 适配）。
export const SERIES_REGEX = paramDefaults(SERIES_BEHAVIOR, [
  'level1_regex', 'level2_regex', 'toc_marker_regex', 'recommended_reading_regex', 'ref_section_regex', 'ref_item_regex',
  'contact_section_regex', 'contact_field_regex', 'tip_label_regex', 'tip_item_regex', 'footer_note_regex', 'biz_coop_replace_regex',
]);

// ── 前置物料剥离默认（红线下放：behavior.params.content_start_signal / front_matter_scan_limit）──
export const SERIES_FRONTMATTER = paramDefaults(SERIES_BEHAVIOR, ['content_start_signal', 'front_matter_scan_limit']);

// ── 行为文案默认（红线下放：behavior.templates.<key>）──
export const SERIES_TEMPLATES = pick(SERIES_BEHAVIOR.templates, ['recommended_reading_note', 'biz_coop_replacement']);

// ── 「FoodTalks食品资讯」公众号排 FoodTalks 网站稿（behavior.params.site_article_layout=true 才用，
// 2026-10-27；见 rule-behavior-foodtalks-series.js adaptSiteArticle）。
export const SITE_ARTICLE_REGEX = paramDefaults(FOODTALKS_MP_BEHAVIOR, [
  'credit_line_regex', 'site_byline_regex', 'site_footer_start_regex', 'site_tip_source_regex', 'own_source_regex',
]);

export const SITE_ARTICLE_TEMPLATES = pick(FOODTALKS_MP_BEHAVIOR.templates, ['source_credit', 'repost_tip', 'original_tip', 'contact_tip']);

// 图注关键词（紧跟图片、或含来源前缀的短段 → 12px 灰居中图注）。
export const SERIES_CAPTION_KEYWORDS = Object.freeze([...SERIES_BEHAVIOR.lists.image_caption_keywords]);

// ── 素材图（站内相对路径，渲染器按 location.origin 解析为绝对地址，复制时自动上传微信 CDN）──
// 一级标题序号图：第 N 个一级标题 → sections[N]。
export const SERIES_SECTIONS = Object.freeze({ ...SERIES_MATERIALS.sections });

// 尾部群二维码：按文章品类选一个（key = 品类中文短名，显示给侧栏选择器）。
export const SERIES_GROUPS = Object.freeze({ ...SERIES_MATERIALS.groups });

// 尾部作者名片：每篇文章选本文作者的名片（key = 名片人名）。
export const SERIES_CARDS = Object.freeze({ ...SERIES_MATERIALS.cards });

// 作者署名别名：文章里写 Ian，素材库沿用既有 Lan 名片。
export const SERIES_AUTHOR_CARD_ALIASES = Object.freeze({ ...SERIES_MATERIALS.author_card_aliases });

// 尾部默认组合（规则后台 footer_default 可改；侧栏每篇可临时覆盖）。
export const SERIES_FOOTER_DEFAULT = pick(SERIES_MATERIALS.footer_default, ['author_card', 'group', 'bd_card']);

// 完整素材模块默认（镜像服务端 config.modules.ft_series_materials）。
export const SERIES_MATERIALS_DEFAULT = Object.freeze({
  sections: SERIES_SECTIONS,
  groups: SERIES_GROUPS,
  cards: SERIES_CARDS,
  author_card_aliases: SERIES_AUTHOR_CARD_ALIASES,
  footer_default: SERIES_FOOTER_DEFAULT,
});
