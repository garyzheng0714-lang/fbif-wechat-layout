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
