import test from 'node:test';
import assert from 'node:assert/strict';
import { serverRuleConfigDocument } from '../public/js/admin-rule-payload.js';
import { uniqueClientRuleID } from '../public/js/admin-rule-state.js';

test('规则另存为已有名称时避开已有编号', () => {
  const doc = { presets: [{ id: 'demo' }, { id: 'demo-2' }] };
  assert.equal(uniqueClientRuleID('Demo', doc), 'demo-3');
  assert.equal(uniqueClientRuleID('Another', doc), 'another');
});

test('rule admin strips JSON metadata before sending config to the server', () => {
  const config = serverRuleConfigDocument({
    schema_version: 2,
    name: '只属于规则名称输入框',
    description: '只属于说明输入框',
    modules: { theme: { font_size: '16' } },
  });

  assert.deepEqual(config, {
    schema_version: 2,
    modules: { theme: { font_size: '16' } },
  });
});
