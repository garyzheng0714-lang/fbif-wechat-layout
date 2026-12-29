import test from 'node:test';
import assert from 'node:assert/strict';
import { installRenderGlobals } from './helpers/render-env.mjs';

installRenderGlobals();
const fbif = (await import('../public/js/templates/fbif.js')).default;
const { textPara } = await import('./helpers/docx-paragraphs.mjs');

test('自动识别标题时，链接和普通文字按原顺序保留', () => {
  const runs = [
    { type: 'txt', text: '一、示例' },
    { type: 'link', text: '尾词', href: 'https://unit.invalid/' },
  ];
  const result = fbif.processDocx({
    paragraphs: [textPara('这是正文开头。'), textPara('一、示例尾词', { runs }), textPara('这是正文结尾。')],
    imgCache: {},
  });
  assert.equal(result.headingN, 1);
  assert.match(result.lines.join(''), /一、示例尾词/);
});

test('单独加粗的链接仍是可点击的正文', () => {
  const href = 'https://unit.invalid/register';
  for (const padding of [[], [{ type: 'txt', text: '  ' }]]) {
    const runs = [...padding, { type: 'link', text: '立即报名', href, bold: true }];
    const result = fbif.processDocx({
      paragraphs: [textPara('这是正文开头。'), textPara('立即报名', { runs, allBold: true }), textPara('这是正文结尾。')],
      imgCache: {},
    });
    assert.equal(result.headingN, 0);
    assert.ok(result.lines.join('').includes('href="' + href + '"'));
  }
});

test('两个加粗链接之间只有分隔冒号时保留两个目标', () => {
  const runs = [
    { type: 'link', text: '活动详情', href: 'https://unit.invalid/details', bold: true },
    { type: 'txt', text: '：', bold: true },
    { type: 'link', text: '立即报名', href: 'https://unit.invalid/register', bold: true },
  ];
  const result = fbif.processDocx({
    paragraphs: [textPara('这是正文开头。'), textPara('活动详情：立即报名', { runs, allBold: true }), textPara('这是正文结尾。')],
    imgCache: {},
  });
  assert.equal(result.headingN, 0);
  for (const run of runs.filter(item => item.href)) {
    assert.ok(result.lines.join('').includes('href="' + run.href + '"'));
  }
});

test('链接前的空格不会把加粗标题的年份吞掉', () => {
  const runs = [
    { type: 'txt', text: '2026', bold: true },
    { type: 'link', text: ' Q1', href: 'https://unit.invalid/q1', bold: true },
    { type: 'txt', text: '财报', bold: true },
    { type: 'link', text: '解读', href: 'https://unit.invalid/report', bold: true },
  ];
  const result = fbif.processDocx({
    paragraphs: [textPara('这是正文开头。'), textPara('2026 Q1财报解读', { runs, allBold: true }), textPara('这是正文结尾。')],
    imgCache: {},
  });
  assert.equal(result.headingN, 1);
  assert.match(result.lines.join(''), /2026\s*Q1财报解读/);
});
