import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function findModernBash() {
  for (const candidate of ['/opt/homebrew/bin/bash', '/usr/local/bin/bash', 'bash']) {
    if (candidate.startsWith('/') && !existsSync(candidate)) continue;
    try {
      const ver = execFileSync(candidate, ['-c', 'echo "${BASH_VERSINFO[0]}.${BASH_VERSINFO[1]}"'], { encoding: 'utf8' }).trim();
      const [maj, min] = ver.split('.').map(Number);
      if (maj > 4 || (maj === 4 && min >= 3)) return candidate;
    } catch {}
  }
  if (process.env.CI) throw new Error('CI 环境缺少 bash >= 4.3（需要动态文件描述符）');
  return null;
}

const MODERN_BASH = findModernBash();

async function deployRunScript() {
  const workflow = await readFile('.github/workflows/deploy.yml', 'utf8');
  const marker = '- name: Deploy transactionally';
  const start = workflow.indexOf(marker);
  assert.ok(start >= 0, '找不到 Deploy transactionally 步骤');
  const runStart = workflow.indexOf('run: |', start);
  assert.ok(runStart >= 0, '找不到 Deploy transactionally run 脚本');
  return workflow
    .slice(runStart + 'run: |'.length)
    .split('\n')
    .map(line => (line.startsWith('          ') ? line.slice(10) : line))
    .join('\n');
}

function shellFunction(script, name) {
  const start = script.indexOf(`${name}() {`);
  assert.ok(start >= 0, `找不到 shell 函数 ${name}`);
  let depth = 0;
  for (let i = script.indexOf('{', start); i < script.length; i++) {
    if (script[i] === '{') depth++;
    else if (script[i] === '}' && --depth === 0) return script.slice(start, i + 1);
  }
  assert.fail(`shell 函数 ${name} 花括号不闭合`);
}

function probeQueue(script) {
  return [
    shellFunction(script, 'open_probe_queue'),
    shellFunction(script, 'report_probe_exit'),
    shellFunction(script, 'wait_for_probes'),
    'open_probe_queue',
  ];
}

test('deploy.yml fallback uses rsync --checksum and enforces unified remote SHA-256 before preflight', async () => {
  const runScript = await deployRunScript();
  assert.match(runScript, /rsync -avz --checksum --stats/);
  const shaCheckAt = runScript.indexOf('Staged fbif-api SHA-256 mismatch');
  const preflightAt = runScript.indexOf('remote_transaction preflight');
  assert.ok(shaCheckAt > 0 && preflightAt > shaCheckAt, '所有上传路径汇合后必须在 preflight 前校验远端 SHA-256');
  assert.doesNotMatch(runScript, /printf '%s' "\$\(curl /, '登录探针不得经 printf $() 吞掉 curl 退出码');
  assert.doesNotMatch(runScript, /pid_envs=/, 'env 上传不得再套后台子 shell，应直接跟踪 ssh 进程');
  assert.match(runScript, /pid_api_env=\$!/);
  assert.match(runScript, /pid_render_env=\$!/);
  assert.match(runScript, /--connect-timeout 15 --max-time 30/);
  assert.equal(runScript.match(/^\s+report_probe_exit$/gm)?.length, 9);
  assert.match(runScript, /bg_pids=\([^)]*"\$p_upload_probe"\)\s+wait_for_probes/);
  assert.match(runScript, /p_upload_probe=\$!/);
});

test('on_deploy_error terminates nested child upload processes completely before cleanup_staging runs', async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-nested-'));
  const eventLog = join(dir, 'events.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$EVENT_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$EVENT_LOG"; }',
    'DEPLOY_ID=test-nested',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=0',
    'release_accepted=0',
    'bg_pids=()',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    `(bash -c 'echo upload_start >> "$EVENT_LOG"; trap "echo upload_terminated >> \"$EVENT_LOG\"; exit 0" TERM; sleep 5; echo upload_leaked_after_cleanup >> "$EVENT_LOG"') &`,
    'p_nested=$!',
    'sleep 0.15',
    '(exit 1) &',
    'p_fail=$!',
    'bg_pids=("$p_nested" "$p_fail")',
    'wait "$p_fail"',
  ].join('\n');
  try {
    await assert.rejects(
      execFileAsync('bash', ['-c', harness], { env: { ...process.env, EVENT_LOG: eventLog } }),
    );
    await new Promise(resolve => setTimeout(resolve, 250));
    const events = (await readFile(eventLog, 'utf8')).trim().split('\n');
    assert.ok(events.includes('upload_start'), `expected upload_start: ${events}`);
    assert.ok(!events.includes('upload_leaked_after_cleanup'), `child survived cleanup: ${events}`);
    assert.ok(events.includes('upload_terminated'), `expected child TERM handler to run: ${events}`);
    assert.ok(
      events.indexOf('upload_terminated') < events.indexOf('cleanup_staging'),
      `nested child must exit BEFORE cleanup_staging: ${events}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('bspatch.py rejects corrupted patches cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fbif-bspatch-bad-'));
  try {
    const oldFile = join(dir, 'old.bin');
    const newFile = join(dir, 'new.bin');
    const badPatch = join(dir, 'bad.bsdiff');
    await writeFile(oldFile, Buffer.from('hello-old-binary'));
    await writeFile(badPatch, Buffer.from('NOT_A_BSDIFF40_HEADER'));
    await assert.rejects(
      execFileAsync('python3', ['deploy/scripts/bspatch.py', oldFile, newFile, badPatch]),
      err => err.code === 1 && /ValueError: invalid BSDIFF40 header/.test(err.stderr),
    );
    assert.equal(existsSync(newFile), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on_deploy_error terminates and reaps remaining background staging jobs before cleanup_staging', async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-reap-'));
  const callLog = join(dir, 'calls.log');
  const markerFile = join(dir, 'late-write.txt');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$CALL_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$CALL_LOG"; }',
    'DEPLOY_ID=test-reap',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=0',
    'release_accepted=0',
    'bg_pids=()',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    '(sleep 3; echo leaked > "$MARKER_FILE") &',
    'p_slow=$!',
    '(exit 1) &',
    'p_fail=$!',
    'bg_pids=("$p_slow" "$p_fail")',
    'wait "$p_fail"',
  ].join('\n');
  try {
    await assert.rejects(
      execFileAsync('bash', ['-c', harness], { env: { ...process.env, CALL_LOG: callLog, MARKER_FILE: markerFile } }),
    );
    const calls = (await readFile(callLog, 'utf8')).trim().split('\n');
    assert.deepEqual(calls, ['cleanup_staging']);
    // 慢后台任务已被 kill 并回收，不可能继续写出 markerFile
    await assert.rejects(readFile(markerFile, 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parallel login probe fails closed and rolls back once when curl outputs 302 but exits non-zero', { skip: !MODERN_BASH && 'macOS 默认 bash 3.2 不支持动态文件描述符' }, async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-probe-'));
  const callLog = join(dir, 'calls.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$CALL_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$CALL_LOG"; }',
    'DEPLOY_ID=test-probe',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=1',
    'release_accepted=0',
    'bg_pids=()',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    ...probeQueue(runScript),
    'probe_dir=$(mktemp -d)',
    '(report_probe_exit; echo -n "302 https://example.com/auth/login?next=/"; exit 18) > "$probe_dir/page_login" &',
    'p_login=$!',
    '(report_probe_exit; echo -n "401") > "$probe_dir/upload_status" &',
    'p_upload=$!',
    'bg_pids=("$p_login" "$p_upload")',
    'wait_for_probes',
  ].join('\n');
  try {
    await assert.rejects(
      execFileAsync(MODERN_BASH, ['-c', harness], { env: { ...process.env, TMPDIR: dir, RUNNER_TEMP: dir, CALL_LOG: callLog } }),
    );
    const calls = (await readFile(callLog, 'utf8')).trim().split('\n');
    assert.deepEqual(calls, ['remote_transaction rollback', 'cleanup_staging']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on_deploy_error escalates to SIGKILL when a nested child ignores SIGTERM beyond 1s timeout', async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-sigkill-'));
  const eventLog = join(dir, 'events.log');
  const markerFile = join(dir, 'survived.txt');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$EVENT_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$EVENT_LOG"; }',
    'DEPLOY_ID=test-sigkill',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=0',
    'release_accepted=0',
    'bg_pids=()',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    // 模拟忽略 SIGTERM 且超过 1 秒的嵌套上传子进程；必须升级 SIGKILL 杀掉后再 cleanup_staging
    `(bash -c 'trap "" TERM; echo stubborn_start >> "$EVENT_LOG"; sleep 2.5; echo leaked >> "$MARKER_FILE"') &`,
    'p_stubborn=$!',
    'sleep 0.15',
    '(exit 1) &',
    'p_fail=$!',
    'bg_pids=("$p_stubborn" "$p_fail")',
    'wait "$p_fail"',
  ].join('\n');
  try {
    await assert.rejects(
      execFileAsync('bash', ['-c', harness], { env: { ...process.env, EVENT_LOG: eventLog, MARKER_FILE: markerFile } }),
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    const events = (await readFile(eventLog, 'utf8')).trim().split('\n');
    assert.deepEqual(events, ['stubborn_start', 'cleanup_staging']);
    await assert.rejects(readFile(markerFile, 'utf8'), '忽略 SIGTERM 的子进程必须被 SIGKILL 终止，不得写出标记文件');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on_deploy_error keeps staging directory and reports error when a child cannot be confirmed dead after SIGKILL', async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-busy-'));
  const eventLog = join(dir, 'events.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$EVENT_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$EVENT_LOG"; }',
    // 模拟 pgrep 返回一个始终存活的虚拟 PID 999999，并彻底拦截发往 999999 的所有信号（包括 TERM/KILL），绝不向真实 PID 发信号
    'pgrep() { echo 999999; }',
    'kill() { local a; for a in "$@"; do if [ "$a" = "999999" ]; then return 0; fi; done; command kill "$@" 2>/dev/null; }',
    'sleep() { :; }',
    'DEPLOY_ID=test-busy',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=0',
    'release_accepted=0',
    'bg_pids=()',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    '(exit 1) &',
    'p_fail=$!',
    'bg_pids=("$p_fail")',
    'wait "$p_fail"',
  ].join('\n');
  try {
    let stderr = '';
    await assert.rejects(
      execFileAsync('bash', ['-c', harness], { env: { ...process.env, EVENT_LOG: eventLog } }),
      err => {
        stderr = err.stderr || '';
        return true;
      },
    );
    assert.match(stderr, /Background process\(es\) still alive after SIGKILL: 999999/);
    assert.match(stderr, /Staging kept at \/tmp\/nonexistent-release/);
    await assert.rejects(readFile(eventLog, 'utf8'), '仍有存活子进程时不得调用 cleanup_staging');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on_deploy_error does not block rollback when a direct bg_pid stays alive after SIGKILL', async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-direct-busy-'));
  const eventLog = join(dir, 'events.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$EVENT_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$EVENT_LOG"; }',
    'pgrep() { :; }',
    'kill() { local a; for a in "$@"; do if [ "$a" = "999998" ]; then return 0; fi; done; command kill "$@" 2>/dev/null; }',
    'sleep() { :; }',
    'DEPLOY_ID=test-direct-busy',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=1',
    'release_accepted=0',
    'bg_pids=(999998)',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    'false',
  ].join('\n');
  try {
    let stderr = '';
    const start = Date.now();
    await assert.rejects(
      execFileAsync('bash', ['-c', harness], { env: { ...process.env, EVENT_LOG: eventLog } }),
      err => {
        stderr = err.stderr || '';
        return true;
      },
    );
    assert.ok(Date.now() - start < 2000, 'direct bg_pid 存活不得卡住回滚');
    assert.match(stderr, /Background process\(es\) still alive after SIGKILL: 999998/);
    const events = (await readFile(eventLog, 'utf8')).trim().split('\n');
    assert.deepEqual(events, ['remote_transaction rollback'], '回滚必须照常执行且保留 staging 目录');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on_deploy_error reaps already-exited zombie background jobs cleanly and still runs cleanup_staging', async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-zombie-'));
  const eventLog = join(dir, 'events.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$EVENT_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$EVENT_LOG"; }',
    'DEPLOY_ID=test-zombie',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=0',
    'release_accepted=0',
    'bg_pids=()',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    '(exit 0) &',
    'p_done=$!',
    '(exit 1) &',
    'p_fail=$!',
    'sleep 0.1',
    'bg_pids=("$p_done" "$p_fail")',
    'wait "$p_fail"',
  ].join('\n');
  try {
    const start = Date.now();
    await assert.rejects(
      execFileAsync('bash', ['-c', harness], { env: { ...process.env, EVENT_LOG: eventLog } }),
    );
    assert.ok(Date.now() - start < 1500, '已退出的僵尸后台任务不得误判存活并空等超时');
    const events = (await readFile(eventLog, 'utf8')).trim().split('\n');
    assert.deepEqual(events, ['cleanup_staging']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parallel verification fails fast on first failing probe without waiting for slow sibling probes', { skip: !MODERN_BASH && 'macOS 默认 bash 3.2 不支持动态文件描述符' }, async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-failfast-'));
  const eventLog = join(dir, 'events.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$EVENT_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$EVENT_LOG"; }',
    'DEPLOY_ID=test-failfast',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=1',
    'release_accepted=0',
    'bg_pids=()',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    ...probeQueue(runScript),
    '(report_probe_exit; sleep 5; echo slow_probe_finished >> "$EVENT_LOG") &',
    'p_slow=$!',
    '(report_probe_exit; sleep 0.05; exit 22) &',
    'p_fast_fail=$!',
    'bg_pids=("$p_slow" "$p_fast_fail")',
    'wait_for_probes',
  ].join('\n');
  try {
    const start = Date.now();
    await assert.rejects(
      execFileAsync(MODERN_BASH, ['-c', harness], { env: { ...process.env, TMPDIR: dir, RUNNER_TEMP: dir, EVENT_LOG: eventLog } }),
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 2000, `首个探针失败应立即回滚而非等待慢探针（实际耗时 ${elapsed}ms）`);
    const events = (await readFile(eventLog, 'utf8')).trim().split('\n');
    assert.deepEqual(events, ['remote_transaction rollback', 'cleanup_staging']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on_deploy_error deterministically recognizes mocked Z zombie state (kill -0=0, ps=Z) without false staging_busy', async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-mock-zombie-'));
  const eventLog = join(dir, 'events.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { echo "remote_transaction $1" >> "$EVENT_LOG"; }',
    'cleanup_staging() { echo cleanup_staging >> "$EVENT_LOG"; }',
    'pgrep() { :; }',
    'kill() { local a; for a in "$@"; do if [ "$a" = "999997" ]; then return 0; fi; done; command kill "$@" 2>/dev/null; }',
    'ps() { local a; for a in "$@"; do if [ "$a" = "999997" ]; then echo "Z"; return 0; fi; done; command ps "$@"; }',
    'DEPLOY_ID=test-mock-zombie',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=0',
    'release_accepted=0',
    'bg_pids=(999997)',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    'false',
  ].join('\n');
  try {
    let stderr = '';
    const start = Date.now();
    await assert.rejects(
      execFileAsync('bash', ['-c', harness], { env: { ...process.env, EVENT_LOG: eventLog } }),
      err => {
        stderr = err.stderr || '';
        return true;
      },
    );
    assert.ok(Date.now() - start < 1000, '模拟僵尸进程必须立刻识别为已退出');
    assert.doesNotMatch(stderr, /still alive after SIGKILL/);
    const events = (await readFile(eventLog, 'utf8')).trim().split('\n');
    assert.deepEqual(events, ['cleanup_staging']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parallel verification fails fast when an HTTP status assertion mismatches (200 instead of 401) without waiting for slow upload-probe', { skip: !MODERN_BASH && 'macOS 默认 bash 3.2 不支持动态文件描述符' }, async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-deploy-status-fast-'));
  const eventLog = join(dir, 'events.log');
  const harness = [
    'set -Eeuo pipefail',
    'remote_transaction() { if [ "$1" = "upload-probe" ]; then sleep 5; echo slow_upload_finished >> "$EVENT_LOG"; else echo "remote_transaction $1" >> "$EVENT_LOG"; fi; }',
    'cleanup_staging() { echo cleanup_staging >> "$EVENT_LOG"; }',
    'DEPLOY_ID=test-status-fast',
    'RELEASE_DIR=/tmp/nonexistent-release',
    'transaction_started=1',
    'release_accepted=0',
    'bg_pids=()',
    shellFunction(runScript, 'on_deploy_error'),
    "trap 'on_deploy_error $?' ERR",
    ...probeQueue(runScript),
    '(report_probe_exit; upload_status=$(echo 200); [ "$upload_status" = "401" ]) &',
    'p_upload=$!',
    '(report_probe_exit; image_upload_json=$(remote_transaction upload-probe); [ -n "$image_upload_json" ]) &',
    'p_upload_probe=$!',
    'bg_pids=("$p_upload" "$p_upload_probe")',
    // 等第一个探针已退出再进入等待，固定复现早到的失败结果。
    'sleep 0.1',
    'wait_for_probes',
  ].join('\n');
  try {
    const start = Date.now();
    await assert.rejects(
      execFileAsync(MODERN_BASH, ['-c', harness], { env: { ...process.env, TMPDIR: dir, RUNNER_TEMP: dir, EVENT_LOG: eventLog } }),
    );
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 2000, `200 != 401 必须立即终止慢上传探针并回滚（实际耗时 ${elapsed}ms）`);
    await new Promise(resolve => setTimeout(resolve, 200));
    const events = (await readFile(eventLog, 'utf8')).trim().split('\n');
    assert.deepEqual(events, ['remote_transaction rollback', 'cleanup_staging']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parallel verification accepts nine completed probes in any order and preserves earlier successes', { skip: !MODERN_BASH }, async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-probe-order-'));
  const harness = [
    'set -Eeuo pipefail',
    ...probeQueue(runScript),
    'bg_pids=()',
    'for i in {1..9}; do',
    '  (report_probe_exit; if [ "$i" = 1 ]; then sleep 0.2; fi; echo "$i" >> "$EVENT_LOG") &',
    '  bg_pids+=("$!")',
    'done',
    'sleep 0.1',
    'wait_for_probes',
    'test "${#bg_pids[@]}" -eq 0',
  ].join('\n');
  try {
    const eventLog = join(dir, 'events.log');
    await execFileAsync(MODERN_BASH, ['-c', harness], {
      env: { ...process.env, TMPDIR: dir, RUNNER_TEMP: dir, EVENT_LOG: eventLog }, timeout: 3000,
    });
    const ids = (await readFile(eventLog, 'utf8')).trim().split('\n').map(Number);
    assert.deepEqual(ids.sort(), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parallel verification rejects a duplicate completion instead of counting a missing probe', { skip: !MODERN_BASH }, async () => {
  const runScript = await deployRunScript();
  const dir = await mkdtemp(join(tmpdir(), 'fbif-probe-duplicate-'));
  const harness = [
    'set -Eeuo pipefail',
    ...probeQueue(runScript),
    '(exit 0) &',
    'completed=$!',
    '(exit 0) &',
    'bg_pids=("$completed" "$!")',
    'printf "%s\\n" "$completed" "$completed" >&"$probe_fd"',
    'wait_for_probes',
  ].join('\n');
  try {
    await assert.rejects(execFileAsync(MODERN_BASH, ['-c', harness], {
      env: { ...process.env, TMPDIR: dir, RUNNER_TEMP: dir }, timeout: 3000,
    }), err => err.code === 1 && !err.killed);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
