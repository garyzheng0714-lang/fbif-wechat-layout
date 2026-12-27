import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(new URL('../tools/check-js-quality.mjs', import.meta.url));

function check(t, files) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'layout-lint-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(path.join(cwd, 'package.json'), '{"type":"module"}');
  writeFileSync(path.join(cwd, 'playwright.config.mjs'), '');
  for (const [name, source] of Object.entries(files)) {
    const file = path.join(cwd, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  const result = spawnSync(process.execPath, ['--experimental-vm-modules', checker], { cwd, encoding: 'utf8' });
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

test('syntax errors keep native file and line diagnostics in filename order', t => {
  const result = check(t, {
    'tools/b.mjs': 'export { absent };',
    'public/js/a.js': 'const a = 1;\nexport const = 2;',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /a\.js:2[\s\S]*SyntaxError[\s\S]*b\.mjs:1[\s\S]*SyntaxError/);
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
