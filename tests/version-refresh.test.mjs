import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { stripBuildVersionSearch } from '../public/js/site-base.js';

// 刷新提示本身（编辑器 frontend/src/editor/version-refresh.ts）在 frontend/tests/version-refresh.test.ts。

test('build version is stripped from page search without dropping other params', () => {
  assert.deepEqual(stripBuildVersionSearch(''), { changed: false, search: '' });
  assert.deepEqual(stripBuildVersionSearch('?account=fbif'), { changed: false, search: '?account=fbif' });
  assert.deepEqual(stripBuildVersionSearch('?v=bff485e'), { changed: true, search: '' });
  assert.deepEqual(stripBuildVersionSearch('?v=bff485e&account=legacy'), { changed: true, search: '?account=legacy' });
  assert.deepEqual(stripBuildVersionSearch('?account=legacy&v=bff485e'), { changed: true, search: '?account=legacy' });
});

test('本地开发模式给新加载的排版内核使用新的构建号', async () => {
  const source = await readFile(new URL('../frontend/src/lib/kernel.ts', import.meta.url), 'utf8');
  assert.match(source, /rawBuildId === 'dev'/);
  assert.match(source, /buildId: isDev \? `dev-\$\{Date\.now\(\)\}` : rawBuildId/);
  // 内核地址只在 kernelURL 一处拼：带上这次的构建号
  assert.match(source, /`\$\{path\}\?v=\$\{encodeURIComponent\(buildId\)\}`, document\.baseURI/);
  assert.match(source, /export async function kernel<T>[\s\S]*?kernelURL\(`js\/\$\{path\}`, buildId\)/);
});
