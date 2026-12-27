import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { A, R, W, WP, extractParagraph } from '../public/js/parser.js';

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
