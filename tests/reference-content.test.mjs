import test from 'node:test';
import assert from 'node:assert/strict';
import { installRenderGlobals } from './helpers/render-env.mjs';

installRenderGlobals();
const fbif = (await import('../public/js/templates/fbif.js')).default;

test('带正文的参考资料行不能被当作空段头', async () => {
  const result = await fbif.processMd('参考资料：合成报告第3页\n\n信息来源:样例资料');
  const html = result.lines.join('');
  assert.match(html, /合成报告第3页/);
  assert.match(html, /样例资料/);
});

test('独立参考段头保留引用样式，遇到图片时仍生成图片', async () => {
  const result = await fbif.processMd('参考资料：\n\n合成条目\n\n![示意](https://unit.invalid/i.png)\n\n后文');
  assert.ok(result.lines.some(line => line.includes('合成条目') && line.includes('wx-tr')));
  assert.equal(result.imgN, 1);
  assert.match(result.lines.join(''), /<img\b[^>]*unit\.invalid\/i\.png/);
});

test('参考段头允许冒号前有空格，插图不打断连续的编号引用', async () => {
  for (const label of ['参考资料：', '参考资料 ：', '信息来源 :']) {
    const result = await fbif.processMd(label + '\n\n1. 甲\n\n![示意](https://unit.invalid/i.png)\n\n2. 乙');
    assert.equal(result.imgN, 1);
    for (const item of ['甲', '乙']) {
      assert.ok(result.lines.some(line => line.includes(item) && line.includes('wx-tr')));
    }
  }
});

test('连续插图仍保留编号引用，插图后的普通段落回到正文', async () => {
  const image = '![示意](https://unit.invalid/i.png)';
  const result = await fbif.processMd(['参考资料：', '1. 甲', image, image, '2. 乙', image, '后文'].join('\n\n'));
  assert.equal(result.imgN, 3);
  assert.ok(result.lines.some(line => line.includes('乙') && line.includes('wx-tr')));
  assert.ok(result.lines.some(line => line.includes('后文') && !line.includes('wx-tr')));
});

test('插图间忽略元数据，按下一个可见段落判断引用是否结束', async () => {
  const image = '![图](https://unit.invalid/r.png)';
  const meta = 'Author: A | Published: 2025';
  for (const middle of [[image, meta], [image, meta, image], [image, image, meta]]) {
    const result = await fbif.processMd(['参考资料：', '1. 甲', ...middle, '2. 乙', image, meta, '后文'].join('\n\n'));
    assert.ok(result.lines.some(line => line.includes('乙') && line.includes('wx-tr')));
    assert.ok(result.lines.some(line => line.includes('后文') && !line.includes('wx-tr')));
  }
});
