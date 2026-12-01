// 原文里加粗的链接，三个导入入口（Word、Markdown、公众号原文见 api/wechat_blocks_test.go）都得读成加粗的链接：
// 以前 Word 遇到链接不读字形、Markdown 把 [**字**](网址) 的星号原样留在字上，排出来都成了常规字。
import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { extractParagraph, parseMdRuns } from '../public/js/parser.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

test('Word：标粗的链接读成加粗的链接，没标粗的照旧', () => {
  const xml = `<w:p xmlns:w="${W}" xmlns:r="${R}"><w:r><w:t xml:space="preserve">看 </w:t></w:r>` +
    `<w:hyperlink r:id="rId9"><w:r><w:rPr><w:b/></w:rPr><w:t>粗链接</w:t></w:r></w:hyperlink>` +
    `<w:hyperlink r:id="rId9"><w:r><w:t>细链接</w:t></w:r></w:hyperlink></w:p>`;
  const p = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
  const links = extractParagraph(p, {}, { rId9: 'https://example.com/a' }).flatMap(x => x.runs).filter(r => r.type === 'link');
  assert.deepEqual(links.map(r => [r.text, !!r.bold]), [['粗链接', true], ['细链接', false]]);
  assert.ok(links.every(r => r.href === 'https://example.com/a'));
});

test('Markdown：星号写在链接外面、里面都是加粗，星号不留在字上', () => {
  const links = md => parseMdRuns(md).filter(r => r.type === 'link').map(r => [r.text, !!r.bold]);
  assert.deepEqual(links('看**[粗链接](https://x.com)**'), [['粗链接', true]]);
  assert.deepEqual(links('看[**粗链接**](https://x.com)'), [['粗链接', true]]);
  assert.deepEqual(links('看[细链接](https://x.com)'), [['细链接', false]]);
});
