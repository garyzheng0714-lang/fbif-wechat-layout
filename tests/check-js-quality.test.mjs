import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../tools/check-js-quality.mjs', import.meta.url));

function check(t, files, { config = 'file', direct = false, preload } = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'layout-lint-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}');
  const configPath = path.join(cwd, 'playwright.config.mjs');
  if (config === 'file') writeFileSync(configPath, '');
  if (config === 'directory') mkdirSync(configPath);
  for (const [name, source] of Object.entries(files)) {
    const file = path.join(cwd, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  const args = direct ? [checker] : ['--experimental-vm-modules', checker];
  const env = preload ? { ...process.env, NODE_OPTIONS: `--require=./${preload}` } : process.env;
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env });
  if (result.error) throw result.error;
  return { ...result, cwd };
}

test('syntax checks parse ES modules without resolving imports or executing top-level code', t => {
  const result = check(t, {
    'public/js/a.js': "import './missing.js'; await Promise.resolve(); throw Error('executed');",
    'tools/b.mjs': '#!/usr/bin/env node\nexport const url = import.meta.url;',
    'tools/node_modules/ignored.js': 'export const =',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /3 files, 1 module graph nodes/);
});

const nestedModule = depth => 'export default ' + '('.repeat(depth) + '1' + ')'.repeat(depth) + ';';

for (const direct of [false, true]) {
  const entry = direct ? 'direct' : 'VM';
  for (const config of ['missing', 'directory']) {
    test(`${entry}: config path is ${config}, subsequent errors stay in order`, t => {
      const result = check(t, {
        'tools/b.mjs': 'export { absent };',
        'public/js/a.js': 'const a = 1;\nexport const = 2;',
      }, { config, direct });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /playwright\.config\.mjs[\s\S]*a\.js:2[\s\S]*SyntaxError[\s\S]*b\.mjs:1[\s\S]*SyntaxError/);
    });
  }

  test(`${entry}: a deeply nested module follows the native syntax checker`, t => {
    // Node 22 在 Linux 上从 2147 层开始出现差异。不同平台的栈上限不同，以本机 --check 为准。
    const file = 'public/js/deep.js';
    const result = check(t, { [file]: nestedModule(2147) }, { direct });
    const native = spawnSync(process.execPath, ['--check', file], { cwd: result.cwd });
    if (native.error) throw native.error;
    assert.equal(result.status, native.status, result.stderr);
  });

  test(`${entry}: parser stack overflow does not hide later syntax errors`, t => {
    const result = check(t, {
      'public/js/deep.js': nestedModule(10000),
      'tools/b.mjs': 'export { absent };',
    }, { direct });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /b\.mjs:1[\s\S]*SyntaxError/);
  });
}

test('direct invocation also parses valid modules without per-file child processes', t => {
  const result = check(t, {
    'trace.cjs': "if (process.execArgv.includes('--check')) throw Error('unexpected per-file check');",
    'public/js/a.js': 'export const value = 1;',
  }, { direct: true, preload: 'trace.cjs' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /2 files/);
});

test('valid syntax still goes through the test output guard and module graph check', t => {
  const noisy = check(t, { 'tests/a.test.mjs': 'console.' + 'log("测试");' });
  assert.equal(noisy.status, 1);
  assert.match(noisy.stderr, /a\.test\.mjs:1:/);

  const cycle = check(t, {
    'public/js/a.js': "import './b.js';",
    'public/js/b.js': "import('./a.js');",
  });
  assert.equal(cycle.status, 1);
  assert.match(cycle.stderr, /import cycle: .*a\.js -> .*b\.js -> .*a\.js/);
});
