import test from 'node:test';
import assert from 'node:assert/strict';
import { articleText, fixHtmlLines } from '../public/js/text-fixes.js';

test('相邻单元格不拼成同一个词，同一个格子内仍允许跨行内标签改字', () => {
  const fix = { wrong: '23', correct: '98', evidence: '23' };
  for (const [first, second] of [['td', 'td'], ['th', 'th'], ['TH', 'td']]) {
    const row = '<table><tr><' + first + '>12</' + first + '><' + second + '>34</' + second + '></tr></table>';
    assert.equal(articleText([row]), '12\n34');
    assert.deepEqual(fixHtmlLines([row], [fix]), { lines: [row], applied: [false] });
  }
  const inside = fixHtmlLines(['<table><tr><td>12<strong>34</strong></td></tr></table>'], [fix]);
  assert.deepEqual(inside.applied, [true]);
  assert.equal(articleText(inside.lines), '1984');
});
