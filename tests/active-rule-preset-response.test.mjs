import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// 只替换请求边界，响应解析、本地读写和预设归一化走实际模块。
const moduleURL = new URL('../public/js/rule-presets.js', import.meta.url).href;
const mockURL = 'data:text/javascript,' + encodeURIComponent(
  'export const fetchWithTimeout = (...args) => globalThis.fetch(...args);'
);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === moduleURL && specifier === './fetch-timeout.js') {
      return { shortCircuit: true, url: mockURL };
    }
    return nextResolve(specifier, context);
  },
});
const rules = await import(moduleURL).finally(() => hooks.deregister());

function request(t, response) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const store = new Map();
  const localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: key => store.delete(key),
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });
  t.mock.method(globalThis, 'fetch', async () => response);
  t.mock.method(console, 'warn', () => {});
  const account = 'test-active';
  rules.saveLocalRulePreset({ id: 'cached', name: '已缓存', config: {}, behavior: {} }, account);
  const fallback = rules.loadLocalRulePreset(account);
  assert.equal(fallback.id, 'cached');
  return { account, fallback };
}

async function expectLocal(t, response) {
  const { account, fallback } = request(t, response);
  const result = await rules.loadActiveRulePreset(account);
  assert.equal(result.source, 'local');
  assert.deepEqual(result.preset, fallback);
  assert.ok(result.error);
}

test('204 无正文不能给缓存标记服务端来源', t => expectLocal(t, new Response(null, { status: 204 })));
test('200 但 JSON 不完整时回退', t => expectLocal(t, new Response('{"preset":')));
test('缺少 preset 时回退', t => expectLocal(t, Response.json({ status: 'ok' })));
test('preset 为 null 时回退', t => expectLocal(t, Response.json({ preset: null })));
test('不能将数组展开为服务端预设', t => expectLocal(t, Response.json({ preset: [{ id: 'bad' }] })));
test('不能将字符串展开为服务端预设', t => expectLocal(t, Response.json({ preset: 'invalid' })));
test('HTTP 错误仍保留本地降级', t => expectLocal(t, Response.json({ error: '故障' }, { status: 500 })));

test('正常响应使用服务端规则并保留原始配置和账号', async t => {
  const preset = { id: 'remote', config: { modules: { custom: { enabled: true } } }, behavior: {} };
  const { account } = request(t, Response.json({ preset }));
  const result = await rules.loadActiveRulePreset(account);
  assert.equal(result.source, 'server');
  assert.equal(result.preset.id, preset.id);
  assert.equal(result.preset.rule_account_id, account);
  assert.deepEqual(result.preset.raw_config, preset.config);
  assert.deepEqual(result.preset.config.modules, preset.config.modules);
});
