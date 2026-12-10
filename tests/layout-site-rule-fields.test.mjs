// 回归（2026-12-10）：FoodTalks 规则里公众号参数表外的字段（tip_*、author_*）在网页编辑器和排版接口里被通用整理筛掉，
// 后台改了提示标题颜色，网页预览和接口照旧出默认色，只有发布排版（render.mjs）用上新色。
// 现在两边都经 rule-presets.js engineFlatConfig 按规则身份整理；网页那一半在 frontend/tests/editor-controller.test.tsx。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PARITY = path.join(ROOT, 'tests/fixtures/layout-parity');

test('FoodTalks 规则改了提示标题颜色，排版接口排出来用新色', async () => {
  const rules = JSON.parse(await readFile(path.join(PARITY, 'rules--ft-default.json'), 'utf8'));
  rules.preset.config.tip_title_color = '#123456';
  const { loadLayoutEngine } = await import(path.join(ROOT, 'render-service/layout.mjs'));
  const engine = await loadLayoutEngine({
    publicDir: path.join(ROOT, 'public'),
    fetchRules: async () => JSON.stringify(rules),
    origin: 'http://127.0.0.1:19191',
    build: 'test',
  });
  const out = await engine.layout({ account: 'ft-default', input: { kind: 'text', text: '雀巢宣布收购某植物基品牌\n交易金额未披露。' } });
  assert.match(out.html, /#123456/i);
});
