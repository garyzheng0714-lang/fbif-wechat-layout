import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { A, R, W, WP, extractParagraph } from '../public/js/parser.js';
import { classifyDocxArticle } from '../public/js/docx-article-model.js';

function parse(content) {
  const xml = `<w:p xmlns:w="${W}" xmlns:r="${R}" xmlns:a="${A}" xmlns:wp="${WP}">${content}</w:p>`;
  const p = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
  return extractParagraph(p, { a: 'a.png', b: 'b.png' }, { link: '#sample' });
}

function drawing(id, width) {
  return `<w:drawing><wp:inline><wp:extent cx="${width}" cy="1371600"/><a:blip r:embed="${id}"/></wp:inline></w:drawing>`;
}

test('同一 Word 文本片段保留文字、两张图、软换行及各自尺寸', () => {
  const paragraphs = parse(`<w:r><w:rPr><w:b/></w:rPr><w:t>甲</w:t>${drawing('a', 2743200)}
    <w:br/><w:t>乙</w:t>${drawing('b', 1371600)}<w:t>丙</w:t></w:r>`);
  assert.deepEqual(paragraphs.map(p => p.runs.map(r => r.file || r.text)), [['甲', 'a.png'], ['乙', 'b.png', '丙']]);
  assert.deepEqual(paragraphs.map(p => p.text), ['甲', '乙丙']);
  assert.ok(paragraphs.every(p => p.hasImg && p.allBold));
  const images = paragraphs.flatMap(p => p.runs.filter(r => r.type === 'img'));
  assert.deepEqual(images.map(r => [r.w, r.aspect, r.wpx]), [['50%', 2, 288], ['25%', 1, 144]]);
});

test('图两侧的链接和加粗不丢失，未解析的关系不吞字', () => {
  const [p] = parse(`<w:hyperlink r:id="link"><w:r><w:rPr><w:b/></w:rPr>
    <w:t>左</w:t>${drawing('unknown', 1371600)}<w:t>右</w:t></w:r></w:hyperlink>`);
  assert.deepEqual(p.runs.map(r => r.type), ['link', 'img', 'link']);
  assert.equal(p.runs[1].file, '');
  assert.ok([p.runs[0], p.runs[2]].every(r => r.bold && r.href === '#sample'));
  assert.equal(p.text, '左右');
});

test('分属不同 Word 片段的图文顺序不变', () => {
  const [p] = parse(`<w:r><w:t>前</w:t></w:r><w:r>${drawing('a', 1371600)}</w:r><w:r><w:t>后</w:t></w:r>`);
  assert.deepEqual(p.runs.map(r => r.file || r.text), ['前', 'a.png', '后']);
});

test('制表符和软换行不占用标题，首张图继承标题样式和大纲级别', () => {
  const parts = parse(`<w:pPr><w:pStyle w:val="Heading2"/><w:outlineLvl w:val="1"/></w:pPr>
    <w:r><w:tab/><w:br/>${drawing('a', 2743200)}<w:br/><w:t>后文</w:t></w:r>`);
  assert.deepEqual(parts.map(p => [p.text, p.isEmpty, p.hasImg]), [[' ', true, false], ['', false, true], ['后文', false, false]]);
  assert.deepEqual(parts.map(p => [p.hasHeadingStyle, p.hasOutlineLevel]), [[false, false], [true, true], [false, false]]);
});

test('跳过空白链接与空行后，首个有文字的链接继承标题，后续图文和换行保持原序', () => {
  const parts = parse(`<w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
    <w:hyperlink r:id="link"><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">　 </w:t>
      <w:br/><w:br/><w:t>小标题</w:t><w:br/><w:t>前</w:t>${drawing('a', 2743200)}
      <w:t>中</w:t>${drawing('b', 1371600)}<w:t>后</w:t><w:br/></w:r></w:hyperlink>`);
  assert.deepEqual(parts.map(p => p.runs.map(r => r.file || r.text)),
    [['　 '], [], ['小标题'], ['前', 'a.png', '中', 'b.png', '后'], []]);
  const links = parts.flatMap(p => p.runs.filter(r => r.type === 'link'));
  assert.equal(links.length, 5);
  assert.ok(links.every(r => r.href === '#sample' && r.bold));
  assert.deepEqual(parts.map(p => p.hasHeadingStyle), [false, false, true, false, false]);
});

test('软换行分开的全空白切片照常保留，不产生标题', () => {
  const parts = parse(`<w:pPr><w:outlineLvl w:val="1"/></w:pPr>
    <w:r><w:tab/><w:br/><w:t xml:space="preserve">&#160;　</w:t><w:br/></w:r>`);
  assert.deepEqual(parts.map(p => p.text), [' ', '\u00a0　', '']);
  assert.ok(parts.every(p => p.isEmpty && !p.hasOutlineLevel && !p.hasHeadingStyle));
});

test('正常文字标题只占第一行，后续图片不再继承标题', () => {
  const parts = parse(`<w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
    <w:r><w:t>章节标题</w:t><w:br/>${drawing('a', 2743200)}<w:br/><w:t>正文</w:t></w:r>`);
  assert.deepEqual(parts.map(p => [p.text, p.hasHeadingStyle, p.hasImg]),
    [['章节标题', true, false], ['', false, true], ['正文', false, false]]);
});

test('制表符后同段图文保持参考顺序，网站仍按原开关生成图注', () => {
  const paragraphs = [
    ...parse('<w:r><w:t>参考资料：</w:t></w:r>'),
    ...parse(`<w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:tab/><w:br/><w:t>图前</w:t>${drawing('a', 2743200)}</w:r>
      <w:hyperlink r:id="link"><w:r><w:t>出处</w:t></w:r></w:hyperlink>`),
  ];
  const cache = { 'a.png': 'blob:a' };
  const { elems } = classifyDocxArticle(paragraphs, cache);
  assert.deepEqual(elems.map(e => e.k), ['refH', 'ref', 'img', 'ref']);
  assert.equal(elems[1].runs[0].text, '图前');
  assert.equal(elems[2].src, 'blob:a');
  assert.equal(elems[3].runs[0].href, '#sample');

  const site = classifyDocxArticle(paragraphs, cache, {
    classifyReferences: false, sameParagraphImageTextAsCaption: true,
  });
  assert.deepEqual(site.elems.map(e => e.k), ['txt', 'img', 'cap']);
  assert.equal(site.elems[2].text, '图前出处');
});

test('参考图保留 Word 样式，只有位于原结构标题的图才传递结构标题标志', () => {
  for (const props of ['<w:pStyle w:val="Heading2"/>', '<w:outlineLvl w:val="1"/>']) {
    for (const [prefix, structural] of [['', true], ['<w:br/>', true], ['<w:tab/><w:br/>', false]]) {
      const parts = parse(`<w:pPr>${props}</w:pPr><w:r>${prefix}${drawing('a', 2743200)}<w:br/><w:t>乙</w:t></w:r>`);
      const pic = parts.find(p => p.hasImg);
      assert.ok(pic.hasHeadingStyle || pic.hasOutlineLevel);
      const { elems } = classifyDocxArticle([...parse('<w:r><w:t>参考资料：</w:t></w:r>'), ...parts], { 'a.png': 'blob:a' });
      assert.deepEqual(elems.map(e => e.k), ['refH', 'img', 'ref']);
      assert.equal(elems[1].fromDocxHeading === true, structural, props + prefix);
      assert.equal(elems[1].blankBefore, !!prefix);
      assert.equal(elems[2].runs[0].text, '乙');
    }
  }
});
