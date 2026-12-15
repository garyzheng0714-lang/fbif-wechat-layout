import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_RULE_CONFIG,
  FIELD_BY_KEY,
  RULE_MODULE_FIELDS,
  listEditableRuleFields,
} from '../public/js/rule-document.js';

test('rule document owns editable rule field catalog and defaults', () => {
  const keys = listEditableRuleFields().map(field => field.key);

  assert.ok(keys.includes('font_size'));
  assert.ok(keys.includes('muted_color'));
  assert.ok(keys.includes('more_articles_enabled'));
  assert.equal(DEFAULT_RULE_CONFIG.font_size, '15');
  assert.equal(DEFAULT_RULE_CONFIG.muted_color, '#888888');
  assert.equal(FIELD_BY_KEY.get('font_size').label, '正文字号');
  assert.ok(RULE_MODULE_FIELDS.get('theme').has('font_size'));
  assert.ok(RULE_MODULE_FIELDS.get('more_articles').has('more_articles_enabled'));
});

test('rule-presets 对外给的规则字段和默认值就是 rule-document 那一份', async () => {
  const presets = await import('../public/js/rule-presets.js');
  const doc = await import('../public/js/rule-document.js');
  for (const name of ['DEFAULT_RULE_CONFIG', 'FIELD_BY_KEY', 'RULE_MODULE_FIELDS', 'RULE_MODULE_GROUPS', 'RULE_SCHEMA']) {
    assert.equal(presets[name], doc[name], name);
  }
});
