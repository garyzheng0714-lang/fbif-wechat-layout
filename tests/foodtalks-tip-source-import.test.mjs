import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createUrlImportHandler, fetchedArticlePayload } from '../public/js/editor-shell.js';

// 固定拖尾开关，免得测试依赖某个账号当前选中的方案。
const behaviorURL = new URL('../public/js/rule-behavior-foodtalks.js', import.meta.url).href;
const fixture = [
  "export const resolveSitePreset = () => ({ id: 'fixture' });",
  'export const sanitizeSiteOverride = () => ({});',
  'export const resolveSiteTipState = mod => ({ configured: true, enabled: mod?.enabled !== false });',
].join('\n');
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === behaviorURL && specifier === './blocks/block-merge.js') {
      return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(fixture) };
    }
    return nextResolve(specifier, context);
  },
});
const { default: site } = await import('../public/js/templates/foodtalks-site.js')
  .finally(() => hooks.deregister());

const submitted = 'https://input.example.invalid/article';
const original = 'https://publisher.example.invalid/story';
const base = {
  title: '来源测试', source_name: 'FBIF', blocks: [{ k: 'txt', text: '正文在这里。' }],
};
const repost = { original: false, source: '示例媒体' };

async function fromUrl(overrides = {}) {
  let received;
  const load = createUrlImportHandler({
    fetchImpl: async () => Response.json({ ...base, ...overrides }),
    handleBlocks(data, opts) { received = { data, opts }; },
  });
  assert.equal(await load(submitted), true);
  assert.equal(received.data.source, submitted);
  assert.equal(received.opts.isRepost, true);
  return received;
}

function render({ data, opts }, changes = {}, enabled = true) {
  return site.processBlocks(data, {
    ...opts, ...changes,
    context: { engineConfig: { modules: { bottom_blocks: { enabled } } } },
  });
}

function expectTip(result, href, isRepost = true) {
  assert.equal(result.siteIsRepost, isRepost);
  const line = result.lines.find(s => s.includes('《来源测试》'));
  assert.ok(line, '缺原文标题');
  const link = line.match(/<a\b[^>]*href="([^"]+)"[^>]*>《来源测试》<\/a>/);
  assert.equal(link?.[1] ?? '', href);
}

test('自家号仅声明转载、未列机构时保留纯文字标题', async () => {
  const input = await fromUrl({
    blocks: [...base.blocks, { k: 'txt', text: '*本文为转载文章。' }],
  });
  expectTip(render(input), '');
});

test('后台判为转载时不回链，切回手动原创后可用提交地址', async () => {
  const input = await fromUrl({ provenance: repost });
  expectTip(render(input), '');
  expectTip(render(input, { manualStrategy: 'original', isRepost: false }), submitted, false);
});

test('手动转载优先于后台原创，切换不污染原载荷', async () => {
  const input = await fromUrl({ provenance: { original: true } });
  expectTip(render(input), submitted, false);
  expectTip(render(input, { manualStrategy: 'repost' }), '');
  expectTip(render(input), submitted, false);
});

test('抓取返回的原文地址经导入后出现在标题链接中', async () => {
  const input = await fromUrl({ provenance: repost, original_source_url: '  ' + original + ' ' });
  expectTip(render(input), original);
  assert.equal(input.data.original_source_url, original);
});

test('非 HTTP 原文不使自家转载回退到提交链接', async () => {
  const input = await fromUrl({ provenance: repost, original_source_url: 'about:blank' });
  expectTip(render(input), '');
});

test('自家号转载不链到缺少主机的原文地址，切换策略后仍按有效地址回退', async () => {
  const input = await fromUrl({ provenance: repost, original_source_url: 'https://' });
  expectTip(render(input), '');
  expectTip(render(input, { manualStrategy: 'original', isRepost: false }), submitted, false);
  expectTip(render(input, { manualStrategy: 'repost' }), '');
});

test('自家号已声明外部来源时也不链接无法解析的原文地址', async () => {
  const input = await fromUrl({
    provenance: repost, original_source_url: 'https://publisher.example.invalid:bad/story',
    blocks: [...base.blocks, { k: 'txt', text: '来源：示例媒体' }],
  });
  expectTip(render(input), '');
});

test('外部媒体原文地址无法解析时仍可使用有效的提交页', async () => {
  const input = await fromUrl({
    source_name: '外部周刊', provenance: repost, original_source_url: 'https://bad host.invalid/story',
  });
  expectTip(render(input), submitted);
});

test('直接放在 source 的原文也须可解析，有效链接保留原写法', () => {
  const valid = 'HTTP://Publisher.example.invalid:80/Story?id=2#read';
  for (const source of [valid, 'https://']) {
    const data = { ...base, source, provenance: repost };
    expectTip(render({ data, opts: { isRepost: true } }), source === valid ? valid : '');
  }
});

test('外部媒体提交页仍可作来源', async () => {
  const input = await fromUrl({ source_name: '外部周刊', provenance: repost });
  expectTip(render(input), submitted);
});

test('已解析原文直接放在 source 时不能当作用户提交的转载页', () => {
  const data = { ...base, source: original, provenance: repost };
  expectTip(render({ data, opts: { isRepost: true } }), original);
});

test('未标记的旧载荷中，正文明确声明外部来源仍不链回自家页', () => {
  const data = {
    ...base, source: submitted, blocks: [...base.blocks, { k: 'txt', text: '来源：示例媒体' }],
  };
  expectTip(render({ data, opts: { isRepost: true } }), '');
});

test('输入的原文地址无有效字符串时不增加该字段', () => {
  assert.equal('original_source_url' in fetchedArticlePayload({ ...base, original_source_url: '  ' }), false);
  assert.equal('original_source_url' in fetchedArticlePayload({ ...base, original_source_url: [original] }), false);
});

test('关闭提示时不生成标题或原文链接', async () => {
  const input = await fromUrl({ provenance: repost, original_source_url: original });
  const result = render(input, {}, false);
  assert.equal(result.siteIsRepost, true);
  assert.doesNotMatch(result.lines.join('\n'), /《来源测试》|publisher\.example\.invalid/);
});

test('自家号转载地址与原文相同时不回链', async () => {
  const input = await fromUrl({
    provenance: repost, original_source_url: '  ' + submitted + ' ',
    blocks: [...base.blocks, { k: 'txt', text: '来源：示例媒体' }],
  });
  expectTip(render(input), '');
});

test('无来源账号时维持普通导入的载荷', async () => {
  const input = await fromUrl({ source_name: '' });
  assert.equal('submitted_source_url' in input.data, false);
});

test('原文地址比较忽略页内定位、主机大小写和默认端口，保留路径和查询串', async () => {
  for (const [url, same] of [
    [submitted + '#read', true],
    ['https://INPUT.example.invalid:443/article', true],
    [submitted + '?id=2', false],
    ['https://input.example.invalid/Article', false],
  ]) {
    const input = await fromUrl({
      provenance: repost, original_source_url: url,
      blocks: [...base.blocks, { k: 'txt', text: '来源：示例媒体' }],
    });
    expectTip(render(input), same ? '' : url);
  }
});

test('原文地址必须显式包含主机，外部转载仍可回退到提交页', async () => {
  for (const url of ['https:///story', 'https://./story', 'https://../story', 'https:///publisher.example.invalid/story']) {
    const data = { provenance: repost, original_source_url: url };
    expectTip(render(await fromUrl(data)), '');
    expectTip(render(await fromUrl({ ...data, source_name: '外部周刊' })), submitted);
    expectTip(render({ data: { ...base, source: url, provenance: repost }, opts: { isRepost: true } }), '');
  }
});

test('有主机的地址保留尾点、端口和原始写法', async () => {
  for (const url of ['HTTP://Publisher.example.invalid.:80/Story#read', 'https://story/']) {
    expectTip(render(await fromUrl({ provenance: repost, original_source_url: url })), url);
  }
});
