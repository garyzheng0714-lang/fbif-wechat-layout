import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { createImportProgressTracker } from '../public/js/import-progress.js';

function makeTracker({
  phases = [
    { id: 'export', weight: 2 },
    { id: 'download', weight: 3 },
    { id: 'parse', weight: 1 },
  ],
} = {}) {
  const snapshots = [];
  const tracker = createImportProgressTracker({
    phases,
    onChange(snapshot) {
      snapshots.push({ ...snapshot });
    },
  });
  return { tracker, snapshots };
}

test('total import progress is calculated only from real phase done/total and explicit weights', () => {
  const { tracker } = makeTracker();

  tracker.updatePhase('export', 1, 2, { status: '正在生成 Word' });
  assert.equal(tracker.snapshot().percent, 17);

  tracker.completePhase('export', { status: 'Word 已生成' });
  assert.equal(tracker.snapshot().percent, 33);

  tracker.updatePhase('download', 5, 10, { status: '正在接收文档' });
  assert.equal(tracker.snapshot().percent, 58);

  tracker.updatePhase('download', 10, 10);
  assert.equal(tracker.snapshot().percent, 83);

  tracker.completePhase('parse');
  assert.equal(tracker.snapshot().percent, 99);
  assert.equal(tracker.snapshot().committed, false);
});

test('unknown totals may update the status but never invent elapsed-time progress', () => {
  const { tracker } = makeTracker();

  tracker.updatePhase('export', 64 * 1024, 0, { status: '已接收 64 KB' });
  const first = tracker.snapshot();
  tracker.updatePhase('export', 128 * 1024, undefined, { status: '已接收 128 KB' });
  const second = tracker.snapshot();

  assert.equal(first.percent, 0);
  assert.equal(second.percent, 0);
  assert.equal(second.status, '已接收 128 KB');
  // 一个分母都没有时界面不显示百分比（红线 2）；有一步报了真实分母就照常显示，完成后也算有数
  assert.equal(second.determinate, false);
  tracker.updatePhase('download', 0, 5, { status: '正在接收 0/5' });
  assert.equal(tracker.snapshot().determinate, true);
  assert.equal(makeTracker().tracker.completePhase('parse').determinate, true);
});

test('0-99 progress is monotonic, clamps invalid input, and cannot reach 100 before terminal commit', () => {
  const { tracker, snapshots } = makeTracker();

  tracker.updatePhase('download', 8, 10);
  tracker.updatePhase('download', 3, 10);
  tracker.updatePhase('download', 30, 10);
  tracker.updatePhase('parse', Number.NaN, 1);
  tracker.completePhase('export');
  tracker.completePhase('download');
  tracker.completePhase('parse');

  const values = snapshots.map(snapshot => snapshot.percent);
  assert.ok(values.every((value, index) => index === 0 || value >= values[index - 1]));
  assert.ok(values.every(value => Number.isInteger(value) && value >= 0 && value <= 99));
  assert.equal(tracker.snapshot().percent, 99);
});

test('cancelled or superseded import intent can never report 100', () => {
  const { tracker, snapshots } = makeTracker();
  tracker.completePhase('export');
  tracker.completePhase('download');
  tracker.completePhase('parse');
  tracker.cancel('superseded');

  assert.equal(tracker.commit(), false);
  assert.equal(tracker.snapshot().cancelled, true);
  assert.equal(tracker.snapshot().percent, 99);
  assert.equal(snapshots.some(snapshot => snapshot.percent === 100), false);
});

test('100 is rejected until preview and copy are committed, then emitted exactly once', () => {
  const { tracker, snapshots } = makeTracker({
    phases: [
      { id: 'prepare', weight: 8 },
      { id: 'preview-commit', weight: 1 },
      { id: 'copy-commit', weight: 1 },
    ],
  });
  tracker.completePhase('prepare');

  assert.equal(tracker.commit(), false);
  assert.equal(tracker.snapshot().percent < 100, true);

  tracker.completePhase('preview-commit');
  assert.equal(tracker.commit(), false);

  tracker.completePhase('copy-commit');
  assert.equal(tracker.snapshot().percent, 99);
  assert.equal(tracker.commit(), true);
  assert.equal(tracker.snapshot().percent, 100);
  assert.equal(tracker.snapshot().committed, true);
  assert.equal(tracker.commit(), true, 'terminal commit should be idempotent');
  assert.equal(snapshots.filter(snapshot => snapshot.percent === 100).length, 1);
});

test('all phases are required by default while explicitly optional phases do not block commit', () => {
  const { tracker } = makeTracker({
    phases: [
      { id: 'required' },
      { id: 'best-effort', required: false },
    ],
  });

  assert.equal(tracker.commit(), false);
  tracker.completePhase('required');
  assert.equal(tracker.commit(), true);
  assert.equal(tracker.snapshot().percent, 100);
});

test('engine commits the visible preview and copy state before the tracker may emit 100', async () => {
  const source = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const prepareAt = source.indexOf('preparedPreview = prepareConnectedPreviewContent(');
  const validateAt = source.indexOf('validatePreparedPreview(preparedPreview)', prepareAt);
  const copyPrepareAt = source.indexOf('preparedClipboardArtifact = await prepareClipboardArtifact(', validateAt);
  const activateAt = source.indexOf('activate();', copyPrepareAt);
  const previewCommitAt = source.indexOf("completePhase('preview-commit'", activateAt);
  const copyCommitAt = source.indexOf("completePhase('copy-commit'", previewCommitAt);
  const totalCommitAt = source.indexOf('importProgress.commit(', copyCommitAt);
  assert.ok(
    prepareAt >= 0
      && validateAt > prepareAt
      && copyPrepareAt > validateAt
      && activateAt > copyPrepareAt
      && previewCommitAt > activateAt
      && copyCommitAt > previewCommitAt
      && totalCommitAt > copyCommitAt,
    'detached preview and clipboard artifact must be verified before one synchronous activation and 100%',
  );

  const renderAt = source.indexOf('const renderedImages = opts?.preparedPreview');
  const summaryAt = source.indexOf('showImportSummary({', renderAt);
  assert.ok(renderAt >= 0 && summaryAt > renderAt, 'the new DOM must be committed before progress can be hidden');
});

test('tracked Feishu copy uses a precomputed clipboard artifact instead of processing on click', async () => {
  const source = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  assert.match(source, /const preparedArtifact = \([\s\S]{0,260}_preparedClipboardArtifact\.sourceHash === artifactHash/);
  assert.match(source, /let html = preparedArtifact\?\.html \|\| sourceArtifact/);
  assert.match(source, /if \(!preparedArtifact\) \{[\s\S]*?inlineCopyHtml\(/);
  assert.match(source, /function inlineCopyHtml\([^)]*\) \{ return kernel\.inlineCopyHtml\(template, /);
  const engine = await readFile(new URL('../public/js/engine.js', import.meta.url), 'utf8');
  assert.match(engine, /function inlineCopyHtml\([^)]*\) \{\s*return normalizeCopyHtml\(template, processForCopy\(/);
});

test('optional CDN enhancement failure does not reject safe bitmap copy fallback before final validation', async () => {
  const source = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');
  const transferResultAt = source.indexOf('const copyReady = await uploadNonCdnImages(');
  const finalSafetyAt = source.indexOf('preparedClipboardArtifact = await prepareClipboardArtifact(', transferResultAt);
  const between = source.slice(transferResultAt, finalSafetyAt);
  assert.ok(transferResultAt >= 0 && finalSafetyAt > transferResultAt);
  assert.match(between, /copyReady\.failed > 0[\s\S]*?最终复制安全校验/);
  assert.doesNotMatch(
    between,
    /copyReady\.failed > 0[\s\S]{0,300}?throw new Error/,
    '公众号安全 bitmap data: 降级必须交给最终复制产物校验，不能因可选 OSS 增强失败而中止',
  );
});

test('editor-session.js: 外壳进度只经 setShellProgress，只写一个取整的百分数', async () => {
  const session = await readFile(new URL('../public/js/editor-session.js', import.meta.url), 'utf8');

  // 进度现在只是编辑器状态里的一个百分数，条宽和读数都由界面从这一个数算出来，天然同步；
  // 这里守的是「外壳只经 setShellProgress 写这个数，且写进去的是取整后的 0–100」。
  const helperStart = session.indexOf('function setShellProgress(');
  assert.ok(helperStart >= 0, '编辑器必须提供统一的 setShellProgress');
  const helper = session.slice(helperStart, session.indexOf('\n  }', helperStart));
  assert.match(helper, /Math\.max\(0,\s*Math\.min\(100,/, 'setShellProgress 应把读数夹在 0–100');
  assert.match(helper, /setProgress\(\{\s*percent:\s*Math\.round\(value\)/, 'setShellProgress 应只写一个取整后的百分数');

  // 图片准备与解码是导入主要耗时，必须占进度条主段；解析阶段不得直接冲到 97%+。
  assert.match(
    session,
    /LOCAL_PHASE_RANGE\s*=\s*\{\s*materialize:\s*\[40,\s*75\],\s*decode:\s*\[75,\s*95\]\s*\}/,
    '本地上传的图片准备/解码应占 40→95%，避免出现「1/13 图 → 98%」的矛盾读数',
  );
  const earlyJumps = [...session.matchAll(/setShellProgress\((9[5-9])\)/g)].map(m => m[1]);
  assert.deepEqual(
    earlyJumps,
    [],
    `解析阶段不得直接跳到 ${earlyJumps.join('/')}%——主要等待还在后面`,
  );
});
