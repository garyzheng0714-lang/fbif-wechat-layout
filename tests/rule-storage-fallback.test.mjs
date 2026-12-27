import test from 'node:test';
import assert from 'node:assert/strict';
import { loadActiveRulePreset, loadLocalRuleConfig, saveLocalRulePreset } from '../public/js/rule-presets.js';

for (const fault of ['存储属性', '旧键读取', '迁移写入', '已迁移标记读取', '正常']) {
  test(`${fault}场景下优先请求服务，断网时仍有可用配置`, async t => {
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    const host = originalWindow || {};
    const descriptor = Object.getOwnPropertyDescriptor(host, 'localStorage');
    if (!originalWindow) globalThis.window = host;
    t.after(() => {
      globalThis.fetch = originalFetch;
      if (descriptor) Object.defineProperty(host, 'localStorage', descriptor);
      else delete host.localStorage;
      if (!originalWindow) delete globalThis.window;
    });
    const values = new Map([
      ['config_fbif', JSON.stringify({ font_size: '17', skip_upload: false })],
      ['skip_upload_migrated_v2', 'true'],
      ['active_rule_fallback_v1::fbif', JSON.stringify({ id: 'cached' })],
    ]);
    const storage = {
      getItem(key) {
        if (fault === '旧键读取' && key === 'footer_enabled') throw new Error('blocked');
        if (fault === '已迁移标记读取' && key === 'skip_upload_restored_v3') throw new Error('blocked');
        return values.get(key) ?? null;
      },
      setItem(key, value) {
        if (fault === '迁移写入') throw new Error('quota');
        values.set(key, value);
      },
    };
    Object.defineProperty(host, 'localStorage', {
      configurable: true,
      get() {
        if (fault === '存储属性') throw new DOMException('blocked', 'SecurityError');
        return storage;
      },
    });
    let calls = 0;
    let offline = false;
    globalThis.fetch = async () => {
      calls++;
      if (offline) throw new Error('offline');
      return Response.json({ preset: { id: 'server', config: { font_size: '18' } } });
    };
    const online = await loadActiveRulePreset();
    assert.equal(calls, 1);
    assert.equal(online.source, 'server');
    assert.equal(online.preset.id, 'server');
    assert.equal(online.preset.config.font_size, '18');
    offline = true;
    const local = await loadActiveRulePreset();
    assert.equal(calls, 2);
    assert.equal(local.source, 'local');
    assert.equal(local.preset.id, fault === '存储属性' ? 'local' : 'cached');
    if (fault !== '存储属性') assert.equal(local.preset.config.font_size, '17');
    assert.equal(typeof local.preset.config.skip_upload, 'boolean');
    if (fault === '已迁移标记读取') assert.equal(local.preset.config.skip_upload, false);
    if (fault === '迁移写入') assert.equal(local.preset.config.skip_upload, true);
    if (fault === '正常') {
      assert.equal(values.get('skip_upload_restored_v3'), 'true');
      saveLocalRulePreset({ config: { skip_upload: false } });
      assert.equal(loadLocalRuleConfig().skip_upload, false);
    } else if (fault === '存储属性' || fault === '迁移写入') {
      assert.equal(saveLocalRulePreset({ id: 'memory', config: {} }).id, 'memory');
    }
  });
}
