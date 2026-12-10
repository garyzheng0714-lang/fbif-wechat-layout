import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ruleStateAllowsFinalOutput,
  ruleStatusMessage,
  setRuleReadinessState,
} from '../public/js/rule-readiness.js';

test('规则状态没到 resolved 不放行复制；正常短暂加载不出提示', () => {
  const win = {};
  assert.equal(setRuleReadinessState('loading', { win }), 'loading');
  assert.equal(win._activeRuleState, 'loading');
  assert.equal(ruleStateAllowsFinalOutput(win), false);
  assert.equal(ruleStatusMessage('loading'), '');
  assert.equal(ruleStatusMessage('unresolved'), '');
});

test('缓存降级、加载失败给出原因；认不出的状态按失败算', () => {
  const win = {};
  setRuleReadinessState('stale-cache', { win });
  assert.equal(ruleStateAllowsFinalOutput(win), false);
  assert.match(ruleStatusMessage('stale-cache', 'HTTP 503'), /本机缓存.*HTTP 503/);
  assert.match(ruleStatusMessage('failed'), /规则加载失败/);
  assert.equal(setRuleReadinessState('whatever', { win }), 'failed');
});

test('服务端规则 resolved 后放行、提示消失', () => {
  const win = {};
  setRuleReadinessState('failed', { win });
  setRuleReadinessState('resolved', { win });
  assert.equal(ruleStateAllowsFinalOutput(win), true);
  assert.equal(ruleStatusMessage('resolved'), '');
});
