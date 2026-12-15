// 网页手写默认和 Go 内置默认值还不一样的地方（api/testdata/rule-defaults-drift.json，用户裁定先不统一）。
// 这里核每条的 js 值仍是网页今天的值，并核把 go 值套上去后两边再无别的差别；go 值由 Go 测试核。
// Go 这边的整份值取自 Go 生成的文件：规则快照 api/testdata/rule-presets/default.json 和 rule-defaults.gen.js。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ASSET_LIBRARY_DEFAULT } from '../public/js/asset-library-defaults.js';
import { DEFAULT_BEHAVIOR } from '../public/js/rule-behavior.js';
import { DEFAULT_RULE_CONFIG, RULE_MODULE_FIELDS, listEditableRuleFields } from '../public/js/rule-document.js';
import { FBIF_CONFIG, RULE_FIELD_LIMITS } from '../public/js/rule-defaults.gen.js';

const exam = JSON.parse(readFileSync(new URL('../api/testdata/rule-defaults-drift.json', import.meta.url), 'utf8'));
const fbifSnapshot = JSON.parse(readFileSync(new URL('../api/testdata/rule-presets/default.json', import.meta.url), 'utf8'));

const plain = value => JSON.parse(JSON.stringify(value));
const withoutKey = (object, key) => { const out = { ...object }; delete out[key]; return out; };
const assetView = lib => ({
  schema_version: lib.schema_version,
  asset_ids: lib.assets.map(asset => asset.id),
  assets_by_id: Object.fromEntries(lib.assets.map(asset => [asset.id, asset])),
});
const numberLimits = () => Object.fromEntries(listEditableRuleFields()
  .filter(field => field.type === 'number')
  .map(field => [field.key, { max: field.max, min: field.min }]));

function valueAt(value, path) {
  let current = value;
  for (const step of path) {
    if (current == null || typeof current !== 'object' || !(step in current)) return null;
    current = current[step];
  }
  return current === undefined ? null : current;
}

function setAt(value, path, next) {
  let current = value;
  for (const step of path.slice(0, -1)) {
    if (current[step] == null) current[step] = typeof step === 'number' ? [] : {};
    current = current[step];
  }
  const last = path[path.length - 1];
  if (next === null) delete current[last];
  else current[last] = plain(next);
}

const views = {
  asset_library: () => ({ js: assetView(ASSET_LIBRARY_DEFAULT), go: assetView(fbifSnapshot.config.modules.asset_library) }),
  fbif_behavior: () => ({ js: DEFAULT_BEHAVIOR, go: fbifSnapshot.behavior }),
  rule_form: () => ({
    js: {
      module_fields: Object.fromEntries([...RULE_MODULE_FIELDS].map(([module, keys]) => [module, [...keys]])),
      defaults: withoutKey(DEFAULT_RULE_CONFIG, 'more_articles_default_cards'),
      limits: numberLimits(),
    },
    go: {
      // 平铺模块字段表网页不用，Go 这边的值只记在考卷里（Go 测试核）。
      module_fields: valueAt(exam.items.find(item => item.id === 'rule_form').diffs.find(d => d.path.join('.') === 'module_fields'), ['go']),
      defaults: withoutKey(FBIF_CONFIG, 'more_articles_default_cards'),
      limits: RULE_FIELD_LIMITS,
    },
  }),
};

for (const item of exam.items) {
  if (item.id === 'article_footer_defaults') continue; // 规则后台 TS 那份由 frontend/tests/rule-defaults-drift.test.ts 核
  test(`规则默认值差别考卷：${item.id}`, () => {
    assert.ok(views[item.id], `网页认不出的条目：${item.id}`);
    const { js, go } = views[item.id]();
    const patched = plain(js);
    for (const d of item.diffs) {
      assert.deepEqual(valueAt(plain(js), d.path), d.js, `${item.id} ${JSON.stringify(d.path)}：网页今天的值和考卷不一样`);
      assert.deepEqual(valueAt(plain(go), d.path), d.go, `${item.id} ${JSON.stringify(d.path)}：Go 生成文件里的值和考卷不一样`);
      setAt(patched, d.path, d.go);
    }
    assert.deepEqual(patched, plain(go), `${item.id}：还有考卷没记的差别`);
  });
}

test('规则默认值差别考卷：每条都写了用在哪、看不看得出', () => {
  for (const item of exam.items) {
    for (const key of ['go_source', 'js_source', 'used_by', 'visible']) assert.ok(item[key], `${item.id} 缺 ${key}`);
    assert.ok(item.diffs.length > 0, `${item.id} 已经没差别了，删掉这一条`);
  }
});
