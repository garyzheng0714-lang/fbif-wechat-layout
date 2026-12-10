// 编辑器当前账号的规则（public/js/active-rule.js）：取规则、套进引擎、落本机缓存；账号快速来回切时旧回包不套用（红线 25）。
import test from 'node:test';
import assert from 'node:assert/strict';

const { createActiveRule } = await import('../public/js/active-rule.js');

function defer() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function makeRule({ fallbackTransform, getPack = () => ({ id: 'fbif' }), loadActiveRulePreset, afterHydrate, refreshRuleConsumers } = {}) {
  const calls = { saveLocal: [], saveLocalPreset: [], applied: [], refreshed: [], hydrated: [] };
  const rule = createActiveRule({
    getPack,
    ruleModule: {
      loadActiveRulePreset: loadActiveRulePreset || (async () => ({ source: 'server', preset: { id: 'rule-x', name: '新规则', config: { b: 2 } } })),
      loadLocalRuleConfig: () => ({ local: true }),
      loadLocalRulePreset: () => null,
      saveLocalRuleConfig: (config, acct) => calls.saveLocal.push({ config, acct }),
      saveLocalRulePreset: (preset, acct) => calls.saveLocalPreset.push({ preset, acct }),
      applyActiveRuleConfig: (config, preset) => calls.applied.push(preset.id),
    },
    refreshRuleConsumers: refreshRuleConsumers || (options => { calls.refreshed.push(options); return { status: 'committed' }; }),
    fallbackTransform,
    afterHydrate: afterHydrate || (pack => { calls.hydrated.push(pack.id); }),
  });
  return { rule, calls };
}

test('server 规则落本机缓存前经过渠道 fallbackTransform（公众号存结构化原样）', async () => {
  const transform = (config, preset) => (preset && preset.raw_config) || config;
  const { rule, calls } = makeRule({
    fallbackTransform: transform,
    loadActiveRulePreset: async () => ({ source: 'server', preset: { id: 'rule-x', config: { b: 2 }, raw_config: { raw: true } } }),
  });
  const result = await rule.hydrate('fbif');
  assert.equal(result.stale, false);
  assert.deepEqual(result.previewSync, { status: 'committed' });
  assert.equal(rule.getSource(), 'server');
  assert.deepEqual(calls.saveLocalPreset, [{ preset: { id: 'rule-x', config: { raw: true }, raw_config: { raw: true } }, acct: 'fbif' }]);
  assert.deepEqual(calls.hydrated, ['fbif']);
  assert.deepEqual(calls.refreshed, [{ rerender: true }]);
});

test('本机缓存兜底：没有缓存的规则也带上账号身份', () => {
  const { rule } = makeRule();
  const local = rule.localActiveRulePreset('ft-default');
  assert.equal(local.rule_account_id, 'ft-default');
  assert.equal(local.id, 'local');
  assert.deepEqual(local.config, { local: true });
});

test('本机缓存的规则不再写回缓存，来源记成 local', async () => {
  const { rule, calls } = makeRule({ loadActiveRulePreset: async () => ({ source: 'local', preset: { id: 'local', config: {} } }) });
  await rule.hydrate('fbif', { rerender: false });
  assert.equal(rule.getSource(), 'local');
  assert.equal(calls.saveLocalPreset.length, 0);
  assert.deepEqual(calls.refreshed, [{ rerender: false }]);
});

test('A→B 快速切换且 A 后返：旧 A 不套用、不缓存到 B', async () => {
  let accountID = 'account-a';
  const pending = new Map();
  const { rule, calls } = makeRule({
    getPack: () => ({ id: accountID }),
    loadActiveRulePreset(id) {
      const task = defer();
      pending.set(id, task);
      return task.promise;
    },
  });
  const adoptA = rule.hydrate('account-a', { rerender: false });
  accountID = 'account-b';
  const adoptB = rule.hydrate('account-b', { rerender: true });
  pending.get('account-b').resolve({ source: 'server', preset: { id: 'rule-b', config: { owner: 'B' } } });
  const resultB = await adoptB;
  pending.get('account-a').resolve({ source: 'server', preset: { id: 'rule-a', config: { owner: 'A' } } });
  const resultA = await adoptA;

  assert.equal(resultB.stale, false);
  assert.equal(resultA.stale, true, '后返的 A 必须显式标记为过期');
  assert.equal(resultA.accountID, 'account-a', '返回值保留任务启动时的账号');
  assert.deepEqual(calls.applied, ['rule-b']);
  assert.deepEqual(calls.saveLocalPreset.map(c => c.acct), ['account-b']);
  assert.deepEqual(calls.hydrated, ['account-b']);
  assert.deepEqual(calls.refreshed, [{ rerender: true }]);
});

test('A→B→A：最早的 A 回包不得覆盖新的 A', async () => {
  let accountID = 'account-a';
  const loads = [];
  const { rule, calls } = makeRule({
    getPack: () => ({ id: accountID }),
    loadActiveRulePreset(id) {
      const task = defer();
      loads.push({ id, ...task });
      return task.promise;
    },
  });
  const initialA = rule.hydrate('account-a');
  accountID = 'account-b';
  rule.hydrate('account-b', { rerender: false });
  accountID = 'account-a';
  const latestA = rule.hydrate('account-a', { rerender: false });
  loads[2].resolve({ source: 'server', preset: { id: 'new-a', config: { version: 2 } } });
  await latestA;
  loads[0].resolve({ source: 'server', preset: { id: 'old-a', config: { version: 1 } } });
  const old = await initialA;
  assert.equal(old.stale, true);
  assert.deepEqual(calls.applied, ['new-a']);
});

test('套上规则后的渠道钩子期间账号变了：不重排、标记过期', async () => {
  let accountID = 'account-a';
  const { rule, calls } = makeRule({
    getPack: () => ({ id: accountID }),
    afterHydrate: () => { accountID = 'account-b'; },
  });
  const result = await rule.hydrate('account-a');
  assert.equal(result.stale, true);
  assert.deepEqual(calls.refreshed, []);
});
