import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { A, R, W, buildTableBlock } from '../public/js/parser.js';

const para = text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (...cells) => `<w:tr>${cells.map(body => `<w:tc>${body}</w:tc>`).join('')}</w:tr>`;
const table = body => `<w:tbl>${body}</w:tbl>`;

function read(rows) {
  const xml = `<w:tbl xmlns:w="${W}" xmlns:r="${R}" xmlns:a="${A}">${rows}</w:tbl>`;
  const tbl = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
  return buildTableBlock(tbl, { a: 'a.png' }, { link: '#sample' });
}

test('嵌套表格逐行保留外层前后段、内层格式、链接和图片', () => {
  const bold = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>甲</w:t></w:r></w:p>';
  const link = '<w:p><w:hyperlink r:id="link"><w:r><w:t>乙</w:t></w:r></w:hyperlink></w:p>';
  const img = '<w:p><w:r><w:drawing><a:blip r:embed="a"/></w:drawing></w:r></w:p>';
  const inner = table(row(bold, link) + row(img, para('丙')));
  const outer = read(row(para('前') + inner + para('后'), para('旁')));
  assert.equal(outer.hasImg, true);
  assert.equal(outer.rows[0].length, 2);
  const [first, second] = outer.rows[0];
  assert.deepEqual(first.runs.map(r => r.text || r.file || r.type),
    ['前', 'br', '甲', 'br', '乙', 'br', 'a.png', 'br', '丙', 'br', '后']);
  assert.equal(first.runs[2].bold, true);
  assert.equal(first.runs[4].href, '#sample');
  assert.equal(second.runs[0].text, '旁');
});

test('三层表格中的非空单元格只出现一次，空格子不增加分隔', () => {
  const inner = table(row('<w:p/>', table(row(para('内'))), '<w:p/>'));
  const outer = read(row(inner + para('末')));
  assert.deepEqual(outer.rows[0][0].runs.map(r => r.text || r.type), ['内', 'br', '末']);
  assert.equal(outer.hasImg, false);
});

test('外层普通表格维持原始行列、表头和段落换行', () => {
  const t = read('<w:tblPr><w:tblLook w:firstRow="1"/></w:tblPr>' + row(para('甲') + para('乙'), para('丙')));
  assert.deepEqual(t.rows[0].map(c => c.runs.map(r => r.text || r.type)), [['甲', 'br', '乙'], ['丙']]);
  assert.ok(t.rows[0].every(c => c.header));
});
