// rule-document.js — Rule document interface for configurable layout rules.
// This module owns the editable rule field catalog, module grouping, and
// default flat config used by callers and tests. Server-only modules (for
// example fbif_footer) still live behind /api/rules and use code fallbacks.

const assetQuery = new URL(import.meta.url).search;
const {
  SYSTEM_DEFAULT_RECOMMENDED_CARDS,
  normalizeMoreArticleDefaultCards,
} = await import('./more-articles-config.js' + assetQuery);
import { FBIF_CONFIG, RULE_FIELD_LIMITS } from './rule-defaults.gen.js';

// 取值范围和默认值取 Go 内置规则（FBIF）；名称、步长、控件只在网页。
const num = (key, label, step) => ({
  key, label, type: 'number', min: RULE_FIELD_LIMITS[key].min, max: RULE_FIELD_LIMITS[key].max, step, default: FBIF_CONFIG[key],
});
const field = (key, label, type) => ({ key, label, type, default: FBIF_CONFIG[key] });

export const RULE_SCHEMA = Object.freeze([
  {
    id: 'article',
    label: '文章排版',
    fields: Object.freeze([
      num('font_size', '正文字号', 1),
      num('heading_size', '标题字号', 1),
      num('line_height', '行高', 0.05),
      num('letter_spacing', '字间距', 0.002),
      num('paragraph_margin_x', '段落横向边距', 1),
      num('paragraph_gap', '段后间距', 1),
      field('font_family', '字体', 'text'),
      field('text_color', '正文颜色', 'color'),
      field('link_color', '链接颜色', 'color'),
      field('muted_color', '辅助文字颜色', 'color'),
      // Go 内置规则没有这一项，只在网页默认开（差别记在 api/testdata/rule-defaults-drift.json）。
      { key: 'justify_paragraphs', label: '段落两端对齐', type: 'boolean', default: true },
    ]),
  },
  {
    id: 'supporting',
    label: '说明与引用',
    fields: Object.freeze([
      num('caption_font_size', '图片说明字号', 1),
      num('attribution_font_size', '作者来源字号', 1),
      num('blockquote_padding_left', '引用左缩进', 1),
      num('blockquote_border_width', '引用线宽', 1),
      num('md_heading_max_chars', 'Markdown 粗体标题字数上限', 1),
      num('decorative_image_max_px', '小图保持原宽阈值', 10),
    ]),
  },
  {
    id: 'more_articles',
    label: '更多文章',
    fields: Object.freeze([
      field('more_articles_enabled', '启用底部更多文章', 'boolean'),
      num('more_articles_slots', '新文章默认卡片数', 1),
      num('banner_overlay_alpha', '封面遮罩透明度', 0.01),
      num('banner_title_x', '标题 X', 1),
      num('banner_title_y', '标题 Y', 1),
      num('banner_title_width', '标题宽度', 1),
      num('banner_title_box_height', '标题框高度', 1),
      num('banner_title_font_size', '标题字号', 1),
      num('banner_title_line_height', '标题行高', 1),
      num('banner_title_max_lines', '标题最多行数', 1),
    ]),
  },
  {
    id: 'table',
    label: '表格样式',
    fields: Object.freeze([
      field('table_header_bg', '表头底色', 'color'),
      field('table_header_text_color', '表头文字色', 'color'),
      field('table_header_bold', '表头加粗', 'boolean'),
      field('table_border_color', '边框颜色', 'color'),
      num('table_font_size', '表格字号', 1),
      num('table_cell_padding', '单元格内距', 1),
    ]),
  },
  {
    id: 'workflow',
    label: '工作流',
    fields: Object.freeze([
      field('footer_enabled', '默认显示页脚', 'boolean'),
      field('skip_upload', 'DOCX 跳过上传', 'boolean'),
      num('unpublish_window_hours', '发布后可下线时限（小时）', 1),
    ]),
  },
]);

export const FIELD_BY_KEY = new Map(
  RULE_SCHEMA.flatMap(group => group.fields.map(field => [field.key, field]))
);

export const DEFAULT_RULE_CONFIG = Object.freeze(
  {
    ...Object.fromEntries(Array.from(FIELD_BY_KEY.values()).map(field => [field.key, field.default])),
    more_articles_default_cards: normalizeMoreArticleDefaultCards(SYSTEM_DEFAULT_RECOMMENDED_CARDS),
  }
);

export const RULE_MODULE_GROUPS = Object.freeze([
  { id: 'theme', groupIds: Object.freeze(['article']) },
  { id: 'supporting', groupIds: Object.freeze(['supporting']) },
  { id: 'more_articles', groupIds: Object.freeze(['more_articles']) },
  { id: 'table', groupIds: Object.freeze(['table']) },
  { id: 'workflow', groupIds: Object.freeze(['workflow']) },
]);

export const RULE_MODULE_FIELDS = new Map(
  RULE_MODULE_GROUPS.map(moduleGroup => {
    const keys = new Set();
    for (const groupID of moduleGroup.groupIds) {
      const group = RULE_SCHEMA.find(item => item.id === groupID);
      if (!group) continue;
      for (const field of group.fields) keys.add(field.key);
    }
    return [moduleGroup.id, keys];
  })
);

export const SAFE_FONT_FAMILY_RE = /^[A-Za-z0-9\u4e00-\u9fff -]{1,40}$/;

export function listEditableRuleFields() {
  return Array.from(FIELD_BY_KEY.values());
}
