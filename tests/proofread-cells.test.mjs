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

test('相邻格拼出的证据不抢正文命中，分段和合并都按原序写回', () => {
  const first = '<table><tr><td colspan="2">82</td><td colspan="3">31</td></tr></table>';
  const second = '<table><tr><th colspan="3">64</th><td colspan="2">57</td></tr></table>';
  const fix = { wrong: '31', correct: '39', evidence: '8231' };
  for (const pack of [parts => parts, parts => [parts.join('')]]) {
    const lines = pack(['<p>前文90</p>', first, second, '<p>后文8231</p>']);
    assert.equal(articleText(lines), '前文90\n82\n31\n64\n57\n后文8231');
    assert.deepEqual(fixHtmlLines(lines, [fix]), {
      lines: pack(['<p>前文90</p>', first, second, '<p>后文8239</p>']), applied: [true]
    });
    assert.deepEqual(fixHtmlLines(lines, [
      { wrong: '64', correct: '6' }, { wrong: '45', correct: '98' },
      fix, { ...fix, correct: '301', evidence: '82\n31' }, { wrong: '90', correct: '91' }
    ]), {
      lines: pack(['<p>前文91</p>', first.replace('>31<', '>301<'), second.replace('>64<', '>6<'), '<p>后文8239</p>']),
      applied: [true, false, true, true, true]
    });
  }
});

test('显式跨行或没有单行证据时保留首处，多个单行命中按原序选择', () => {
  const table = '<table><tr><th>82</th><td>31</td></tr></table>';
  const fix = { wrong: '31', correct: '39', evidence: '8231' };
  for (const [evidence, tail] of [['82\n31', '<p>8231</p>'], ['8231', '<p>31</p>'], ['', '<p>8231</p>']]) {
    assert.deepEqual(fixHtmlLines([table, tail], [{ ...fix, evidence }]), {
      lines: [table.replace('>31<', '>39<'), tail], applied: [true]
    });
  }
  const cell = '<table><tr><td>８２&nbsp;<strong>31</strong></td></tr></table>';
  assert.deepEqual(fixHtmlLines([table, cell, '<p>8231</p>'], [fix]), {
    lines: [table, cell.replace('>31<', '>39<'), '<p>8231</p>'], applied: [true]
  });
});
