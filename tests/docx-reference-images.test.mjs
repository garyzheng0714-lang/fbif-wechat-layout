import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDocxArticle } from '../public/js/docx-article-model.js';
import { hasExplicitDocxHeadings, headingLevels } from '../public/js/heading-detect.js';
import { imgPara as img, para, textPara as txt } from './helpers/docx-paragraphs.mjs';

test('参考区的两张独立图片按原序保留，居中的下一条仍是参考文字', () => {
  const { elems, imgN } = classifyDocxArticle([
    txt('作者：甲'), txt('开头'), txt('参考文献：'), txt('[1] 资料甲'),
    img('first.png'), para({ isEmpty: true }), img('second.gif'),
    txt('[2] 资料乙', { align: 'center' }), txt('下节', { hasHeadingStyle: true }), txt('新正文'),
  ], { 'first.png': 'a', 'second.gif': 'b' });
  assert.deepEqual(elems.map(e => e.k), ['txt', 'refH', 'ref', 'img', 'img', 'ref', 'h', 'txt']);
  assert.equal(imgN, 2);
  assert.deepEqual(elems.filter(e => e.k === 'img').map(e => [e.src, e.gif, e.blankBefore]),
    [['a', false, false], ['b', true, true]]);
  assert.equal(elems[5].runs[0].text, '[2] 资料乙');
});

test('参考文字与图混排时保留图前文字、图后链接和图片尺寸', () => {
  const runs = [
    { type: 'txt', text: '[1] 见图', bold: true },
    { type: 'img', file: 'ref.png', w: '40%', aspect: 2 },
    { type: 'link', text: '出处', href: 'https://example.com/' },
  ];
  const { elems, imgN } = classifyDocxArticle([
    txt('作者：甲'), txt('正文'), txt('参考来源'), para({ text: '[1] 见图出处', hasImg: true, runs }),
  ], { 'ref.png': 'image' });
  assert.deepEqual(elems.map(e => e.k), ['txt', 'refH', 'ref', 'img', 'ref']);
  assert.deepEqual(elems[2].runs, [runs[0]]);
  assert.deepEqual(elems[4].runs, [runs[2]]);
  assert.deepEqual([imgN, elems[3].src, elems[3].w, elems[3].aspect], [1, 'image', '40%', 2]);
});

test('网站关闭参考分类时，参考段头和条目保留为正文，图注仍按原开关识别', () => {
  const paragraphs = [
    txt('参考资料：', { hasHeadingStyle: true }), txt('[1] 资料甲'),
    img('first.png'), txt('[2] 资料乙'),
    img('second.gif', '60%', 1, [{ type: 'txt', text: '同段说明' }]),
    txt('居中说明', { align: 'center' }),
  ];
  for (const sameParagraphImageTextAsCaption of [false, true]) {
    const { elems, imgN } = classifyDocxArticle(paragraphs, { 'first.png': 'a', 'second.gif': 'b' }, {
      classifyReferences: false, consumeAuthorLine: false, sameParagraphImageTextAsCaption,
    });
    assert.equal(imgN, 2);
    assert.deepEqual(elems.map(e => [e.k, e.src || e.text || e.runs[0].text]), [
      ['txt', '参考资料：'], ['txt', '[1] 资料甲'], ['img', 'a'], ['txt', '[2] 资料乙'], ['img', 'b'],
      ...(sameParagraphImageTextAsCaption ? [['cap', '同段说明']] : []), ['cap', '居中说明'],
    ]);
  }
});

test('参考区的纯图片段带标题样式或大纲级别也不生成空标题，直到文字标题才结束引用', () => {
  for (const style of [{ hasHeadingStyle: true }, { hasOutlineLevel: true }]) {
    const { elems, imgN } = classifyDocxArticle([
      txt('信息来源：'), { ...img('ref.png'), ...style }, txt('资料乙', { align: 'center' }),
      txt('下一节', style), txt('后文'),
    ], { 'ref.png': 'blob:ref' });
    assert.deepEqual(elems.map(e => e.k), ['refH', 'img', 'ref', 'h', 'txt']);
    assert.equal(imgN, 1);
    assert.equal(elems[2].runs[0].text, '资料乙');
    assert.equal(elems[3].text, '下一节');
  }
});

test('参考图是唯一使用标题样式或大纲级别的段落时，保留全篇标题信号且不增加标题层级', () => {
  for (const style of [{ hasHeadingStyle: true }, { hasOutlineLevel: true }]) {
    const { elems, imgN } = classifyDocxArticle([
      txt('参考资料：'), { ...img('ref.png'), ...style }, txt('资料甲', { align: 'center' }),
    ], { 'ref.png': 'blob:ref' });
    assert.deepEqual(elems.map(e => e.k), ['refH', 'img', 'ref']);
    assert.equal(imgN, 1);
    assert.equal(hasExplicitDocxHeadings(elems), true);
    assert.deepEqual(headingLevels(elems), [0, 0, 0]);
  }
});

test('参考列表按原段保留一份编号，纯图归首图，混排归首个可见文字片段', () => {
  const list = { isList: true, listMarkerColor: '3370FF' };
  const second = { type: 'img', file: 'b.gif', w: '50%' };
  const { elems } = classifyDocxArticle([
    txt('参考资料：'),
    { ...img('a.png', '50%', 1, [second]), ...list, listMarker: '1.', hasHeadingStyle: true },
    { ...img('a.png', '50%', 1, [{ type: 'txt', text: '甲' }, second, { type: 'txt', text: '乙' }]),
      ...list, listMarker: '2.' },
  ], { 'a.png': 'blob:a', 'b.gif': 'blob:b' });
  assert.deepEqual(elems.slice(1).map(e => [e.k, e.listMarker, e.listMarkerColor]), [
    ['img', '1.', '3370FF'], ['img', '', ''],
    ['img', '', ''], ['ref', '2.', '3370FF'], ['img', '', ''], ['ref', '', ''],
  ]);
});
