import { test } from '@playwright/test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const harness = await readFile(new URL('../tools/layout-parity/harness.js', import.meta.url), 'utf8');
const origin = 'http://127.0.0.1:19191';
const editor = `<!doctype html><meta charset="utf-8">
<textarea aria-label="导入内容"></textarea><div id="contentArea"></div><button>复制全文</button>
<script>
  window.addEventListener('pagehide', () => top.writePeer?.());
  top.starts.push([localStorage.length, sessionStorage.length, location.pathname, document.featurePolicy.allowsFeature('fullscreen')]);
  localStorage.theme = 'temporary';
  sessionStorage.setItem('draft', 'temporary');
  if (localStorage.getItem('theme') !== 'temporary' || sessionStorage.draft !== 'temporary') throw Error('读写不一致');
  window._activeRuleState = 'resolved';
  const box = document.querySelector('textarea');
  box.onkeydown = e => {
    if (e.key === 'Enter' && e.ctrlKey && e.metaKey) contentArea.textContent = box.value;
  };
  document.querySelector('button').onclick = () => navigator.clipboard.write([{
    types: ['text/html'], getType: async () => new Blob([contentArea.textContent]),
  }]);
</script>`;

async function openHarness(page, onSave) {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body>宿主页</body>' });
    if (path === '/harness.js') return route.fulfill({ contentType: 'text/javascript', body: harness });
    if (path === '/api/rules/active') return route.fulfill({ json: {} });
    if (path.startsWith('/save/')) {
      const status = await onSave(path, route.request().postData());
      return route.fulfill({ status: status ?? 200, body: '' });
    }
    const headers = { 'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), fullscreen=()' };
    if (path === '/deny') headers['X-Frame-Options'] = 'DENY';
    if (path === '/csp') headers['Content-Security-Policy'] = "frame-ancestors 'none'";
    return route.fulfill({ contentType: 'text/html', headers, body: editor });
  });
  await page.goto(origin);
}

test('排版对照采集独立保存每篇，保留宿主草稿并遵守页面嵌入限制', async ({ page }) => {
  const saves = [];
  await openHarness(page, (path, body) => {
    if (path.endsWith('.html')) saves.push(body);
  });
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

test('编辑器退出时影子树中的临时页写入并关闭，数据仍保留，拒绝重叠调用', async ({ page }) => {
  const summaries = [];
  await openHarness(page, async (path, body) => {
    if (path.endsWith('capture-results.json')) summaries.push(JSON.parse(body).map(row => row.name));
    if (!path.endsWith('.html')) return;
    await page.evaluate(async () => {
      localStorage.theme = '日间';
      sessionStorage.draft = '正在编辑';
      const host = document.body.appendChild(document.createElement('div'));
      const other = await window.openPeer(host.attachShadow({ mode: 'closed' }));
      window.whileCapturing = [other.contentWindow.localStorage.length, other.contentWindow.sessionStorage.length];
      window.writePeer = () => {
        other.contentWindow.localStorage.note = '保留';
        other.contentWindow.sessionStorage.draft = '新草稿';
        other.remove();
      };
    });
  });
  const result = await page.evaluate(async () => {
    await import('/harness.js');
    window.starts = [];
    window.openPeer = (parent = document.body) => new Promise(resolve => {
      const peer = document.createElement('iframe');
      peer.credentialless = true;
      peer.srcdoc = '<body>同源临时页</body>';
      peer.onload = () => resolve(peer);
      parent.appendChild(peer);
    });
    const pending = window.__layoutCaptureAll([{ path: '/mp/a', account: 'test', input: { kind: 'text', id: 'a', value: 'demo' } }]);
    const busy = await window.__layoutCaptureAll([]).then(() => '', err => err.message);
    const rows = await pending;
    const other = await window.openPeer();
    const data = [other.contentWindow.localStorage.note, other.contentWindow.sessionStorage.draft];
    other.remove();
    return { busy, rows, data, whileCapturing: window.whileCapturing, host: [localStorage.theme, sessionStorage.draft], frames: window.length };
  });
  assert.deepEqual(result.data, ['保留', '新草稿']);
  assert.deepEqual(result.whileCapturing, [0, 0]);
  assert.deepEqual(result.host, ['日间', '正在编辑']);
  assert.match(result.busy, /正在采集/);
  assert.equal(result.rows[0].ok, true);
  assert.deepEqual(summaries, [['test--a']]);
  assert.equal(result.frames, 0);
});

test('单篇保存失败后能继续，汇总保存失败后可重新采集', async ({ page }) => {
  let summaries = 0;
  await openHarness(page, path => {
    if (path.endsWith('--a.html') || (path.endsWith('capture-results.json') && ++summaries === 1)) return 500;
  });
  const result = await page.evaluate(async () => {
    await import('/harness.js');
    window.starts = [];
    const sample = id => ({ path: '/mp/' + id, account: 'test', input: { kind: 'text', id, value: id } });
    const error = await window.__layoutCaptureAll(['a', 'b'].map(sample)).then(() => '', err => err.message);
    const first = window.__layoutCaptureResults.map(row => row.ok);
    const done = window.__layoutCaptureDone;
    const retry = await window.__layoutCaptureAll([sample('c')]);
    return { error, first, done, retry: retry.map(row => row.ok), starts: starts.map(row => row.slice(0, 2)), frames: window.length };
  });
  assert.match(result.error, /capture-results.json.*500/);
  assert.deepEqual(result.first, [false, true]);
  assert.equal(result.done, false);
  assert.deepEqual(result.retry, [true]);
  assert.deepEqual(result.starts, [[0, 0], [0, 0], [0, 0]]);
  assert.equal(result.frames, 0);
});
