// 公众号成品里每段字都要套公众号编辑器认的两层：<span leaf=""> 里 <span textstyle="">（写法只在
// public/js/templates/shared/wechat-text.js）。漏了的字粘进后台先显示正常，过一阵编辑器重整文档就
// 整篇变回默认 17 号字、加粗没了。2026-04 只给 FBIF 模板修了，2026-11-30 FoodTalks食品资讯用的
// 系列模板没跟上又出了一次——所以这里按注册表把所有公众号账号都考一遍，以后新加的号自动在内。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHTML } from 'linkedom';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'tests/fixtures');
const PARITY = path.join(FIXTURES, 'layout-parity');

const { getRulePacksByChannel } = await import(path.join(ROOT, 'public/js/rule-packs/registry.js'));
const { loadLayoutEngine } = await import(path.join(ROOT, 'render-service/layout.mjs'));
const { mpBlockRenderers } = await import(path.join(ROOT, 'public/js/templates/mp-blocks.js'));
const engine = await loadLayoutEngine({
  publicDir: path.join(ROOT, 'public'),
  fetchRules: account => readFile(path.join(PARITY, `rules--${account}.json`), 'utf8'),
  origin: 'http://127.0.0.1:19191',
  build: 'test',
});

const fetched = JSON.parse(await readFile(path.join(PARITY, 'url.fetch.json'), 'utf8'));
const ARTICLE_URL = 'https://mp.weixin.qq.com/s/US1JYCoxRt-3WRgchINBDQ';
const INPUTS = {
  docx: async () => ({ kind: 'docx', title: 'tea-pyramid', file_name: 'tea-pyramid.docx', docx_base64: (await readFile(path.join(FIXTURES, 'tea-pyramid.docx'))).toString('base64') }),
  'docx-list': async () => ({ kind: 'docx', title: 'feishu-ordered-list', file_name: 'feishu-ordered-list.docx', docx_base64: (await readFile(path.join(FIXTURES, 'feishu-ordered-list.docx'))).toString('base64') }),
  markdown: async () => ({ kind: 'markdown', file_name: 'layout-sample.md', text: await readFile(path.join(FIXTURES, 'layout-sample.md'), 'utf8') }),
  text: async () => ({ kind: 'text', text: '雀巢宣布收购某植物基品牌\n交易金额未披露，预计明年完成交割。\n双方表示将继续保留原品牌团队。' }),
  url: async () => ({
    kind: 'blocks', title: fetched.title, source: ARTICLE_URL, source_name: fetched.source_name || '', byline: fetched.byline || '',
    blocks: fetched.blocks, fetch_meta: { title: fetched.title, source: ARTICLE_URL, source_name: fetched.source_name || '' },
  }),
};

// 成品里没套 leaf + textstyle 的字（表格单元格除外：表格由共享表格渲染器出，另有存活契约）。
function textsOutsideLeaf(html) {
  const { document } = parseHTML('<!doctype html><html><body>' + html + '</body></html>');
  const walker = document.createTreeWalker(document.body, 4);
  const bad = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.replace(/[\s ]/g, '');
    if (!text) continue;
    const el = n.parentElement;
    if (el.closest('table')) continue;
    const leaf = el.closest('[leaf]');
    const styled = el.closest('[textstyle]');
    // 带样式的字必须落在 textstyle 里、textstyle 又在 leaf 里；只套 leaf 的是没样式的裸字（与编辑器自己一样）。
    if (!leaf || (styled && !leaf.contains(styled)) || (!styled && el !== leaf && !el.closest('a'))) bad.push(text.slice(0, 24));
  }
  return bad;
}

const mpAccounts = getRulePacksByChannel('mp').map(pack => pack.id);

test('注册表里的公众号账号都在考：至少有 FBIF 和 FoodTalks食品资讯', () => {
  assert.ok(mpAccounts.includes('fbif') && mpAccounts.includes('foodtalks-mp'), mpAccounts.join(','));
});

for (const account of mpAccounts) {
  for (const [id, carrier] of Object.entries(INPUTS)) {
    test(`公众号每段字都套 leaf + textstyle：${account} × ${id}`, async () => {
      const out = await engine.layout({ account, title: '', repost: null, input: await carrier() });
      const bad = textsOutsideLeaf(out.html);
      assert.deepEqual(bad, [], `${account} × ${id} 有 ${bad.length} 段字没套公众号编辑器认的两层，粘进后台会被清成默认 17 号`);
    });
  }
}

test('底部富文本、多行文字、更多文章标题也套 leaf + textstyle，链接在 leaf 里', () => {
  const { document } = parseHTML('<!doctype html><html><body></body></html>');
  const renderers = mpBlockRenderers({}, 'global', {
    parseDoc: html => parseHTML('<!doctype html><html><body>' + html + '</body></html>').document.body,
  });
  const rich = renderers.text({ html: '<p style="color: #888888;">提示：<strong>加粗</strong> <a href="https://www.foodtalks.cn/">链接</a></p>裸字<ul><li>一条</li></ul>' });
  const plain = renderers.text({ content: '第一行\n第二行', bold: true });
  const more = renderers.more_articles({ title: '更多文章' });
  for (const html of [rich, plain, more]) assert.deepEqual(textsOutsideLeaf(html), [], html);
  assert.match(rich, /<span leaf="" style="[^"]*"><a href="https:\/\/www\.foodtalks\.cn\/"[^>]*><span textstyle=""[^>]*>链接<\/span><\/a><\/span>/);
  assert.match(rich, /<span textstyle="" style="[^"]*color:rgb\(136, 136, 136\)[^"]*font-weight:bold;[^"]*">加粗<\/span>/, '段落颜色合并到每段字上');
  void document;
});
