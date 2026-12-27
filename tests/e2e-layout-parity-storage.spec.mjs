import { test } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const harness = await readFile(new URL('../tools/layout-parity/harness.js', import.meta.url), 'utf8');
const origin = 'http://127.0.0.1:19191';
const editor = `<!doctype html><meta charset="utf-8">
<textarea aria-label="导入内容"></textarea><div id="contentArea"></div><button>复制全文</button>
<script>
  top.starts.push([localStorage.length, sessionStorage.length, location.pathname, document.featurePolicy.allowsFeature('fullscreen')]);
  localStorage.theme = 'temporary';
  sessionStorage.setItem('draft', 'temporary');
  window._activeRuleState = 'resolved';
  const box = document.querySelector('textarea');
  box.onkeydown = e => {
    if (e.key === 'Enter' && e.ctrlKey && e.metaKey) contentArea.textContent = box.value;
  };
  document.querySelector('button').onclick = () => navigator.clipboard.write([{
    types: ['text/html'], getType: async () => new Blob([contentArea.textContent]),
  }]);
</script>`;

test('排版对照采集独立保存每篇，保留宿主草稿并遵守页面嵌入限制', async ({ page }) => {
  const saves = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body>宿主页</body>' });
    if (path === '/harness.js') return route.fulfill({ contentType: 'text/javascript', body: harness });
    if (path === '/api/rules/active') return route.fulfill({ json: {} });
    if (path.startsWith('/save/')) {
      if (path.endsWith('.html')) saves.push(route.request().postData());
      return route.fulfill({ body: '' });
    }
    const headers = { 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), fullscreen=()' };
    if (path === '/deny') headers['X-Frame-Options'] = 'DENY';
    if (path === '/csp') headers['Content-Security-Policy'] = "frame-ancestors 'none'";
    return route.fulfill({ contentType: 'text/html', headers, body: editor });
  });
  await page.goto(origin);
  const result = await page.evaluate(async () => {
    await import('/harness.js');
    window.starts = [];
    localStorage.theme = 'dark';
    sessionStorage.draft = '未保存';
    const read = () => [localStorage.theme, sessionStorage.draft, document.querySelectorAll('iframe').length];
    await window.__layoutCaptureAll([]);
    const empty = read();
    localStorage.theme = 'dark';
    sessionStorage.draft = '未保存';
    const samples = ['/mp/a', '/deny', '/csp', '/ft/b'].map((path, i) => ({
      path, account: 'test', input: { kind: 'text', id: String(i), value: 'demo' + i },
    }));
    const rows = await window.__layoutCaptureAll(samples);
    return { empty, after: read(), starts: window.starts, ok: rows.map(r => r.ok) };
  });
  assert.deepEqual(result.empty, ['dark', '未保存', 0]);
  assert.deepEqual(result.after, result.empty);
  assert.deepEqual(result.ok, [true, false, false, true]);
  assert.deepEqual(result.starts, [[0, 0, '/mp/a', false], [0, 0, '/ft/b', false]]);
  assert.deepEqual(saves, ['demo0', 'demo3']);
});
