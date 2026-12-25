#!/usr/bin/env node

import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const root = process.cwd();
const syntaxRoots = ['public/js', 'render-service', 'tests', 'tools'];
const graphRoots = ['public/js', 'render-service'];
const extensions = new Set(['.js', '.mjs']);

function walk(relativeRoot) {
  const absoluteRoot = path.join(root, relativeRoot);
  if (!existsSync(absoluteRoot)) return [];
  const files = [];
  const visit = absolute => {
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const candidate = path.join(absolute, entry.name);
      if (entry.isDirectory()) visit(candidate);
      else if (entry.isFile() && extensions.has(path.extname(entry.name))) files.push(candidate);
    }
  };
  visit(absoluteRoot);
  return files;
}

const syntaxFiles = new Set([
  ...syntaxRoots.flatMap(walk),
  path.join(root, 'playwright.config.mjs'),
]);
const sortedSyntaxFiles = [...syntaxFiles].sort();
const syntaxErrors = new Array(sortedSyntaxFiles.length).fill(null);
const concurrency = Math.max(1, Math.min(os.availableParallelism?.() ?? os.cpus().length, 8));
let nextIndex = 0;
async function checkWorker() {
  while (true) {
    const idx = nextIndex++;
    if (idx >= sortedSyntaxFiles.length) return;
    const filename = sortedSyntaxFiles[idx];
    try {
      await execFileAsync(process.execPath, ['--check', filename], { encoding: 'utf8' });
    } catch (error) {
      syntaxErrors[idx] = String(error.stderr || error.message).trim();
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, () => checkWorker()));
const failedSyntax = syntaxErrors.filter(Boolean);
if (failedSyntax.length) {
  process.stderr.write(failedSyntax.join('\n') + '\n');
  process.exit(1);
}

// node:test 的测试文件不往标准输出打字：子进程的标准输出夹在测试结果中间、第三个字节是汉字时，
// Node 22 的测试运行器把它当结果去解，整个文件报 Unable to deserialize（2026-12-15 发版被拦）。
// 要留话用 t.diagnostic；editor-host.mjs 一载入就关掉控制台，不再恢复。
const stdoutWrite = /\bconsole\.(?:log|info)\s*\(|\bconsole\.(?:log|info)\s*=(?!\s*\(\)\s*=>\s*\{\s*\})|Object\.assign\(\s*console\b/;
const stdoutWrites = [];
for (const filename of [...syntaxFiles].sort()) {
  const rel = path.relative(root, filename);
  if (!/^tests\/(?:helpers\/.+|[^/]+\.test)\.mjs$/.test(rel)) continue;
  readFileSync(filename, 'utf8').split('\n').forEach((line, index) => {
    if (stdoutWrite.test(line)) stdoutWrites.push(`${rel}:${index + 1}: ${line.trim()}`);
  });
}
if (stdoutWrites.length) {
  process.stderr.write(`测试文件别往标准输出打字（改用 t.diagnostic）：\n${stdoutWrites.join('\n')}\n`);
  process.exit(1);
}

function resolveImport(from, specifier) {
  if (!specifier.startsWith('.')) return '';
  const raw = path.resolve(path.dirname(from), specifier);
  for (const candidate of [raw, `${raw}.js`, `${raw}.mjs`, path.join(raw, 'index.js'), path.join(raw, 'index.mjs')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return '';
}

const graphFiles = new Set(graphRoots.flatMap(walk));
const graph = new Map();
const staticImport = /\b(?:import|export)\s+(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/g;
const dynamicImport = /\bimport\(\s*['"]([^'"]+)['"](?:\s*\+\s*assetQuery)?\s*\)/g;
for (const filename of graphFiles) {
  const source = readFileSync(filename, 'utf8');
  const dependencies = new Set();
  for (const pattern of [staticImport, dynamicImport]) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      const resolved = resolveImport(filename, match[1]);
      if (resolved && graphFiles.has(resolved)) dependencies.add(resolved);
    }
  }
  graph.set(filename, [...dependencies]);
}

const visiting = new Set();
const visited = new Set();
const stack = [];
const cycles = [];
function visit(filename) {
  if (visiting.has(filename)) {
    const start = stack.indexOf(filename);
    cycles.push([...stack.slice(start), filename]);
    return;
  }
  if (visited.has(filename)) return;
  visiting.add(filename);
  stack.push(filename);
  for (const dependency of graph.get(filename) || []) visit(dependency);
  stack.pop();
  visiting.delete(filename);
  visited.add(filename);
}
for (const filename of [...graph.keys()].sort()) visit(filename);

if (cycles.length) {
  for (const cycle of cycles) {
    process.stderr.write(`import cycle: ${cycle.map(file => path.relative(root, file)).join(' -> ')}\n`);
  }
  process.exit(1);
}

process.stdout.write(`JS quality gate ok: ${syntaxFiles.size} files, ${graph.size} module graph nodes\n`);
