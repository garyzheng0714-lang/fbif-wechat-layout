import test from 'node:test';
import assert from 'node:assert/strict';

import { stripBuildVersionSearch } from '../public/js/site-base.js';

// 刷新提示本身（编辑器 frontend/src/editor/version-refresh.ts）在 frontend/tests/version-refresh.test.ts。

test('build version is stripped from page search without dropping other params', () => {
  assert.deepEqual(stripBuildVersionSearch(''), { changed: false, search: '' });
  assert.deepEqual(stripBuildVersionSearch('?account=fbif'), { changed: false, search: '?account=fbif' });
  assert.deepEqual(stripBuildVersionSearch('?v=bff485e'), { changed: true, search: '' });
  assert.deepEqual(stripBuildVersionSearch('?v=bff485e&account=legacy'), { changed: true, search: '?account=legacy' });
  assert.deepEqual(stripBuildVersionSearch('?account=legacy&v=bff485e'), { changed: true, search: '?account=legacy' });
});
