import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDocxArticle } from '../public/js/docx-article-model.js';
import { imgPara, tableCell, tablePara, textPara } from './helpers/docx-paragraphs.mjs';

const heading = text => textPara(text, { hasHeadingStyle: true });

test('唯一标题以标题二字开头，后面的正文、图片和表格都保留', () => {
  const { elems, imgN } = classifyDocxArticle([
    heading('标题设计方法'), textPara('合成正文'), imgPara('a.png'), tablePara([[tableCell('合成单元格')]]),
  ], { 'a.png': 'blob:sample' });
  assert.deepEqual(elems.map(e => e.k), ['h', 'txt', 'img', 'table']);
  assert.equal(elems[0].text, '标题设计方法');
  assert.equal(elems[1].runs[0].text, '合成正文');
  assert.equal(elems[2].src, 'blob:sample');
  assert.equal(elems[3].rows[0][0].runs[0].text, '合成单元格');
  assert.equal(imgN, 1);
});

test('没有后继标题时只略过整行标题标记', () => {
  for (const label of ['标题', '标题：', '标题:']) {
    const { elems } = classifyDocxArticle([heading(label), textPara('保留这句')]);
    assert.deepEqual(elems.map(e => e.k), ['txt']);
    assert.equal(elems[0].runs[0].text, '保留这句');
  }
});

test('作者、后继标题和网站独立的正文起点规则不变', () => {
  const first = heading('标题候选');
  const body = textPara('保留这句');
  const withAuthor = classifyDocxArticle([first, textPara('作者：甲'), body]);
  assert.equal(withAuthor.author, '甲');
  assert.deepEqual(withAuthor.elems.map(e => e.k), ['txt']);
  const next = classifyDocxArticle([first, textPara('候选材料'), heading('下一节'), body]);
  assert.deepEqual(next.elems.map(e => e.k), ['h', 'txt']);
  assert.equal(next.elems[0].text, '下一节');
  const site = classifyDocxArticle([heading('标题'), body], {}, { classifyReferences: false });
  assert.deepEqual(site.elems.map(e => e.k), ['h', 'txt']);
});
