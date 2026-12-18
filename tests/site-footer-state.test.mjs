import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FOOTER_LEGACY_STORAGE_KEYS,
  footerPanelSignature,
  footerStateStorageKey,
  readFooterPanelState,
  saveFooterPanelState,
} from '../public/js/site-footer-state.js';
import {
  SITE_BOTTOM_BLOCKS_DEFAULT,
} from '../public/js/footer-segments-defaults.js';

function createStorage(entries = []) {
  const map = new Map(entries);
  const operations = [];
  return {
    getItem(key) {
      operations.push({ type: 'get', key });
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      operations.push({ type: 'set', key, value: String(value) });
      map.set(key, String(value));
    },
    removeItem(key) {
      operations.push({ type: 'remove', key });
      map.delete(key);
    },
    operations() {
      return operations.slice();
    },
    clearOperations() {
      operations.length = 0;
    },
    snapshot() {
      return Object.fromEntries(map.entries());
    },
  };
}

const READY_BLOCKS = Object.freeze({
  ...SITE_BOTTOM_BLOCKS_DEFAULT,
  enabled: true,
});

test('site footer state falls back to SITE_BOTTOM_BLOCKS_DEFAULT without touching storage while rules are not ready', () => {
  const storage = createStorage([
    [FOOTER_LEGACY_STORAGE_KEYS.enabled, '1'],
  ]);
  const initialSnapshot = storage.snapshot();

  for (let i = 0; i < 3; i += 1) {
    storage.clearOperations();
    const state = readFooterPanelState({ storage, accountId: 'ft-default', bottomBlocks: {} });
    assert.equal(state.presetId, 'fbif-original');
    assert.deepEqual(state.presets, SITE_BOTTOM_BLOCKS_DEFAULT.presets);
    assert.deepEqual(state.order, ['tip', 'biz_coop', 'join_group', 'follow_account', 'logo', 'more_info']);
    assert.deepEqual(state.segments, {
      tip: true,
      biz_coop: true,
      join_group: true,
      follow_account: true,
      logo: true,
      more_info: true,
    });
    assert.deepEqual(storage.operations(), [], 'empty bottomBlocks read must not touch storage');
    assert.deepEqual(storage.snapshot(), initialSnapshot);
  }
});

test('site footer state auto-matches preset by sourceName and isRepost, and respects explicit presetId', () => {
  const storage = createStorage();

  const projectState = readFooterPanelState({
    storage,
    accountId: 'ft-default',
    bottomBlocks: READY_BLOCKS,
    sourceName: 'FBIF食品创新展',
    isRepost: false,
  });
  assert.equal(projectState.presetId, 'project-article');
  assert.deepEqual(projectState.order, ['tip', 'follow_expo', 'follow_fbif_mp', 'logo', 'more_info']);
  assert.equal(projectState.segments.tip, false);
  assert.equal(projectState.segments.follow_expo, true);
  assert.equal(projectState.segments.follow_fbif_mp, true);

  const repostState = readFooterPanelState({
    storage,
    accountId: 'ft-default',
    bottomBlocks: READY_BLOCKS,
    isRepost: true,
  });
  assert.equal(repostState.presetId, 'fbif-original');
  assert.equal(repostState.segments.tip, true);

  const explicitState = readFooterPanelState({
    storage,
    accountId: 'ft-default',
    bottomBlocks: READY_BLOCKS,
    presetId: 'repost-simple',
    sourceName: 'FBIF食品创新展',
    isRepost: false,
  });
  assert.equal(explicitState.presetId, 'repost-simple');
  assert.equal(explicitState.segments.biz_coop, true);
  assert.equal(explicitState.segments.join_group, false);
});

test('site footer state isolates overrides per (accountId, presetId) and cleans retired legacy keys once ready', () => {
  const accountId = 'ft-default';
  const storage = createStorage([
    [FOOTER_LEGACY_STORAGE_KEYS.enabled, '0'],
    [FOOTER_LEGACY_STORAGE_KEYS.segments, '{"tip":0}'],
    [`ft.footer.bottom_blocks.override::${accountId}`, '{"override":{}}'],
  ]);

  saveFooterPanelState({
    storage,
    accountId,
    bottomBlocks: READY_BLOCKS,
    presetId: 'fbif-original',
    enabled: true,
    segments: { tip: true, biz_coop: false, join_group: true, follow_account: true, logo: true, more_info: true },
    order: ['tip', 'logo', 'biz_coop', 'join_group', 'follow_account', 'more_info'],
    fields: {},
  });

  for (const key of [...Object.values(FOOTER_LEGACY_STORAGE_KEYS), `ft.footer.bottom_blocks.override::${accountId}`]) {
    assert.equal(storage.getItem(key), null, `${key} should be cleaned once bottom_blocks is ready`);
  }

  const orig = readFooterPanelState({ storage, accountId, bottomBlocks: READY_BLOCKS, presetId: 'fbif-original' });
  assert.equal(orig.segments.biz_coop, false);
  assert.equal(orig.order[1], 'logo');

  const proj = readFooterPanelState({ storage, accountId, bottomBlocks: READY_BLOCKS, presetId: 'project-article' });
  assert.equal(proj.segments.tip, false);
  assert.deepEqual(proj.order, ['tip', 'follow_expo', 'follow_fbif_mp', 'logo', 'more_info']);
});

test('服务端改了某个拖尾方案结构后自动采用新顺序和默认开关，清掉旧稿换图覆盖', () => {
  const storage = createStorage();
  const accountId = 'ft-series';
  const oldMod = {
    schema_version: 2,
    enabled: true,
    active_preset_id: 'series',
    presets: [{
      id: 'series',
      name: '什么是系列',
      tip_mode: 'never',
      order: ['logo'],
      blocks: { logo: { type: 'rich_html', enabled: true } },
    }],
  };
  saveFooterPanelState({
    storage,
    accountId,
    bottomBlocks: oldMod,
    presetId: 'series',
    enabled: false,
    segments: { tip: true, logo: false },
    order: ['tip', 'logo'],
    fields: { logo: { html_lines: ['旧图'] } },
  });

  const nextPreset = {
    id: 'series',
    name: '什么是系列',
    tip_mode: 'never',
    order: ['bd_card', 'logo'],
    blocks: {
      bd_card: { type: 'rich_html', enabled: true },
      logo: { type: 'rich_html', enabled: true },
    },
  };
  const nextMod = {
    schema_version: 2,
    enabled: true,
    active_preset_id: 'series',
    presets: [nextPreset],
  };

  const state = readFooterPanelState({ storage, accountId, bottomBlocks: nextMod });
  assert.equal(state.signature, footerPanelSignature(nextMod, nextPreset));
  assert.deepEqual(state.order, ['tip', 'bd_card', 'logo']);
  assert.deepEqual(state.segments, { tip: false, bd_card: true, logo: true });
  assert.equal(state.enabled, true);
  assert.equal(state.override.overrides.logo.fields, undefined);
});

test('site footer state preserves per-segment fields, strips empty fields, and keeps reloads idempotent', () => {
  const accountId = 'ft-default';
  const storage = createStorage();
  const order = ['tip', 'follow_expo', 'follow_fbif_mp', 'logo', 'more_info'];
  const segments = { tip: false, follow_expo: true, follow_fbif_mp: true, logo: true, more_info: true };
  const fields = {
    follow_expo: { image: '{{asset#ft_footer_group_qr}}' },
    more_info: {},
  };

  const saved = saveFooterPanelState({
    storage,
    accountId,
    bottomBlocks: READY_BLOCKS,
    presetId: 'project-article',
    enabled: true,
    segments,
    order,
    fields,
  });

  assert.deepEqual(saved.overrides.follow_expo, {
    enabled: true,
    fields: { image: '{{asset#ft_footer_group_qr}}' },
  });
  assert.deepEqual(saved.overrides.more_info, { enabled: true }, 'empty fields should be removed before writing');

  const raw = JSON.parse(storage.getItem(footerStateStorageKey(accountId, 'project-article')));
  assert.deepEqual(raw.override.overrides.follow_expo.fields, fields.follow_expo);

  const beforeReload = storage.snapshot();
  storage.clearOperations();
  const reloaded = readFooterPanelState({ storage, accountId, bottomBlocks: READY_BLOCKS, presetId: 'project-article' });

  assert.deepEqual(reloaded.override.overrides.follow_expo.fields, fields.follow_expo);
  assert.deepEqual(reloaded.segments, segments);
  assert.deepEqual(storage.snapshot(), beforeReload, 'reading an already-normalized fields override should not rewrite storage');
  assert.deepEqual(
    storage.operations().filter(op => op.type !== 'get'),
    [],
    'idempotent fields reload should not write or remove keys',
  );

  // Restore default fields without dropping enabled/order
  const restored = saveFooterPanelState({
    storage,
    accountId,
    bottomBlocks: READY_BLOCKS,
    presetId: 'project-article',
    enabled: true,
    segments,
    order,
    fields: { follow_expo: {} },
  });
  assert.equal(restored.overrides.follow_expo.fields, undefined);
  assert.equal(restored.overrides.follow_expo.enabled, true);
  assert.deepEqual(restored.order, order);
});

test('规则未就绪时任何保存都无效，清理按账号覆盖当前、历史和已删除的方案', async () => {
  const { clearFooterPanelStates, saveArticleFooterState } = await import('../public/js/site-footer-state.js');
  const accountId = 'ft-default';
  const storage = createStorage();
  assert.equal(saveFooterPanelState({ storage, accountId }), null);
  assert.equal(saveArticleFooterState({ storage, accountId, bottomBlocks: {} }), null);
  assert.deepEqual(storage.operations(), []);
  const keys = ['fbif-original', 'project-article', 'repost-default', 'custom'].map(id => footerStateStorageKey(accountId, id));
  const other = footerStateStorageKey('ft-series', 'custom');
  for (const k of [...keys, other]) storage.setItem(k, 'old');
  storage.length = 5;
  storage.key = i => [...keys, other][i];
  clearFooterPanelStates({ storage, accountId, bottomBlocks: READY_BLOCKS });
  assert.deepEqual(storage.snapshot(), { [other]: 'old' });
});

test('单篇覆盖仅在本篇草稿中生效，切方案、切转载、换稿、锁图均不串值', async () => {
  const { readArticleFooterState, saveArticleFooterState } = await import('../public/js/site-footer-state.js');
  const opts = { accountId: 'ft-default', bottomBlocks: structuredClone(READY_BLOCKS), sourceName: ' fbif 食品　创新展 ' };
  const state = readArticleFooterState(opts);
  assert.equal(state.presetId, 'project-article');
  assert.equal(state.segments.tip, false);
  const fields = { follow_expo: { image: '{{asset#new_image}}' }, more_info: { html_lines: ['bad'] } };
  const states = saveArticleFooterState({ ...opts, ...state, fields, enabled: false });
  const draft = JSON.parse(JSON.stringify(states));
  const restored = readArticleFooterState({ ...opts, states: draft, isRepost: true });
  assert.equal(restored.enabled, false);
  assert.equal(restored.segments.tip, true);
  assert.deepEqual(restored.override.overrides.follow_expo.fields, fields.follow_expo);
  assert.equal(restored.override.overrides.more_info.fields, undefined);
  assert.equal(readArticleFooterState({ ...opts, states, presetId: 'repost-simple' }).enabled, true);
  assert.equal(readArticleFooterState(opts).enabled, true);
  assert.equal(readArticleFooterState(opts).override.overrides.follow_expo.fields, undefined);
  const preset = state.preset;
  delete preset.blocks.follow_expo.frontend_editable;
  assert.notEqual(footerPanelSignature(opts.bottomBlocks, preset), state.signature);
  assert.equal(readArticleFooterState({ ...opts, states }).override.overrides.follow_expo.fields, undefined);
  const locked = saveArticleFooterState({ ...opts, fields });
  assert.equal(readArticleFooterState({ ...opts, states: locked }).override.overrides.follow_expo.fields, undefined);
  const oldSignature = footerPanelSignature(opts.bottomBlocks, preset);
  preset.tip_mode = 'always';
  assert.notEqual(footerPanelSignature(opts.bottomBlocks, preset), oldSignature);
});
