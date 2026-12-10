// 导入框里粘进来的链接画成蓝色下划线（2026-10-28 用户：「这个输入框里，也要显示超链接的样式」）。
// 框后面垫一层同样的字，链接那几段单独包起来；哪几个字算链接与排版挂链接同一个认法。

import test from 'node:test';
import assert from 'node:assert/strict';
import { linkSegments } from '../public/js/import-links.js';
import { buildClipboardArticleBlocks } from '../public/js/parser.js';

const TEXT = '来f展，2027年4月21-23日在杭州。欢迎免费报名观展！\n\n看官网了解更多。';
const LINKS = [
  { text: '免费报名观展', href: 'https://mp.weixin.qq.com/s/1DgVTUgu0K-_h1gS0BnKWg' },
  { text: '官网', href: 'https://www.foodtalks.cn/' },
];

// 编辑器在框后面垫的那层字就是这些段：拼起来与框里的字一字不差，带 href 的段画成链接。
function overlay(text, links, keepsLink) {
  const segments = linkSegments(text, links, keepsLink);
  return {
    text: segments.map(segment => segment.text).join(''),
    links: segments.filter(segment => segment.href).map(segment => segment.text),
  };
}

test('框里的字按锚文字切成段：链接那段带地址，换行原样留着', () => {
  assert.deepEqual(linkSegments(TEXT, LINKS), [
    { text: '来f展，2027年4月21-23日在杭州。欢迎' },
    { text: '免费报名观展', href: LINKS[0].href },
    { text: '！\n' },
    { text: '\n' },
    { text: '看' },
    { text: '官网', href: LINKS[1].href },
    { text: '了解更多。' },
  ]);
});

test('框里画成链接的字，就是排出来带链接的字', () => {
  const shown = linkSegments(TEXT, LINKS).filter(segment => segment.href);
  const laidOut = buildClipboardArticleBlocks(TEXT, { links: LINKS }).blocks
    .flatMap(block => block.runs.filter(run => run.type === 'link'))
    .map(run => ({ text: run.text, href: run.href }));
  assert.deepEqual(shown, laidOut);
});

test('粘进带链接的字：垫层与框里的字一字不差，链接那几个字单独标出来', () => {
  assert.deepEqual(overlay(TEXT, LINKS), { text: TEXT, links: ['免费报名观展', '官网'] });
});

test('改了锚文字的那条不再是链接；一个链接都不剩就不垫', () => {
  const edited = TEXT.replace('免费报名观展', '免费报名');
  assert.deepEqual(overlay(edited, LINKS), { text: edited, links: ['官网'] });
  assert.deepEqual(overlay('整框被别处换掉了', LINKS).links, []);
});

test('排法只留一部分链接（贴图只留公众号文章链接）：框里只画留下的；换了排法跟着变', () => {
  const stickerKeeps = href => href.startsWith('https://mp.weixin.qq.com/');
  assert.deepEqual(overlay(TEXT, LINKS, stickerKeeps), { text: TEXT, links: ['免费报名观展'] });
  assert.deepEqual(overlay(TEXT, LINKS, () => true).links, ['免费报名观展', '官网']);
});

test('筛掉的链接不让后面同字的链接提前认上', () => {
  const text = '官网和官网';
  const links = [
    { text: '官网', href: 'https://www.foodtalks.cn/' },
    { text: '官网', href: 'https://mp.weixin.qq.com/s/abc' },
  ];
  const segments = linkSegments(text, links, href => href.startsWith('https://mp.weixin.qq.com/'));
  assert.deepEqual(segments, [
    { text: '官网和' },
    { text: '官网', href: 'https://mp.weixin.qq.com/s/abc' },
  ]);
});

test('没有链接时框照常显示，不垫', () => {
  assert.deepEqual(overlay(TEXT, []), { text: TEXT, links: [] });
});
