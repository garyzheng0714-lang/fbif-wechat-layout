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
  // 表格：表头、普通字、加粗、链接、不是网址的链接、空格子
  table: async () => ({
    kind: 'blocks', title: '表格', source: '', source_name: '', byline: '', blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '表前一段。' }] },
      { k: 'table', rows: [
        [{ header: true, runs: [{ type: 'txt', text: '品牌' }] }, { header: true, runs: [{ type: 'txt', text: '说明' }] }],
        [{ runs: [{ type: 'txt', text: '雀巢' }] }, { runs: [{ type: 'txt', text: '加粗', bold: true }, { type: 'link', text: '官网', href: 'https://example.com/' }, { type: 'link', text: '内部', href: '#x' }] }],
        [{ runs: [] }, { runs: [{ type: 'txt', text: '表尾' }] }],
      ] },
      { k: 'txt', runs: [{ type: 'txt', text: '表后一段。' }] },
    ],
  }),
};

const styleOf = el => (el && el.getAttribute('style') || '').trim();

// 逐段字核对写法，只放过公众号编辑器自己存得下来的三种（已发文章里都见过）：
//   1. leaf → [a] → textstyle(带样式) → 字：常规写法，字号颜色加粗都在 textstyle 上
//   2. leaf → a(带样式) → 字：公众号已发文章里的链接也有这种，样式留得住
//   3. leaf(不带样式) → 字：没有自己样式的字，跟着段落走
// 其余（字没进 leaf、样式只挂在 leaf 上、一个标签兼当两层、textstyle 里再套带样式的标签）都算漏。
function checkWechatText(html) {
  const { document } = parseHTML('<!doctype html><html><body>' + html + '</body></html>');
  const walker = document.createTreeWalker(document.body, 4);
  const bad = [];
  let count = 0;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.replace(/[\s ]/g, '');
    if (!text) continue;
    count++;
    const el = n.parentElement;
    const leaf = el.closest('[leaf]');
    const ts = el.closest('[textstyle]');
    const ok = !!leaf && (
      (ts && ts !== leaf && leaf.contains(ts) && el === ts && !!styleOf(ts)) ||
      (!ts && el.tagName === 'A' && el.parentElement === leaf && !!styleOf(el)) ||
      (!ts && el === leaf && !styleOf(leaf))
    );
    if (!ok) bad.push(text.slice(0, 24));
  }
  return { bad, count };
}

const mpAccounts = getRulePacksByChannel('mp').map(pack => pack.id);

test('注册表里的公众号账号都在考：至少有 FBIF 和 FoodTalks食品资讯', () => {
  assert.ok(mpAccounts.includes('fbif') && mpAccounts.includes('foodtalks-mp'), mpAccounts.join(','));
});

for (const account of mpAccounts) {
  for (const [id, carrier] of Object.entries(INPUTS)) {
    test(`公众号每段字都套 leaf + textstyle：${account} × ${id}`, async () => {
      const out = await engine.layout({ account, title: '', repost: null, input: await carrier() });
      const { bad, count } = checkWechatText(out.html);
      assert.ok(count > 0, `${account} × ${id} 成品里没有字`);
      assert.deepEqual(bad, [], `${account} × ${id} 有 ${bad.length} 段字没套公众号编辑器认的两层，粘进后台会被清成默认 17 号`);
      if (id === 'table') {
        assert.match(out.html, /<td[^>]*>(<strong>)?<span leaf=""><span textstyle="" style="font-size: \d+px; color: [^;]+; font-weight: bold;">品牌</, '表头白字加粗写在字上');
        assert.match(out.html, /<span leaf=""><a href="https:\/\/example\.com\/"><span textstyle="" style="font-size: \d+px;">官网</, '表格里的链接在 leaf 里、保持链接色');
      }
    });
  }
}

test('底部富文本、多行文字、更多文章标题也套 leaf + textstyle，链接在 leaf 里', () => {
  const renderers = mpBlockRenderers({}, 'global', {
    parseDoc: html => parseHTML('<!doctype html><html><body>' + html + '</body></html>').document.body,
  });
  const rich = renderers.text({ html: '<p style="color: #888888;">提示：<strong>加粗</strong> <a href="https://www.foodtalks.cn/">链接</a></p>裸字<ul><li>一条</li></ul><p><span>默认</span></p><p><span style="font-size: 150%;">放大</span></p><p style="font-size: 32px;"><br></p>' });
  const plain = renderers.text({ content: '第一行\n第二行', bold: true });
  const more = renderers.more_articles({ title: '更多文章' });
  for (const html of [rich, plain, more]) {
    const { bad, count } = checkWechatText(html);
    assert.ok(count > 0, html);
    assert.deepEqual(bad, [], html);
  }
  assert.match(rich, /<span leaf=""><a href="https:\/\/www\.foodtalks\.cn\/" style="(?![^"]*font-size)[^"]*"><span textstyle=""[^>]*>链接<\/span><\/a><\/span>/, '链接在 leaf 里，链接本身不写字号');
  assert.match(rich, /<span textstyle="" style="[^"]*color:rgb\(136, 136, 136\)[^"]*font-weight:bold;[^"]*">加粗<\/span>/, '段落颜色合并到每段字上');
  assert.match(rich, /<span textstyle="" style="[^"]*font-size:15px;[^"]*">默认<\/span>/, '原先被 span 包着的字照旧吃默认 15 号');
  assert.equal((rich.match(/150%/g) || []).length, 1, '相对字号只写一层，不叠乘');
  assert.match(rich, /<span textstyle="" style="[^"]*font-size:32px;[^"]*"><br><\/span>/, '带字号的空行照旧撑高');
  assert.match(more, /<span leaf=""><span textstyle="" style="[^"]*font-weight:bold;">更多文章<\/span><\/span>/, '栏目标题加粗写在字上');
});

test('判定不放过漏网的写法', () => {
  for (const html of [
    '<p>裸字</p>',
    '<p><span leaf="" style="font-size: 28px;">只有外层带样式</span></p>',
    '<p><span leaf="" textstyle="" style="font-size: 15px;">一个标签兼当两层</span></p>',
    '<p><span leaf=""><span textstyle="" style="font-size: 15px;"><strong>里面再套</strong></span></span></p>',
    '<table><tr><td style="font-size: 15px;">格子裸字</td></tr></table>',
  ]) assert.equal(checkWechatText(html).bad.length, 1, html);
  assert.equal(checkWechatText('').count, 0);
});
