// FoodTalks 渲染器排出来、Go 又读回去的样稿（api/testdata/site-readback.json，认法见 api/publish_site_readback.go）。
// 这里现排一遍逐字比；变红说明文末声明或图注、署名样式变了：先跑 go test -run TestSiteReadback 看 Go 还认不认，
// 认才用 GOLDEN_UPDATE=1 重写样稿。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';

function shouldUpdateGolden(value) {
  return value === '1';
}

const UPDATE = shouldUpdateGolden(process.env.GOLDEN_UPDATE);
const fixtureURL = new URL('../api/testdata/site-readback.json', import.meta.url);
const fixture = JSON.parse(await readFile(fixtureURL, 'utf8'));
const rules = JSON.parse(await readFile(new URL('./fixtures/render-service-rules-ft-default.json', import.meta.url), 'utf8'));
rules.preset.config.modules.bottom_blocks.enabled = true;
rules.preset.version = 1;
// 规则拉取桩：必须在 import render.mjs 之前设置。
globalThis.fetch = async () => ({ ok: true, json: async () => rules });
const { renderArticle } = await import('../render-service/render.mjs');

test('Go 读回的 FoodTalks 样稿与渲染器现排逐字一致', async () => {
  for (const c of fixture.cases) {
    const { html } = await renderArticle({
      packId: 'ft-default', title: fixture.title, source: fixture.source, blocks: fixture.blocks,
      isRepost: true, provenance: c.provenance,
    });
    if (UPDATE) {
      c.html = html;
      continue;
    }
    assert.equal(html, c.html, `${c.name}：渲染器输出变了，看过 Go 还认（go test -run TestSiteReadback）再用 GOLDEN_UPDATE=1 重写`);
  }
  if (UPDATE) await writeFile(fixtureURL, JSON.stringify(fixture, null, 2) + '\n');
});

test('只有 GOLDEN_UPDATE=1 可以覆盖 Go 共用样稿', () => {
  for (const value of [undefined, '', '0', 'false', 'true', '01', ' 1 ']) {
    assert.equal(shouldUpdateGolden(value), false, String(value));
  }
  assert.equal(shouldUpdateGolden('1'), true);
});
