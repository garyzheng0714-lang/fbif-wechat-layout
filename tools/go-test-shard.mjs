#!/usr/bin/env node
// Deterministic Go test sharding & atomic coverage profile merger for CI.
// Uses official `go test -race -list` (same build tags & race flags as execution) and `-json`
// execution tracking to guarantee 100% completeness with zero silent test drops.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      args[k] = argv[i + 1];
      i++;
    } else {
      args._.push(a);
    }
  }
  return args;
}

// Parse `go test -list '^(Test|Fuzz|Example)' .` output.
// Filters exact `TestMain` (lifecycle hook) without accidentally dropping `TestMain*` tests.
export function parseListedTests(stdout) {
  const tests = [];
  for (const raw of String(stdout || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line === 'PASS' || line === 'FAIL') continue;
    if (line.startsWith('ok\t') || line.startsWith('?\t') || line.startsWith('ok ') || line.startsWith('? ')) continue;
    if (line === 'TestMain') continue;
    if (/^(Test|Fuzz|Example)/.test(line)) {
      tests.push(line);
    }
  }
  return [...new Set(tests)].sort();
}

export function listRootTests(apiDir) {
  const out = execFileSync('go', ['test', '-race', '-list', '^(Test|Fuzz|Example)', '.'], {
    cwd: apiDir,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return parseListedTests(out);
}

export function listSubPackages(apiDir) {
  const options = { cwd: apiDir, encoding: 'utf8' };
  // vendor 和嵌套 GOPATH 中，子包路径可能更短。由 Go 标出哪个包匹配了 "."。
  const format = '{{join .Match " "}}\t{{.ImportPath}}';
  const out = execFileSync('go', ['list', '-race', '-f', format, './...', '.'], options);
  const rows = out.trimEnd().split(/\r?\n/).map(line => line.split('\t'));
  const roots = rows.filter(([match]) => match === '.' || match === './... .' || match === '. ./...');
  const children = rows.filter(([match]) => match === './...');
  if (roots.length === 1 && children.length + 1 === rows.length && rows.every(row => row.length === 2 && row[1])) {
    return children.map(([, pkg]) => pkg).sort();
  }

  // 匹配信息缺失、重复或格式异常时，按原来的两次查询重新取清单。
  const rootPkg = execFileSync('go', ['list', '-race', '.'], options).trim();
  const all = execFileSync('go', ['list', '-race', './...'], options);
  return all.split('\n').map(line => line.trim()).filter(pkg => pkg && pkg !== rootPkg).sort();
}

export function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function runGoTestJson(args, cwd, label) {
  return new Promise((resolve, reject) => {
    const child = spawn('go', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const passedTests = new Set();
    const skippedTests = new Set();
    const passedPkgs = new Set();
    const skippedPkgs = new Set();
    const failedLines = [];
    const testOutput = new Map();
    let buf = '';

    const handleLine = line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (!trimmed.startsWith('{')) {
        process.stdout.write(`${line}\n`);
        return;
      }
      let ev;
      try {
        ev = JSON.parse(trimmed);
      } catch {
        process.stdout.write(`${line}\n`);
        return;
      }
      if (ev.Test) {
        const key = `${ev.Package || ''}:${ev.Test}`;
        if (ev.Output) {
          const arr = testOutput.get(key) || [];
          arr.push(ev.Output);
          testOutput.set(key, arr);
        }
        if (!ev.Test.includes('/') && ev.Action === 'pass') {
          passedTests.add(ev.Test);
          skippedTests.delete(ev.Test);
          testOutput.delete(key);
        } else if (!ev.Test.includes('/') && ev.Action === 'skip') {
          if (!passedTests.has(ev.Test)) skippedTests.add(ev.Test);
          testOutput.delete(key);
        } else if (ev.Action === 'pass' || ev.Action === 'skip') {
          testOutput.delete(key);
        } else if (ev.Action === 'fail') {
          failedLines.push(`FAIL ${ev.Package} ${ev.Test}`);
          for (const out of testOutput.get(key) || []) process.stdout.write(out);
          testOutput.delete(key);
        }
      } else {
        if (ev.Package && ev.Action === 'pass') {
          passedPkgs.add(ev.Package);
          skippedPkgs.delete(ev.Package);
        } else if (ev.Package && ev.Action === 'skip') {
          if (!passedPkgs.has(ev.Package)) skippedPkgs.add(ev.Package);
        }
        if (ev.Output) {
          process.stdout.write(ev.Output);
        }
      }
    };

    child.stdout.on('data', chunk => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        handleLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    });
    child.stderr.on('data', d => process.stderr.write(d));
    child.on('error', reject);
    child.on('close', code => {
      if (buf.trim()) handleLine(buf);
      if (code === 0) {
        resolve({
          passedTests: [...passedTests].sort(),
          skippedTests: [...skippedTests].sort(),
          passedPkgs: [...passedPkgs].sort(),
          skippedPkgs: [...skippedPkgs].sort(),
        });
      } else {
        const detail = failedLines.length > 0 ? ` (${failedLines.slice(0, 10).join(', ')})` : '';
        reject(new Error(`${label} failed with exit code ${code}${detail}`));
      }
    });
  });
}

export async function cmdRun(args) {
  const shard = Number(args.shard);
  const total = Number(args.total);
  const outDir = path.resolve(args.out || 'api-shard-out');
  const apiDir = path.resolve(args['api-dir'] || 'api');
  if (!Number.isInteger(shard) || !Number.isInteger(total) || shard < 1 || shard > total) {
    throw new Error(`invalid --shard ${shard} / --total ${total}`);
  }
  fs.mkdirSync(outDir, { recursive: true });

  const allTests = listRootTests(apiDir);
  const shardTests = allTests.filter((_, idx) => idx % total === shard - 1);
  const allPkgs = listSubPackages(apiDir);
  const shardPkgs = allPkgs.filter((_, idx) => idx % total === shard - 1);

  process.stdout.write(
    `[go-test-shard] shard ${shard}/${total}: ${shardTests.length}/${allTests.length} root tests, ${shardPkgs.length}/${allPkgs.length} subpackages\n`,
  );

  const expectedCovFiles = [];
  let passedSubPkgs = [];
  let skippedSubPkgs = [];
  let passedRootTests = [];
  let skippedRootTests = [];

  // Run subpackages first so their -race build artifacts land in GOCACHE before root `api` links them.
  if (shardPkgs.length > 0) {
    const covName = `sub-shard-${shard}.cov`;
    expectedCovFiles.push(covName);
    const covPath = path.join(outDir, covName);
    const res = await runGoTestJson(
      ['test', '-race', '-json', '-covermode=atomic', `-coverprofile=${covPath}`, ...shardPkgs],
      apiDir,
      `subpackages shard ${shard}`,
    );
    passedSubPkgs = res.passedPkgs;
    skippedSubPkgs = res.skippedPkgs;
  }
  if (shardTests.length > 0) {
    const covName = `api-shard-${shard}.cov`;
    expectedCovFiles.push(covName);
    const pattern = `^(${shardTests.map(escapeRegex).join('|')})$`;
    const covPath = path.join(outDir, covName);
    const res = await runGoTestJson(
      ['test', '-race', '-json', '-covermode=atomic', `-coverprofile=${covPath}`, '-run', pattern, '.'],
      apiDir,
      `api root shard ${shard}`,
    );
    passedRootTests = res.passedTests;
    skippedRootTests = res.skippedTests;
  }

  fs.writeFileSync(
    path.join(outDir, `shard-${shard}.manifest.json`),
    JSON.stringify(
      {
        shard,
        total,
        rootTests: shardTests,
        passedRootTests,
        skippedRootTests,
        subPkgs: shardPkgs,
        passedSubPkgs,
        skippedSubPkgs,
        expectedCovFiles,
      },
      null,
      2,
    ) + '\n',
  );
}

export function verifyAndMergeShards({
  inDir,
  outPath,
  expectedTotal,
  expectedRootTests,
  expectedSubPkgs,
}) {
  const manifests = [];
  const covFilesByName = new Map();
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.manifest.json')) manifests.push(full);
      else if (entry.name.endsWith('.cov')) {
        if (covFilesByName.has(entry.name)) {
          throw new Error(`duplicate coverage file name ${entry.name}`);
        }
        covFilesByName.set(entry.name, full);
      }
    }
  };
  walk(inDir);

  if (manifests.length === 0) {
    throw new Error(`no shard manifests found under ${inDir}`);
  }

  const parsedManifests = manifests.map(file => ({
    file,
    data: JSON.parse(fs.readFileSync(file, 'utf8')),
  }));
  const total = expectedTotal || parsedManifests[0].data.total;
  if (!Number.isInteger(total) || total < 1) {
    throw new Error(`invalid shard total: ${total}`);
  }
  if (parsedManifests.length !== total) {
    throw new Error(`expected ${total} shard manifests, found ${parsedManifests.length}`);
  }

  const seenShards = new Set();
  const seenTests = new Set();
  const seenPassedTests = new Set();
  const seenSkippedTests = new Set();
  const seenPkgs = new Set();
  const seenPassedPkgs = new Set();
  const seenSkippedPkgs = new Set();
  const expectedCovNames = new Set();

  for (const { file, data: m } of parsedManifests) {
    if (m.total !== total) {
      throw new Error(`shard manifest ${file} declares total=${m.total}, expected ${total}`);
    }
    if (!Number.isInteger(m.shard) || m.shard < 1 || m.shard > total) {
      throw new Error(`shard manifest ${file} has invalid shard index ${m.shard}`);
    }
    if (seenShards.has(m.shard)) {
      throw new Error(`duplicate shard manifest for shard ${m.shard}`);
    }
    seenShards.add(m.shard);

    if (!Array.isArray(m.rootTests) || !Array.isArray(m.passedRootTests) || !Array.isArray(m.skippedRootTests)) {
      throw new Error(`shard ${m.shard} manifest missing rootTests/passedRootTests/skippedRootTests arrays`);
    }
    if (!Array.isArray(m.subPkgs) || !Array.isArray(m.passedSubPkgs) || !Array.isArray(m.skippedSubPkgs)) {
      throw new Error(`shard ${m.shard} manifest missing subPkgs/passedSubPkgs/skippedSubPkgs arrays`);
    }

    const shardPassedTests = new Set(m.passedRootTests);
    const shardSkippedTests = new Set(m.skippedRootTests);
    for (const t of m.rootTests) {
      if (seenTests.has(t)) throw new Error(`duplicate test across shards: ${t}`);
      seenTests.add(t);
      if (shardPassedTests.has(t)) {
        seenPassedTests.add(t);
      } else if (shardSkippedTests.has(t)) {
        seenSkippedTests.add(t);
      } else {
        throw new Error(`planned root test did not report pass/skip in shard ${m.shard}: ${t}`);
      }
    }

    const shardPassedPkgs = new Set(m.passedSubPkgs);
    const shardSkippedPkgs = new Set(m.skippedSubPkgs);
    for (const p of m.subPkgs) {
      if (seenPkgs.has(p)) throw new Error(`duplicate subpackage across shards: ${p}`);
      seenPkgs.add(p);
      if (shardPassedPkgs.has(p)) {
        seenPassedPkgs.add(p);
      } else if (shardSkippedPkgs.has(p)) {
        seenSkippedPkgs.add(p);
      } else {
        throw new Error(`planned subpackage did not report pass/skip in shard ${m.shard}: ${p}`);
      }
    }

    if (m.subPkgs.length > 0) expectedCovNames.add(`sub-shard-${m.shard}.cov`);
    if (m.rootTests.length > 0) expectedCovNames.add(`api-shard-${m.shard}.cov`);
  }

  for (let s = 1; s <= total; s++) {
    if (!seenShards.has(s)) throw new Error(`missing shard manifest ${s}/${total}`);
  }

  const missingTests = expectedRootTests.filter(t => !seenTests.has(t));
  const extraTests = [...seenTests].filter(t => !expectedRootTests.includes(t));
  if (missingTests.length > 0 || extraTests.length > 0) {
    throw new Error(
      `root test set mismatch: missing=${missingTests.slice(0, 5).join(',')} (${missingTests.length}), extra=${extraTests.slice(0, 5).join(',')} (${extraTests.length})`,
    );
  }
  const missingPkgs = expectedSubPkgs.filter(p => !seenPkgs.has(p));
  const extraPkgs = [...seenPkgs].filter(p => !expectedSubPkgs.includes(p));
  if (missingPkgs.length > 0 || extraPkgs.length > 0) {
    throw new Error(
      `subpackage set mismatch: missing=${missingPkgs.join(',')}, extra=${extraPkgs.join(',')}`,
    );
  }

  const missingCov = [...expectedCovNames].filter(name => !covFilesByName.has(name));
  const extraCov = [...covFilesByName.keys()].filter(name => !expectedCovNames.has(name));
  if (missingCov.length > 0 || extraCov.length > 0) {
    throw new Error(
      `coverage file set mismatch: missing=${missingCov.join(',')}, extra=${extraCov.join(',')}`,
    );
  }

  const blocks = new Map();
  for (const name of [...expectedCovNames].sort()) {
    const file = covFilesByName.get(name);
    const lines = fs.readFileSync(file, 'utf8').split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length === 0 || lines[0] !== 'mode: atomic') {
      throw new Error(`coverage file ${name} must start with "mode: atomic", got "${lines[0] || ''}"`);
    }
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('mode:')) {
        throw new Error(`unexpected duplicate mode header in ${name}: ${line}`);
      }
      const lastSpace = line.lastIndexOf(' ');
      if (lastSpace <= 0) throw new Error(`malformed coverage line in ${name}: ${line}`);
      const key = line.slice(0, lastSpace);
      const count = Number(line.slice(lastSpace + 1));
      if (!Number.isFinite(count) || count < 0) {
        throw new Error(`malformed coverage count in ${name}: ${line}`);
      }
      blocks.set(key, (blocks.get(key) || 0) + count);
    }
  }

  const sortedKeys = [...blocks.keys()].sort();
  const merged = ['mode: atomic', ...sortedKeys.map(k => `${k} ${blocks.get(k)}`)].join('\n') + '\n';
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, merged);

  return {
    totalShards: total,
    rootTestCount: seenTests.size,
    passedRootTestCount: seenPassedTests.size,
    skippedRootTestCount: seenSkippedTests.size,
    subPkgCount: seenPkgs.size,
    passedSubPkgCount: seenPassedPkgs.size,
    skippedSubPkgCount: seenSkippedPkgs.size,
    covFileCount: expectedCovNames.size,
  };
}

export function cmdMerge(args) {
  const inDir = path.resolve(args.in || 'api-shard-out');
  const outPath = path.resolve(args.out || 'api/coverage.out');
  const apiDir = path.resolve(args['api-dir'] || 'api');
  const minCov = Number(args['min-coverage'] ?? 73);
  const expectedTotal = args.total ? Number(args.total) : null;

  const stats = verifyAndMergeShards({
    inDir,
    outPath,
    expectedTotal,
    expectedRootTests: listRootTests(apiDir),
    expectedSubPkgs: listSubPackages(apiDir),
  });

  const summary = execFileSync('go', ['tool', 'cover', `-func=${outPath}`], { cwd: apiDir, encoding: 'utf8' });
  const totalLine = summary.split('\n').find(l => l.startsWith('total:'));
  if (!totalLine) throw new Error('could not parse total coverage from go tool cover');
  const match = totalLine.match(/(\d+(?:\.\d+)?)%/);
  if (!match) throw new Error(`unexpected total coverage line: ${totalLine}`);
  const actual = Number(match[1]);
  process.stdout.write(
    `Verified ${stats.rootTestCount} root tests (${stats.passedRootTestCount} passed, ${stats.skippedRootTestCount} skipped) + ${stats.subPkgCount} subpackages (${stats.passedSubPkgCount} passed, ${stats.skippedSubPkgCount} skipped/no-test) across ${stats.totalShards} shards (${stats.covFileCount} atomic cov files).\n`,
  );
  process.stdout.write(`Go coverage: ${actual}% (minimum ${minCov}%)\n`);
  if (actual < minCov) {
    throw new Error(`Go coverage ${actual}% is below required ${minCov}%`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  try {
    if (cmd === 'run') await cmdRun(args);
    else if (cmd === 'merge') cmdMerge(args);
    else {
      process.stderr.write('Usage: go-test-shard.mjs <run|merge> [options]\n');
      process.exit(2);
    }
  } catch (err) {
    process.stderr.write(`${err.message || err}\n`);
    process.exit(1);
  }
}
