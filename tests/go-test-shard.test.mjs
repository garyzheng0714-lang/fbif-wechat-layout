import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { listSubPackages, parseListedTests, verifyAndMergeShards } from '../tools/go-test-shard.mjs';

test('parseListedTests keeps TestMain* tests, Fuzz*, Example*, and unicode names while excluding exact TestMain', () => {
  const out = [
    'TestMain',
    'TestMainMenu',
    'Test中文名字',
    'FuzzLayoutHTML',
    'ExampleRender',
    'PASS',
    'ok\tfbif-wechat-layout/api\t0.012s',
  ].join('\n');
  assert.deepEqual(parseListedTests(out), [
    'ExampleRender',
    'FuzzLayoutHTML',
    'TestMainMenu',
    'Test中文名字',
  ]);
});

test('listSubPackages discovers race-only subpackages via go list -race', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbif-race-pkg-'));
  try {
    fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.com/racetest\n\ngo 1.22\n');
    fs.writeFileSync(path.join(dir, 'root.go'), 'package racetest\n');
    fs.mkdirSync(path.join(dir, 'raceonly'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'raceonly', 'race_only.go'), '//go:build race\n\npackage raceonly\n');
    const pkgs = listSubPackages(dir);
    assert.deepEqual(pkgs, ['example.com/racetest/raceonly']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listSubPackages keeps a vendored package whose import path prefixes the root', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbif-vendor-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'vendor');
  fs.mkdirSync(path.join(root, 'example.org'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.org/parent\n\ngo 1.22\n\nrequire example.org v1.0.0\n');
  fs.writeFileSync(path.join(root, 'modules.txt'), '# example.org v1.0.0\n## explicit; go 1.22\nexample.org\n');
  fs.writeFileSync(path.join(root, 'root.go'), 'package root\n');
  fs.writeFileSync(path.join(root, 'example.org', 'child.go'), 'package child\n');
  assert.deepEqual(listSubPackages(root), ['example.org']);
});

test('listSubPackages keeps a nested GOPATH package whose import path prefixes the root', t => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'fbif-gopath-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'src', 'example.org', 'parent');
  const inner = path.join(root, 'inner');
  const child = path.join(inner, 'src', 'example.org');
  fs.mkdirSync(child, { recursive: true });
  fs.writeFileSync(path.join(root, 'root.go'), 'package root\n');
  fs.writeFileSync(path.join(child, 'child.go'), 'package child\n');
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, GO111MODULE: 'off', GOPATH: inner + path.delimiter + dir };
  assert.deepEqual(listSubPackages(root), ['example.org']);
});

function makeValidShards(rootDir) {
  const inDir = path.join(rootDir, 'shards');
  fs.mkdirSync(inDir, { recursive: true });
  const shards = [
    {
      shard: 1,
      total: 2,
      rootTests: ['TestA'],
      passedRootTests: ['TestA'],
      skippedRootTests: [],
      subPkgs: ['pkg/one'],
      passedSubPkgs: ['pkg/one'],
      skippedSubPkgs: [],
    },
    {
      shard: 2,
      total: 2,
      rootTests: ['TestB', 'TestManualOnly'],
      passedRootTests: ['TestB'],
      skippedRootTests: ['TestManualOnly'],
      subPkgs: ['pkg/two', 'pkg/notest'],
      passedSubPkgs: ['pkg/two'],
      skippedSubPkgs: ['pkg/notest'],
    },
  ];
  for (const s of shards) {
    fs.writeFileSync(path.join(inDir, `shard-${s.shard}.manifest.json`), JSON.stringify(s, null, 2));
    fs.writeFileSync(path.join(inDir, `api-shard-${s.shard}.cov`), `mode: atomic\napi/a.go:1.1,2.2 1 ${s.shard}\n`);
    fs.writeFileSync(path.join(inDir, `sub-shard-${s.shard}.cov`), `mode: atomic\npkg/p.go:1.1,2.2 1 ${s.shard}\n`);
  }
  return inDir;
}

test('verifyAndMergeShards merges valid atomic profiles and separates passed vs skipped counts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbif-shard-ok-'));
  try {
    const inDir = makeValidShards(dir);
    const outPath = path.join(dir, 'coverage.out');
    const stats = verifyAndMergeShards({
      inDir,
      outPath,
      expectedTotal: 2,
      expectedRootTests: ['TestA', 'TestB', 'TestManualOnly'],
      expectedSubPkgs: ['pkg/one', 'pkg/two', 'pkg/notest'],
    });
    assert.deepEqual(stats, {
      totalShards: 2,
      rootTestCount: 3,
      passedRootTestCount: 2,
      skippedRootTestCount: 1,
      subPkgCount: 3,
      passedSubPkgCount: 2,
      skippedSubPkgCount: 1,
      covFileCount: 4,
    });
    const merged = fs.readFileSync(outPath, 'utf8');
    assert.match(merged, /^mode: atomic\n/);
    assert.match(merged, /api\/a\.go:1\.1,2\.2 1 3/);
    assert.match(merged, /pkg\/p\.go:1\.1,2\.2 1 3/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyAndMergeShards fails closed on missing shard, omitted test, unexecuted test, missing cov, or non-atomic mode', () => {
  const scenarios = [
    {
      name: 'missing shard',
      mutate: inDir => fs.unlinkSync(path.join(inDir, 'shard-2.manifest.json')),
      wantErr: /expected 2 shard manifests/,
    },
    {
      name: 'omitted test',
      mutate: () => {},
      expectedRootTests: ['TestA', 'TestB', 'TestManualOnly', 'TestMissing'],
      wantErr: /root test set mismatch/,
    },
    {
      name: 'planned test never executed',
      mutate: inDir => {
        const p = path.join(inDir, 'shard-2.manifest.json');
        const m = JSON.parse(fs.readFileSync(p, 'utf8'));
        m.passedRootTests = [];
        fs.writeFileSync(p, JSON.stringify(m));
      },
      wantErr: /did not report pass\/skip/,
    },
    {
      name: 'missing cov file',
      mutate: inDir => fs.unlinkSync(path.join(inDir, 'api-shard-2.cov')),
      wantErr: /coverage file set mismatch/,
    },
    {
      name: 'non-atomic coverage mode',
      mutate: inDir => fs.writeFileSync(path.join(inDir, 'api-shard-1.cov'), 'mode: set\napi/a.go:1.1,2.2 1 1\n'),
      wantErr: /must start with "mode: atomic"/,
    },
  ];

  for (const sc of scenarios) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fbif-shard-neg-'));
    try {
      const inDir = makeValidShards(dir);
      sc.mutate(inDir);
      assert.throws(
        () =>
          verifyAndMergeShards({
            inDir,
            outPath: path.join(dir, 'coverage.out'),
            expectedTotal: 2,
            expectedRootTests: sc.expectedRootTests || ['TestA', 'TestB', 'TestManualOnly'],
            expectedSubPkgs: ['pkg/one', 'pkg/two', 'pkg/notest'],
          }),
        sc.wantErr,
        `expected failure for ${sc.name}`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});
