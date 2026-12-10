import test from 'node:test';
import assert from 'node:assert/strict';
import { articleFooterDefaultsSeedForAccount, articleFooterDefaultsFromPreset, normalizeArticleFooterDefaultsData } from '../public/js/admin-article-footer-defaults.js';

test('文章默认方案新建规则按账号 seed：只有 FBIF 默认启用 Mote 方案', () => {
  const fbif = articleFooterDefaultsSeedForAccount('fbif');
  assert.equal(fbif.enabled, true);
  assert.deepEqual(fbif.profiles[0].block_visibility, { byline: false, more_articles: true });
  assert.deepEqual(fbif.profiles[0].artifact_visibility, { mote_ref_author_card: false });
  assert.equal(fbif.profiles[0].subheading_size, '16');

  for (const account of ['wowfood', 'foodtalks-series', 'ft-default', 'ft-series']) {
    const seeded = articleFooterDefaultsSeedForAccount(account);
    assert.equal(seeded.enabled, false, `${account} 不应继承 FBIF 的 Mote 作者默认`);
    assert.deepEqual(seeded.profiles, []);
  }
});

test('非 FBIF 空文章默认方案在读取、启用时不补入 Mote', () => {
  const seed = articleFooterDefaultsSeedForAccount('wowfood');
  const preset = { config: { modules: { article_footer_defaults: seed } } };
  const working = articleFooterDefaultsFromPreset(preset);
  working.enabled = true;
  assert.equal(seed.enabled, false);
  const normalized = normalizeArticleFooterDefaultsData(working);
  assert.equal(normalized.enabled, true);
  assert.deepEqual(normalized.profiles, []);
  assert.deepEqual(normalized.author_aliases, {});
});
