// 公众号成品里每段字都要套公众号编辑器认的两层：<span leaf=""> 里 <span textstyle="">（写法只在
// public/js/templates/shared/wechat-text.js）。漏了的字粘进后台先显示正常，过一阵编辑器重整文档就
// 整篇变回默认 17 号字、加粗没了。2026-04 只给 FBIF 模板修了，2026-11-30 FoodTalks食品资讯用的
// 系列模板没跟上又出了一次——所以这里按注册表把所有公众号账号都考一遍，以后新加的号自动在内。
// 判定不认具体写法，认结果：每段字预览里的字号、颜色、加粗、斜体，只靠 leaf 里面那几层也得一样。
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
const { normalizeRichHtml } = await import(path.join(ROOT, 'public/js/blocks/rich-text-render.js'));
// 后台在底部区块的文字里填了富文本时（编辑器存成 html），每个号也得照这个写法出字。
const RICH_FOOTER = '<p style="color: #888888;">提示：<strong>加粗</strong> <a href="https://www.foodtalks.cn/">链接</a></p>裸字' +
  '<ol><li>一条</li><li style="font-size: 24px; font-weight: bold;">二条</li></ol><p><span>默认</span></p>' +
  '<p style="font-size: 20px;"><span style="font-size: 150%;">放大</span></p><p style="font-size: 32px;"><br></p><p><em>斜体</em><u>下划线</u></p>' +
  '<p><span style="font-weight: 700; color: rgb(255, 0, 0); background-color: #ff0;">数字粗红</span><span style="color: #0a0; font-size: 12pt;">三位绿</span></p>';
const RICH_TEXTS = ['提示：', '加粗', '链接', '裸字', '一条', '二条', '默认', '放大', '斜体', '下划线', '数字粗红', '三位绿'];
let richFooter = false;
function withRichFooter(json) {
  const rules = JSON.parse(json);
  const modules = rules.preset.config.modules || (rules.preset.config.modules = {});
  const bb = modules.bottom_blocks || (modules.bottom_blocks = { schema_version: 2, presets: [] });
  bb.enabled = true;
  if (!bb.presets.length) { bb.presets.push({ id: 'rich', name: 'rich', blocks: {}, order: [] }); bb.active_preset_id = 'rich'; }
  const preset = bb.presets.find(p => p.id === bb.active_preset_id) || bb.presets[0];
  preset.blocks.rich_text = { type: 'text', enabled: true, display_name: '富文本', fields: { html: RICH_FOOTER, content: '旧的纯文本文案' } };
  preset.order = ['rich_text', ...(preset.order || [])];
  return JSON.stringify(rules);
}
const engine = await loadLayoutEngine({
  publicDir: path.join(ROOT, 'public'),
  fetchRules: async account => {
    const json = await readFile(path.join(PARITY, `rules--${account}.json`), 'utf8');
    return richFooter ? withRichFooter(json) : json;
  },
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
  // 表格：表头（含链接）、普通字、加粗、加粗的公众号链接、外站链接、不是网址的链接、空格子；表后正文里加粗的链接
  table: async () => ({
    kind: 'blocks', title: '表格', source: '', source_name: '', byline: '', blocks: [
      { k: 'txt', runs: [{ type: 'txt', text: '表前一段。' }] },
      { k: 'table', rows: [
        [{ header: true, runs: [{ type: 'txt', text: '品牌' }] }, { header: true, runs: [{ type: 'link', text: '表头链接', href: 'https://example.com/h' }] }],
        [{ runs: [{ type: 'txt', text: '雀巢' }] }, { runs: [{ type: 'txt', text: '加粗', bold: true }, { type: 'link', text: '粗链接', href: 'https://mp.weixin.qq.com/s/x', bold: true }, { type: 'link', text: '官网', href: 'https://example.com/' }, { type: 'link', text: '内部', href: '#x' }] }],
        [{ runs: [] }, { runs: [{ type: 'txt', text: '表尾' }] }],
      ] },
      { k: 'txt', runs: [{ type: 'txt', text: '表后正文' }, { type: 'link', text: '粗正文链接', href: 'https://mp.weixin.qq.com/s/y', bold: true }] },
    ],
  }),
};
// 这几篇里必须一字不少出现的字（漏掉整段也算错）
const EXPECTED = {
  docx: ['Tea Forté的金字塔茶包', '这是我茶叶系列第9篇。', '有人称它为茶叶界的“香奈儿”'],
  'docx-list': ['小罐茶的5个不一样', '第一个是洗茶。', '鲜叶水洗', '7款我喝过的茶'],
  markdown: ['加粗的开头', '外部链接', '市场有多大', '燕麦奶：份额第一'],
  // 原文每一段正文的开头都得在（只取开头 10 个字：句末标点各号可能有不同写法）；「*本文为…原创」「*转载请…」
  // 这类原文的版权声明各号换成自己的，不算
  url: fetched.blocks.filter(b => b.k === 'txt').map(b => (b.runs || []).map(r => r.text || '').join('').replace(/\s/g, ''))
    .filter(t => t.length >= 15 && !t.startsWith('*')).map(t => t.slice(0, 10)),
  text: ['雀巢宣布收购某植物基品牌', '交易金额未披露，预计明年完成交割。', '双方表示将继续保留原品牌团队。'],
  table: ['表前一段。', '品牌', '表头链接', '雀巢', '加粗', '粗链接', '官网', '内部', '表尾', '表后正文', '粗正文链接'],
};

// 公众号编辑器重整时只认 leaf 里面那层（textstyle 或带地址的链接）上的样式，段落、格子、<strong>、leaf 自己
// 的字号颜色加粗都不算数。所以逐段字比两样：预览里看到的（整条祖先链算出来）和重整后剩下的（只算 leaf 里面），
// 不一样就是漏。写法只放过已发文章里见过的两种：leaf → 带样式的 <span textstyle> → 字，和 leaf → 带地址、
// 带样式的 <a> → 字；字不进 leaf、光 leaf、两层之间夹别的标签、标签名不对、链接没地址都算漏。
const WECHAT_DEFAULT = { size: 17, weight: 'normal', italic: 'normal', color: 'rgba(0,0,0,0.9)' };
const ROOT_PX = 16;
function styleMap(el) {
  const out = {};
  for (const decl of String((el.getAttribute && el.getAttribute('style')) || '').split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const k = decl.slice(0, i).trim().toLowerCase();
    const v = decl.slice(i + 1).replace(/!important/i, '').trim();
    if (k && v) out[k] = v;
  }
  return out;
}
function normColor(c) {
  c = String(c).toLowerCase().replace(/\s+/g, '');
  let m = /^#([0-9a-f]{3})$/.exec(c);
  if (m) c = '#' + [...m[1]].map(x => x + x).join('');
  m = /^#([0-9a-f]{6})$/.exec(c);
  if (m) return `rgb(${parseInt(m[1].slice(0, 2), 16)},${parseInt(m[1].slice(2, 4), 16)},${parseInt(m[1].slice(4), 16)})`;
  m = /^rgba\((\d+),(\d+),(\d+),(1|1\.0+)\)$/.exec(c);
  return m ? `rgb(${m[1]},${m[2]},${m[3]})` : c;
}
const isLink = el => !!el && el.tagName === 'A' && String(el.getAttribute('href') || '').trim() !== '';
// 一个元素在某项上声明了什么（标签自带的也算：strong 加粗、em 斜体、带地址的 a 是链接色）；没声明返回 undefined
function declared(el, prop) {
  const tag = el.tagName.toLowerCase();
  const s = styleMap(el);
  if (prop === 'weight') {
    if (s['font-weight']) return /^(bold|bolder|[6-9]00)$/.test(s['font-weight']) ? 'bold' : 'normal';
    if (tag === 'strong' || tag === 'b' || /^h[1-6]$/.test(tag)) return 'bold';
  }
  if (prop === 'italic') {
    if (s['font-style']) return /^(italic|oblique)$/.test(s['font-style']) ? 'italic' : 'normal';
    if (tag === 'em' || tag === 'i') return 'italic';
  }
  if (prop === 'color') {
    if (s.color) return normColor(s.color);
    if (isLink(el)) return 'link';
  }
  if (prop === 'size' && s['font-size']) return s['font-size'];
  return undefined;
}
// 从外到里算一串元素在某项上的最终值；base 是一个都没声明时的值
function resolve(chain, prop, base) {
  if (prop !== 'size') {
    let v = base;
    for (const el of chain) { const d = declared(el, prop); if (d !== undefined) v = d; }
    return v;
  }
  let px = base;
  for (const el of chain) {
    const d = declared(el, 'size');
    let m;
    if (d === undefined) continue;
    if ((m = /^([\d.]+)px$/.exec(d))) px = Number(m[1]);
    else if ((m = /^([\d.]+)pt$/.exec(d))) px = Number(m[1]) * 4 / 3;
    else if ((m = /^([\d.]+)rem$/.exec(d))) px = Number(m[1]) * ROOT_PX;
    else if ((m = /^([\d.]+)em$/.exec(d))) px *= Number(m[1]);
    else if ((m = /^([\d.]+)%$/.exec(d))) px = px * Number(m[1]) / 100;
    else px = NaN;
  }
  return Math.round(px * 100) / 100;
}
function parseOut(html) {
  return parseHTML('<!doctype html><html><body>' + html + '</body></html>').document;
}
function textPieces(html) {
  const document = parseOut(html);
  const walker = document.createTreeWalker(document.body, 4);
  const pieces = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.replace(/[\s\u00a0]/g, '');
    if (!text) continue;
    const chain = [];
    for (let x = n.parentElement; x && x !== document.body; x = x.parentElement) chain.unshift(x);
    pieces.push({ text, el: n.parentElement, leaf: n.parentElement.closest('[leaf]'), chain });
  }
  return pieces;
}
const hasStyle = el => Object.keys(styleMap(el)).length > 0;
function checkWechatText(html) {
  const bad = [];
  const pieces = textPieces(html);
  for (const { text, el, leaf, chain } of pieces) {
    const why = [];
    if (!leaf) why.push('没进 leaf');
    else {
      const viaTextstyle = el.tagName === 'SPAN' && el.hasAttribute('textstyle') && el.parentElement === leaf && hasStyle(el);
      const viaLink = isLink(el) && !el.hasAttribute('textstyle') && el.parentElement === leaf && hasStyle(el);
      if (!viaTextstyle && !viaLink) why.push('leaf 里的层不对');
      const at = chain.indexOf(leaf);
      const inner = chain.slice(at + 1);
      const outer = chain.slice(0, at + 1);
      for (const prop of ['size', 'weight', 'italic', 'color']) {
        if (!outer.some(x => declared(x, prop) !== undefined)) continue; // 外面没管这项，本来就跟着编辑器默认
        const fallback = prop === 'size' ? ROOT_PX : prop === 'color' ? 'default' : WECHAT_DEFAULT[prop];
        const shown = resolve(chain, prop, fallback);
        const kept = resolve(inner, prop, prop === 'color' ? normColor(WECHAT_DEFAULT.color) : WECHAT_DEFAULT[prop]);
        if (shown !== kept) why.push(`${prop} 预览是 ${shown}、重整后剩 ${kept}`);
      }
    }
    if (why.length) bad.push(text.slice(0, 16) + '：' + why.join('；'));
  }
  return { bad, count: pieces.length };
}
// 成品里看得见的字（去掉空白），核对预期文字用：不认源码里的属性、注释
function visibleText(html) {
  return parseOut(html).body.textContent.replace(/[\s\u00a0]/g, '');
}
// 某段字重整后剩下的加粗（只算 leaf 里面）
function keptWeight(html, text) {
  const piece = textPieces(html).find(x => x.text === text);
  if (!piece || !piece.leaf) return 'missing';
  return resolve(piece.chain.slice(piece.chain.indexOf(piece.leaf) + 1), 'weight', 'normal');
}

const mpAccounts = getRulePacksByChannel('mp').map(pack => pack.id);

test('注册表里的公众号账号都在考：至少有 FBIF 和 FoodTalks食品资讯', () => {
  assert.ok(mpAccounts.includes('fbif') && mpAccounts.includes('foodtalks-mp'), mpAccounts.join(','));
});

for (const account of mpAccounts) {
  for (const [id, carrier] of Object.entries(INPUTS)) {
    test(`公众号每段字都套 leaf + textstyle：${account} × ${id}`, async () => {
      richFooter = false;
      const out = await engine.layout({ account, title: '', repost: null, input: await carrier() });
      const { bad, count } = checkWechatText(out.html);
      assert.ok(count > 0, `${account} × ${id} 成品里没有字`);
      assert.deepEqual(bad, [], `${account} × ${id} 有 ${bad.length} 段字没套对，粘进后台过一阵会被清成默认 17 号`);
      const seen = visibleText(out.html);
      for (const t of EXPECTED[id] || []) assert.ok(seen.includes(t.replace(/\s/g, '')), `${account} × ${id} 漏了「${t}」`);
      if (id === 'table') {
        for (const t of ['加粗', '粗链接', '粗正文链接']) assert.equal(keptWeight(out.html, t), 'bold', `${account}：「${t}」原文加粗，成品也得加粗`);
      }
    });
  }
  test(`后台底部文字填了富文本也照写法出字：${account}`, async () => {
    richFooter = true;
    try {
      const input = { kind: 'blocks', title: '页脚', source: '', source_name: '', byline: '', blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '正文一段。' }] }] };
      const out = await engine.layout({ account, title: '', repost: null, input });
      const { bad } = checkWechatText(out.html);
      assert.deepEqual(bad, [], `${account} 底部富文本有字没套对`);
      const seen = visibleText(out.html);
      for (const t of RICH_TEXTS) assert.ok(seen.includes(t), `${account} 底部富文本漏了「${t}」`);
      assert.ok(!seen.includes('旧的纯文本文案'), `${account} 填了富文本却出了旧的纯文本`);
    } finally {
      richFooter = false;
    }
  });
}

test('底部富文本、多行文字、更多文章标题：每段字带齐样式，相对字号换成 px', () => {
  const renderers = mpBlockRenderers({}, 'global', {
    parseDoc: html => parseHTML('<!doctype html><html><body>' + html + '</body></html>').document.body,
  });
  const rich = renderers.text({ html: '<p style="color: #888888;">提示：<strong>加粗</strong> <a href="https://www.foodtalks.cn/">链接</a></p>裸字' +
    '<ol><li>一条</li><li style="font-size: 24px; font-weight: bold;">二条</li></ol><p><span>默认</span></p>' +
    '<p><span style="font-size: 150%;">放大</span></p><p style="font-size: 20px;"><span style="font-size: 150%;">再放大</span></p><p style="font-size: 32px;"><br></p>' });
  const plain = renderers.text({ content: '第一行\n第二行', bold: true });
  const more = renderers.more_articles({ title: '更多文章' });
  for (const html of [rich, plain, more]) {
    const { bad, count } = checkWechatText(html);
    assert.ok(count > 0, html);
    assert.deepEqual(bad, [], html);
  }
  const styleOfText = t => (rich.match(new RegExp(`<span textstyle="" style="([^"]*)">${t}</span>`)) || [])[1] || '';
  assert.match(rich, /<span leaf=""><a href="https:\/\/www\.foodtalks\.cn\/" style="[^"]*font-size:15px;[^"]*">链接<\/a><\/span>/, '链接是 leaf 里带样式的 <a>，字号写在 <a> 上');
  assert.match(styleOfText('加粗'), /color:rgb\(136, 136, 136\).*font-weight:bold;/, '段落颜色合并到每段字上');
  for (const t of ['裸字', '默认', '一条']) assert.match(styleOfText(t), /font-size:15px;/, `「${t}」吃默认 15 号`);
  assert.match(styleOfText('2\\. '), /font-size:24px;.*font-weight:bold;/, '列表项上的字号加粗给序号');
  assert.match(styleOfText('二条'), /font-size:24px;.*font-weight:bold;/, '列表项上的字号加粗给字');
  assert.match(styleOfText('放大'), /font-size:22\.5px;/, '150% 按默认 15 号算成 px');
  assert.match(styleOfText('再放大'), /font-size:30px;/, '150% 按外层 20 号算成 px');
  assert.ok(!/font-size:[\d.]+%/.test(rich), '字上不留相对字号');
  assert.match(rich, /<span textstyle="" style="[^"]*font-size:32px;[^"]*"><br><\/span>/, '带字号的空行照旧撑高');
  assert.match(more, /<span leaf=""><span textstyle="" style="[^"]*font-weight:bold;">更多文章<\/span><\/span>/, '栏目标题加粗写在字上');
});

test('后台存富文本：每层只写自己设的、列表样式包在外面，排出来相对字号不叠乘；数字加粗、rgb()、三位色、pt 都认', () => {
  const parseDoc = html => parseHTML('<!doctype html><html><body>' + html + '</body></html>').document.body;
  const renderers = mpBlockRenderers({}, 'global', { parseDoc });
  const saved = normalizeRichHtml('<p><span style="font-size: 150%;"><strong>粗</strong>字</span></p>' +
    '<ul style="font-size: 20px;"><li style="font-size: 150%; font-weight: bold;">项</li></ul>', parseDoc);
  assert.doesNotMatch(saved, /150%[^"]*"><span style="[^"]*150%/, '存的时候外层的 150% 不抄进里层');
  const out = renderers.text({ html: saved });
  const styleOfText = t => (out.match(new RegExp(`<span textstyle="" style="([^"]*)">${t}</span>`)) || [])[1] || '';
  assert.match(styleOfText('粗'), /font-size:22\.5px;.*font-weight:bold;/);
  assert.match(styleOfText('字'), /font-size:22\.5px;.*font-weight:normal;/);
  assert.match(styleOfText('• 项'), /font-size:30px;.*font-weight:bold;/, '列表 20 号 × 列表项 150%、加粗都留着');
  const forms = renderers.text({ html: '<p><span style="font-weight: 700; color: rgb(255, 0, 0); background-color: #ff0;">粗红</span><span style="font-size: 12pt;">磅</span></p>' });
  assert.match(forms, /color:rgb\(255, 0, 0\);[^"]*font-weight:bold;[^"]*background-color:rgb\(255, 255, 0\);">粗红/);
  assert.match(forms, /font-size:16px;[^"]*">磅/);
  assert.deepEqual(checkWechatText(out).bad, []);
});

test('原样 HTML 的自定义内容只给网站，公众号不出（原样的字不套那两层）', () => {
  const renderers = mpBlockRenderers({}, 'global');
  assert.equal(renderers.rich_html({ html_lines: ['<p style="font-size: 26px; font-weight: bold;">声明</p>'] }), '');
});

test('判定不放过漏网的写法', () => {
  for (const html of [
    '<p>裸字</p>',
    '<p><span leaf="">光有 leaf</span></p>',
    '<p><span leaf="" style="font-size: 28px;">只有外层带样式</span></p>',
    '<p><span leaf="" textstyle="" style="font-size: 15px;">一个标签兼当两层</span></p>',
    '<p><span leaf=""><span textstyle="" style="font-size: 15px;"><strong>里面再套</strong></span></span></p>',
    '<p><span leaf=""><span><span textstyle="" style="font-size: 15px;">两层之间夹标签</span></span></span></p>',
    '<p><span leaf=""><a style="font-size: 15px;">没有地址的链接</a></span></p>',
    '<p style="font-size: 28px; font-weight: bold;"><span leaf=""><span textstyle="" style="color: #333333;">段落上才有字号加粗</span></span></p>',
    '<p style="font-size: 20px;"><span leaf=""><span textstyle="" style="font-size: 150%;">相对字号丢了基准</span></span></p>',
    '<table><tr><td style="color: #ffffff;"><span leaf=""><span textstyle="" style="font-size: 15px;">表头白字没写在字上</span></span></td></tr></table>',
    '<table><tr><td style="font-size: 15px;">格子裸字</td></tr></table>',
    '<p style="font-size: 28px; font-weight: bold;"><span leaf="" style="font-size: 28px; font-weight: bold;"><span textstyle="" style="color: #333333;">外壳带样式里面只有颜色</span></span></p>',
    '<p><span leaf=""><em textstyle="" style="font-size: 15px;">标签名不对</em></span></p>',
    '<p><span leaf=""><a href="" style="font-size: 15px;">空地址的链接</a></span></p>',
    '<p><span leaf=""><a textstyle="" style="font-size: 15px;">没地址的链接挂文字层</a></span></p>',
    '<p><span leaf=""><a href="https://example.com/"><span textstyle="" style="font-size: 15px;">链接里再套文字层</span></a></span></p>',
  ]) assert.equal(checkWechatText(html).bad.length, 1, html);
  for (const html of [
    '<section style="font-size: 15px; color: #333333;"><span leaf="" style="font-size: 15px;"><span textstyle="" style="font-size: 15px; color: #333333;">FBIF 两层都写</span></span></section>',
    '<p style="color: #888888;"><span leaf=""><a href="https://mp.weixin.qq.com/s/x" style="color: #576b95; font-size: 15px;">已发文章里的链接</a></span></p>',
    '<td style="color: #ffffff; font-weight: bold;"><strong><span leaf=""><span textstyle="" style="font-size: 15px; color: #ffffff; font-weight: bold;">表头</span></span></strong></td>',
    '<p style="font-size: 28px;"><span leaf=""><span textstyle="" style="font-size: 1rem;">按根字号</span></span></p>',
  ]) assert.deepEqual(checkWechatText(html).bad, [], html);
  assert.equal(checkWechatText('').count, 0);
});
