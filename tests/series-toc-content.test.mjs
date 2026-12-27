import test from 'node:test';
import assert from 'node:assert/strict';
import { installRenderGlobals } from './helpers/render-env.mjs';

installRenderGlobals();
const { default: template } = await import('../public/js/templates/foodtalks-site.js');
const heading = text => ({ k: 'h', text });
const paragraph = text => ({ k: 'txt', text });
const image = (src, dataH) => ({ k: 'img', src, dataW: 1000, dataH });
const toc = [heading('目录'), paragraph('一、合成甲节'), paragraph('二、合成乙节')];

function layout(blocks, series = true) {
  const params = series ? { site_variant: { type: 'string', default: 'ft-series' } } : {};
  const context = { engineConfig: { behavior: { params } } };
  return template.processBlocks({ blocks }, { context }).lines.join('\n');
}

test('带编号目录的系列正文保留导语、节末，章节只补一次编号', () => {
  const html = layout([...toc, { ...paragraph('独立导语。'), blankBefore: true },
    heading('一、合成甲节'), paragraph('甲节末句。'), heading('合成乙节')]);
  assert.match(html, /目录[\s\S]*一、合成甲节[\s\S]*二、合成乙节[\s\S]*独立导语。[\s\S]*<h2[^>]*>一、合成甲节<\/h2>[\s\S]*甲节末句。[\s\S]*<h2[^>]*>二、合成乙节<\/h2>/);
  assert.equal((html.match(/一、合成甲节/g) || []).length, 2);
  assert.equal((html.match(/二、合成乙节/g) || []).length, 2);
});

test('章节前的表格和普通图片是正文，不转成分节装饰或图注', () => {
  const table = { k: 'table', rows: [[{ runs: [{ type: 'txt', text: '表内正文' }] }]] };
  const html = layout([...toc, table, heading('合成甲节'), image('/normal.png', 600), heading('合成乙节')]);
  assert.match(html, /表内正文[\s\S]*<h2[^>]*>一、合成甲节<\/h2>[\s\S]*normal\.png[\s\S]*<h2[^>]*>二、合成乙节<\/h2>/);
});

test('目录后直接接连续章节，两个章节都能拿到各自编号', () => {
  const html = layout([...toc, { ...heading('合成甲节'), blankBefore: true }, heading('合成乙节')]);
  assert.match(html, /<h2[^>]*>一、合成甲节<\/h2>[\s\S]*<h2[^>]*>二、合成乙节<\/h2>/);
});

test('仅移除匹配的窄长分节图，原无目录及非系列路径照常工作', () => {
  const pair = [image('/divider.png', 120), heading('合成甲节')];
  for (const blocks of [[...toc, ...pair], pair]) {
    const html = layout(blocks);
    assert.doesNotMatch(html, /divider\.png/);
    assert.match(html, /<h2[^>]*>一、合成甲节<\/h2>/);
  }
  assert.match(layout(pair, false), /divider\.png/);
  assert.match(layout([...toc, image('/keep.png', 120), heading('无关说明')]), /keep\.png/);
});

test('链接稿完全缺图尺寸时保留原有目录分节约定', () => {
  const marker = { k: 'img', src: '/untagged.png' };
  const html = layout([...toc, marker, heading('合成甲节')]);
  assert.doesNotMatch(html, /untagged\.png/);
  assert.match(html, /<h2[^>]*>一、合成甲节<\/h2>/);
  assert.match(layout([...toc, marker, heading('其他说明')]), /untagged\.png/);
});

test('仅有高宽比的普通插图和正文标题都保留', () => {
  const normal = { k: 'img', src: '/known-ratio.png', dataRatio: '0.6' };
  const html = layout([...toc, normal, heading('合成乙节')]);
  assert.match(html, /known-ratio\.png[\s\S]*<h2[^>]*>二、合成乙节<\/h2>/);
});
