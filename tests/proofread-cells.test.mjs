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

test('省略 td 或 th 结束标签仍拒绝跨格，单行和显式换行证据各改对位置', () => {
  const cross = { wrong: '23', correct: '98', evidence: '8231' };
  const fix = { wrong: '31', correct: '39', evidence: '8231' };
  const tail = '<p>8231</p>';
  for (const table of [
    '<table><tr><td>82<td>31</tr></table>',
    '<table><tr><th>82<TH scope="col">31</TH></tr></table>',
    '<table><tr><Th>82<td data-x="a>b">31</table>',
    '<table><tr><td>82<th>31</tr></table>'
  ]) {
    assert.deepEqual(fixHtmlLines([table], [cross]), { lines: [table], applied: [false] });
    assert.equal(articleText([table]), '82\n31');
    assert.deepEqual(fixHtmlLines([table, tail], [fix]), {
      lines: [table, '<p>8239</p>'], applied: [true]
    });
    assert.deepEqual(fixHtmlLines([table, tail], [{ ...fix, evidence: '82\n31' }]), {
      lines: [table.replace('>31<', '>39<'), tail], applied: [true]
    });
  }
});

test('嵌套表格内外分别识别省略的单元格结束标签', () => {
  const row = '<table><tr><td><table><tr><th>56<td>78</table>82<td>31</tr></table>';
  assert.equal(articleText([row]), '56\n78\n82\n31');
  assert.deepEqual(fixHtmlLines([row], [
    { wrong: '67', correct: '99' }, { wrong: '23', correct: '98' }, { wrong: '82', correct: '92' }
  ]), { lines: [row.replace('>82<', '>92<')], applied: [false, false, true] });
});

test('内表首尾都隔开，拼出的证据不抢单格或正文命中', () => {
  const fix = { wrong: '23', correct: '98', evidence: '8231' };
  const row = '<table><tr><td>8<td>231<td>82<table><tr><td>31</table></table>';
  assert.deepEqual(fixHtmlLines([row], [fix]), { lines: [row.replace('>231<', '>981<')], applied: [true] });
  assert.deepEqual(fixHtmlLines([row, '<p>8231</p>'], [fix]), {
    lines: [row, '<p>8981</p>'], applied: [true]
  });

  const outer = '<table><tr><td>';
  const rest = '82<table\n title="a>b"><tr><th>&#51;1</th></tr></table>45</td></tr></table>';
  for (const lines of [[outer + rest], [outer, rest], [outer + '82<table><tr><th>', '&#51;1</table>45</table>']]) {
    assert.equal(articleText(lines), '82\n31\n45');
    assert.deepEqual(fixHtmlLines(lines, [fix, { wrong: '14', correct: '99' }]), {
      lines, applied: [false, false]
    });
  }
});

test('自定义元素在同一格内不断行，仍改第一处完整证据', () => {
  const fix = { wrong: '23', correct: '98', evidence: '8231' };
  for (const name of ['td-unit', 'th-unit', 'br-unit', 'BR-unit']) {
    const row = '<table><tr><td>8<' + name + '>&#50;</' + name + '>31</td><td>8231</td></tr></table>';
    assert.deepEqual(fixHtmlLines([row], [fix]), {
      lines: [row.replace('&#50;', '98').replace('>31<', '>1<')], applied: [true]
    });
    assert.equal(articleText([row]), '8231\n8231');
  }
});

for (const [name, lines] of [
  ['外格在上一段开始，内表后省略闭格仍隔开相邻两格', [
    '<table><tr><td>', '8<table><tr><td>231</table>82<td>31</table>'
  ]],
  ['表题与首格不拼成单行证据', [
    '8<table><tr><td>231</td></tr></table><table><caption>82</caption><tr><td>31</td></tr></table>'
  ]]
]) {
  test(name, () => {
    const fix = { wrong: '23', correct: '98', evidence: '8231' };
    assert.deepEqual(fixHtmlLines(lines, [fix]), {
      lines: lines.map(line => line.replace('>231<', '>981<')), applied: [true]
    });
    assert.deepEqual(fixHtmlLines([...lines, '<p>8231</p>'], [fix]), {
      lines: [...lines, '<p>8981</p>'], applied: [true]
    });
    assert.equal(articleText(lines), '8\n231\n82\n31');
  });
}

test('只有真正的换行标签才隔开同一格内的两行文字', () => {
  for (const br of ['<br>', '<BR/>', '<br class="break">', '<br\n/>']) {
    const row = '<table><tr><td>82' + br + '31</td><td>8231</td></tr></table>';
    assert.equal(articleText([row]), '82\n31\n8231');
    assert.deepEqual(fixHtmlLines([row], [{ wrong: '23', correct: '98', evidence: '8231' }]), {
      lines: [row.replace('>8231<', '>8981<')], applied: [true]
    });
  }
});
