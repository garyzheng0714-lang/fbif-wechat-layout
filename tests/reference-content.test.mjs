import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { installRenderGlobals } from './helpers/render-env.mjs';
import { boldPara, imgPara, para, textPara } from './helpers/docx-paragraphs.mjs';

installRenderGlobals();
const fbif = (await import('../public/js/templates/fbif.js')).default;
const { A, R, W, extractParagraph } = await import('../public/js/parser.js');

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

test('Word 参考区的两张图保留空行、宽度和动图标记，图后的居中条目仍是引用', () => {
  const { lines, imgN } = fbif.processDocx({
    paragraphs: [
      textPara('参考文献：'), textPara('[1] 资料甲'),
      imgPara('a.png', '50%'), textPara(''), imgPara('b.GIF', '25%'),
      textPara('[2] 资料乙', { align: 'center' }),
      textPara('下一节', { hasHeadingStyle: true }), textPara('后文'),
    ],
    imgCache: { 'a.png': 'blob:first', 'b.GIF': 'blob:second' },
  });
  assert.equal(imgN, 2);
  assert.equal(lines.length, 7);
  assert.match(lines[1], /class="wx-tr">\[1\] 资料甲</);
  assert.match(lines[2], /class="wx-pi wx-gap".*<img src="blob:first".*width: 50%/);
  assert.doesNotMatch(lines[2], /data-type="gif"/);
  assert.match(lines[3], /<img src="blob:second"[^>]*data-type="gif".*width: 25%/);
  assert.match(lines[4], /class="wx-tr">\[2\] 资料乙</);
  assert.match(lines[6], /class="wx-t">后文</);
});

test('Word 同段参考图文按原顺序渲染，加粗和链接保留，图间空白不另起段', () => {
  const runs = [
    { type: 'txt', text: '图前', bold: true },
    { type: 'img', file: 'a.png', w: '50%' },
    { type: 'txt', text: ' ' },
    { type: 'img', file: 'b.png', w: '75%' },
    { type: 'link', text: '出处', href: 'https://example.com/' },
    { type: 'txt', text: '图后' },
  ];
  const { lines, imgN } = fbif.processDocx({
    paragraphs: [textPara('参考来源'), para({ text: '图前 出处图后', hasImg: true, runs })],
    imgCache: { 'a.png': 'blob:first', 'b.png': 'blob:second' },
  });
  assert.deepEqual(lines.join('').match(/<img src="[^"]+"/g), ['<img src="blob:first"', '<img src="blob:second"']);
  assert.equal(imgN, 2);
  assert.equal(lines.length, 5);
  assert.match(lines[1], /class="wx-tr wx-bold">图前</);
  assert.match(lines[2], /class="wx-pi"><img src="blob:first"/);
  assert.match(lines[3], /<img src="blob:second"/);
  assert.match(lines[4], /href="https:\/\/example\.com\/">出处<\/a>.*class="wx-tr">图后</);
});

test('Word 只有参考图使用标题样式时，前文全粗的年份和链接仍按正文渲染', () => {
  const href = 'https://example.com/report';
  const runs = [
    { type: 'txt', text: '2026 年度', bold: true },
    { type: 'link', text: '报告', href, bold: true },
  ];
  const { lines, imgN, headingN } = fbif.processDocx({
    paragraphs: [
      boldPara('2026 年度报告', { runs }), textPara('参考资料：'),
      { ...imgPara('ref.png'), hasHeadingStyle: true }, textPara('资料甲', { align: 'center' }),
    ],
    imgCache: { 'ref.png': 'blob:ref' },
  });
  assert.equal(lines[0].replace(/<[^>]*>/g, ''), '2026 年度报告');
  assert.match(lines[0], /class="wx-t wx-bold">2026 年度</);
  assert.ok(lines[0].includes(`<a class="wx-a wx-bold" href="${href}">报告</a>`));
  assert.deepEqual([imgN, headingN, lines.length], [1, 0, 4]);
  assert.match(lines[2], /<img src="blob:ref"/);
  assert.match(lines[3], /class="wx-tr">资料甲</);
});

test('Word 普通参考图不影响无显式标题文档的加粗标题识别', () => {
  const { lines, imgN, headingN } = fbif.processDocx({
    paragraphs: [boldPara('重点发现'), textPara('参考资料：'), imgPara('ref.png')],
    imgCache: { 'ref.png': 'blob:ref' },
  });
  assert.deepEqual([imgN, headingN], [1, 1]);
  assert.match(lines[0], /class="wx-th">重点发现</);
});

test('Word 标题样式参考图前同段有制表符和软换行，保留前文年份、粗体链接和后续引用', () => {
  const xml = `<w:p xmlns:w="${W}" xmlns:a="${A}" xmlns:r="${R}">
    <w:pPr><w:pStyle w:val="Heading2"/><w:jc w:val="center"/></w:pPr>
    <w:r><w:tab/><w:br/><w:drawing><a:blip r:embed="pic"/></w:drawing><w:br/><w:t>资料甲</w:t></w:r>
  </w:p>`;
  const p = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
  const runs = [
    { type: 'txt', text: '2026 年度', bold: true },
    { type: 'link', text: '报告', href: 'https://example.com/report', bold: true },
  ];
  const { lines, imgN, headingN } = fbif.processDocx({
    paragraphs: [
      boldPara('2026 年度报告', { runs }), textPara('参考资料：'),
      ...extractParagraph(p, { pic: 'ref.gif' }, {}),
    ],
    imgCache: { 'ref.gif': 'blob:ref' },
  });
  assert.match(lines[0], /wx-t wx-bold">2026 年度<.*wx-a wx-bold" href="https:\/\/example\.com\/report">报告<\/a>/);
  assert.deepEqual([imgN, headingN, lines.length], [1, 0, 4]);
  assert.match(lines[2], /<img src="blob:ref"[^>]*data-type="gif"/);
  assert.match(lines[3], /class="wx-tr">资料甲</);
});

const headingImage = '<w:r><w:drawing><a:blip r:embed="pic"/></w:drawing></w:r>';
const reportLink = '<w:r><w:t>2026 年度</w:t></w:r><w:hyperlink r:id="report"><w:r><w:t>报告</w:t></w:r></w:hyperlink>';
const imageCache = { 'fig.png': 'blob:figure' };

function headingAfterTab(runs) {
  const xml = `<w:p xmlns:w="${W}" xmlns:a="${A}" xmlns:r="${R}">
    <w:pPr><w:pStyle w:val="Heading2"/><w:jc w:val="center"/></w:pPr>
    <w:r><w:tab/><w:br/></w:r>${runs}</w:p>`;
  const p = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
  return extractParagraph(p, { pic: 'fig.png' }, { report: 'https://example.com/report' });
}

test('居中参考段空白后先有文字再有图，年份、链接和下一条引用不能丢', () => {
  const parts = headingAfterTab(reportLink + '<w:r><w:br/></w:r>' + headingImage + '<w:r><w:br/><w:t>乙</w:t></w:r>');
  const { lines, imgN, headingN } = fbif.processDocx({
    paragraphs: [textPara('参考资料：'), ...parts], imgCache: imageCache,
  });
  assert.match(lines[1], /wx-tr">2026 年度<.*href="https:\/\/example\.com\/report">报告<\/a>/);
  assert.match(lines[2], /<img src="blob:figure"/);
  assert.match(lines[3], /class="wx-tr">乙</);
  assert.deepEqual([imgN, headingN, lines.length], [1, 0, 4]);
});

test('无署名稿从标题标记后的首个标题段开始，保留空白后的图片和下一节前的正文', () => {
  const { lines, imgN, headingN } = fbif.processDocx({
    paragraphs: [
      textPara('标题', { hasHeadingStyle: true }), ...headingAfterTab(headingImage),
      textPara('图后正文。'), textPara('下一节', { hasHeadingStyle: true }),
    ],
    imgCache: imageCache,
  });
  assert.match(lines[0], /<img src="blob:figure"/);
  assert.match(lines[1], /wx-t">图后正文。</);
  assert.match(lines[2], /wx-th">下一节</);
  assert.deepEqual([imgN, headingN, lines.length], [1, 1, 3]);
});

test('正文图片从前导空白继承的样式不压制前文的加粗小标题', () => {
  const { lines, imgN, headingN } = fbif.processDocx({
    paragraphs: [boldPara('重点发现'), ...headingAfterTab(headingImage), textPara('后文。')],
    imgCache: imageCache,
  });
  assert.match(lines[0], /wx-th">重点发现</);
  assert.match(lines[1], /<img src="blob:figure"/);
  assert.deepEqual([imgN, headingN], [1, 1]);
});

test('无署名正文的空白后小节以标题二字开头，不重新裁掉前文和图片', () => {
  const { lines, imgN } = fbif.processDocx({
    paragraphs: [
      textPara('开篇文字。'), ...headingAfterTab('<w:r><w:t>标题怎样影响阅读</w:t></w:r>'),
      imgPara('fig.png'), textPara('下一节', { hasHeadingStyle: true }),
    ],
    imgCache: imageCache,
  });
  assert.deepEqual(lines.map(line => line.replace(/<[^>]*>/g, '')), ['开篇文字。', '标题怎样影响阅读', '', '下一节']);
  assert.equal(imgN, 1);
  assert.match(lines[2], /<img src="blob:figure"/);
});

test('非参考段的空白后行内链接仍可点击，年份不当作标题编号', () => {
  const { lines } = fbif.processDocx({ paragraphs: [textPara('开头。'), ...headingAfterTab(reportLink)] });
  assert.match(lines[1], /2026 年度<.*href="https:\/\/example\.com\/report">报告<\/a>/);
});

for (const [kind, first, inferred, explicit] of [
  ['中文编号小标题', textPara('一、主要发现'), true, false],
  ['全粗小标题', boldPara('主要发现'), true, false],
  ['普通文字', textPara('主要发现'), false, false],
  ['Word 文字标题', textPara('主要发现', { hasHeadingStyle: true }), true, true],
]) {
  test('参考图继承空白行样式时，保留前文的' + kind, () => {
    for (const [label, image, heading] of [
      ['普通参考图', [imgPara('fig.png')], inferred],
      ['结构标题中的图', [{ ...imgPara('fig.png'), hasHeadingStyle: true }], explicit],
      ['空白后继承样式的图', headingAfterTab(headingImage), inferred],
    ]) {
      const { lines, headingN, imgN } = fbif.processDocx({
        paragraphs: [first, textPara('参考资料：'), ...image, textPara('乙', { align: 'center' })],
        imgCache: imageCache,
      });
      assert.deepEqual([headingN, imgN, lines.length], [Number(heading), 1, 4], label);
      assert.equal(lines[0].replace(/<[^>]*>/g, ''), first.text, label);
      assert.match(lines[0], heading ? /class="wx-th"/ : /class="wx-t(?: wx-bold)?"/, label);
      assert.match(lines[2], /<img src="blob:figure"/, label);
      assert.match(lines[3], /class="wx-tr">乙</, label);
    }
  });
}

test('同篇有编号和粗体小标题时，参考图继承样式仍保留年份、链接和换行', () => {
  const runs = [
    { type: 'txt', text: '2026 年度', bold: true },
    { type: 'link', text: '报告', href: 'https://example.com/report', bold: true },
  ];
  const { lines, headingN, imgN } = fbif.processDocx({
    paragraphs: [
      textPara('一、主要发现'), boldPara('市场概览'), textPara('主要发现'),
      boldPara('2026 年度报告', { runs }), boldPara('2027 年度计划'), textPara('参考资料：'),
      ...headingAfterTab(headingImage + '<w:r><w:br/><w:t>乙</w:t></w:r>'),
    ],
    imgCache: imageCache,
  });
  assert.deepEqual([headingN, imgN, lines.length], [2, 1, 8]);
  assert.match(lines[0], /wx-th">一、主要发现</);
  assert.match(lines[1], /wx-th">市场概览</);
  assert.match(lines[2], /class="wx-t">主要发现</);
  assert.match(lines[3], /wx-t wx-bold">2026 年度<.*wx-a wx-bold" href="https:\/\/example\.com\/report">报告<\/a>/);
  assert.match(lines[4], /wx-t wx-bold">2027 年度计划</);
  assert.match(lines[6], /<img src="blob:figure"/);
  assert.match(lines[7], /wx-tr">乙</);
});

test('参考图仅继承样式时，全粗短章号恢复小标题，普通文字和年份不变', () => {
  const { lines, headingN, imgN } = fbif.processDocx({
    paragraphs: [
      boldPara('01 主要发现'), textPara('01 普通文字'), boldPara('2026 年度报告'),
      textPara('参考资料：'), ...headingAfterTab(headingImage),
    ],
    imgCache: imageCache,
  });
  assert.match(lines[0], /class="wx-th">主要发现</);
  assert.match(lines[1], /class="wx-t">01 普通文字</);
  assert.match(lines[2], /class="wx-t wx-bold">2026 年度报告</);
  assert.match(lines[4], /<img src="blob:figure"/);
  assert.deepEqual([headingN, imgN, lines.length], [1, 1, 5]);
});

for (const marker of ['1.', '•']) {
  test('参考区标题样式纯图后的列表保留符号和颜色 ' + marker, () => {
    const { lines, imgN, headingN } = fbif.processDocx({
      paragraphs: [
        textPara('参考资料：'), imgPara('fig.png', '50%', 2, []),
        { ...imgPara('movie.gif'), hasHeadingStyle: true },
        textPara('资料甲', { isList: true, listMarker: marker, listMarkerColor: '3370FF', align: 'center' }),
      ],
      imgCache: { ...imageCache, 'movie.gif': 'blob:movie' },
    });
    assert.equal(lines.at(-1).replace(/<[^>]*>/g, ''), marker + '\u00a0资料甲');
    assert.match(lines.at(-1), /color: #3370ff;.*class="wx-tr">资料甲</);
    assert.match(lines[1], /<img src="blob:figure".*width: 50%/);
    assert.match(lines[2], /<img src="blob:movie" data-type="gif"/);
    assert.deepEqual([imgN, headingN, lines.length], [2, 0, 4]);
  });
}

test('标题图后的同一列表项含两张图和三个文字片段时只显示一次编号', () => {
  const runs = [
    { type: 'txt', text: '甲' }, { type: 'img', file: 'fig.png', w: '50%' },
    { type: 'link', text: '乙', href: 'https://example.com/source' },
    { type: 'img', file: 'movie.gif', w: '25%' }, { type: 'txt', text: '丙' },
  ];
  const { lines, imgN } = fbif.processDocx({
    paragraphs: [
      textPara('参考文献：'), { ...imgPara('fig.png'), hasOutlineLevel: true },
      para({ text: '甲乙丙', runs, hasImg: true, isList: true, listMarker: '(7)' }),
      textPara('丁', { isList: true, listMarker: '(8)' }),
    ],
    imgCache: { ...imageCache, 'movie.gif': 'blob:movie' },
  });
  assert.deepEqual(lines.slice(2).map(line => line.match(/<img src="([^"]*)"/)?.[1] || line.replace(/<[^>]*>/g, '')),
    ['(7)\u00a0甲', 'blob:figure', '乙', 'blob:movie', '丙', '(8)\u00a0丁']);
  assert.match(lines[4], /href="https:\/\/example\.com\/source">乙<\/a>/);
  assert.match(lines[5], /data-type="gif"/);
  assert.equal(imgN, 3);
});
