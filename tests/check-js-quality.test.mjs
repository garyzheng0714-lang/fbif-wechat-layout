import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../tools/check-js-quality.mjs', import.meta.url));

function check(t, files, { config = true, direct = false } = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'layout-lint-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}');
  if (config) writeFileSync(path.join(cwd, 'playwright.config.mjs'), '');
  for (const [name, source] of Object.entries(files)) {
    const file = path.join(cwd, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  const args = direct ? [checker] : ['--experimental-vm-modules', checker];
  const env = direct ? { ...process.env, NODE_OPTIONS: '--require=./trace.cjs' } : process.env;
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env });
  if (result.error) throw result.error;
  return result;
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

test('a missing config does not hide other syntax errors or change their order', t => {
  const result = check(t, {
    'tools/b.mjs': 'export { absent };',
    'public/js/a.js': 'const a = 1;\nexport const = 2;',
  }, { config: false });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /playwright\.config\.mjs[\s\S]*a\.js:2[\s\S]*SyntaxError[\s\S]*b\.mjs:1[\s\S]*SyntaxError/);
});

test('direct invocation also parses valid modules without per-file child processes', t => {
  const result = check(t, {
    'trace.cjs': "if (process.execArgv.includes('--check')) throw Error('unexpected per-file check');",
    'public/js/a.js': 'export const value = 1;',
  }, { direct: true });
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
