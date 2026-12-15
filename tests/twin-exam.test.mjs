// Go/网页双份判定的共用考卷，网页一半（考卷说明见 tests/helpers/twin-exams.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { JS_TWIN_IMPLS, VITEST_TWIN_EXAMS, loadTwinExams } from './helpers/twin-exams.mjs';

const exams = await loadTwinExams();

test('双份判定考卷：每份都有网页一半', () => {
  assert.deepEqual(exams.map(e => e.name).filter(n => !VITEST_TWIN_EXAMS.has(n)).sort(), Object.keys(JS_TWIN_IMPLS).sort());
});

for (const { name, exam } of exams) {
  if (VITEST_TWIN_EXAMS.has(name)) continue;
  test(`双份判定考卷 ${name}：网页今天的结果和考卷一样`, () => {
    const impls = JS_TWIN_IMPLS[name];
    const declared = Object.keys(exam.impls).filter(k => k.startsWith('js.'));
    assert.deepEqual(Object.keys(impls).sort(), declared.sort(), `${name}：考卷列的网页实现与这里接的不一致`);
    for (const [i, row] of exam.cases.entries()) {
      for (const [impl, want] of Object.entries(row.out)) {
        if (!impl.startsWith('js.')) continue;
        assert.deepEqual(impls[impl](row.in), want, `${name} 第 ${i + 1} 行 ${impl}：${JSON.stringify(row.in).slice(0, 80)}`);
      }
    }
  });
}
