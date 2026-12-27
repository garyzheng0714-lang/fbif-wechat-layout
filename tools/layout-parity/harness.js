// 在网页编辑器里跑：照人的操作导入一篇、点复制，把剪贴板里的 HTML 存成金样。
// 由 server.mjs 提供，在排版工具同源的任意页面里 `await import('http://127.0.0.1:19192/harness.js')` 后调
// `window.__layoutCaptureAll(samples)`，结果在 `window.__layoutCaptureResults`。用法见 README.md。
const HELPER = new URL(import.meta.url).origin; // 从哪儿加载就回哪儿（127.0.0.1 或 localhost 都行）

// 图片地址两边一定不同（网页转 blob/data，接口转存 OSS），金样里统一换成 IMG。
export function normalizeImageSources(html) {
  return String(html).replace(/(<img\b[^>]*?\ssrc=")[^"]*(")/gi, '$1IMG$2');
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check, what, timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await check();
    if (value) return value;
    await sleep(300);
  }
  throw new Error(`等不到${what}`);
}

async function fixtureFile(win, name, type) {
  const resp = await fetch(`${HELPER}/fixture/${name}`);
  if (!resp.ok) throw new Error(`取不到输入文件 ${name}：HTTP ${resp.status}`);
  return new win.File([await resp.blob()], name, { type });
}

async function save(name, body) {
  const resp = await fetch(`${HELPER}/save/${name}`, { method: 'POST', body });
  if (!resp.ok) throw new Error(`存不下 ${name}：HTTP ${resp.status}`);
}

// 复制写剪贴板的那一下记下来（嵌在页面里的编辑器没有焦点，真剪贴板写不进去）。
function installClipboardRecorder(win) {
  const copied = [];
  Object.defineProperty(win.navigator, 'clipboard', {
    configurable: true,
    value: {
      write: async items => {
        for (const item of items) {
          if (item.types.includes('text/html')) copied.push(await (await item.getType('text/html')).text());
        }
      },
      writeText: async () => {},
      readText: async () => '',
    },
  });
  return copied;
}

// 嵌着的页面常不在屏幕上，requestAnimationFrame 不触发、image.decode() 不结束，预览整帧提交就卡住。
// 换成定时器、加载完就算解码好：只改时机，不改排出来的 HTML。
function ensureAnimationFrames(win) {
  win.requestAnimationFrame = cb => win.setTimeout(() => cb(win.performance.now()), 16);
  win.HTMLImageElement.prototype.decode = function decodeWhenLoaded() {
    return new Promise((resolve, reject) => {
      if (this.complete && this.naturalWidth > 0) return resolve();
      this.addEventListener('load', () => resolve(), { once: true });
      this.addEventListener('error', () => reject(new Error('图片加载失败')), { once: true });
    });
  };
}

const MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  markdown: 'text/markdown',
};

// 和人一样：Word、Markdown 点「上传文件」；文字和链接填进导入框按 Cmd+Enter（红线 32 的手输提交）。
async function importInput(win, input) {
  const doc = win.document;
  if (input.kind === 'docx' || input.kind === 'markdown') {
    const fileInput = await waitFor(() => doc.querySelector('.ed-import-actions input[type=file]'), '上传入口');
    const dt = new win.DataTransfer();
    dt.items.add(await fixtureFile(win, input.file, MIME[input.kind]));
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new win.Event('change', { bubbles: true }));
    return;
  }
  const box = await waitFor(() => doc.querySelector('textarea[aria-label="导入内容"]'), '导入框');
  Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set.call(box, input.value);
  box.dispatchEvent(new win.Event('input', { bubbles: true }));
  await sleep(100);
  box.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, ctrlKey: true, bubbles: true }));
}

const copyButton = doc => [...doc.querySelectorAll('button')].find(b => /^(复制全文|已复制)/.test(b.textContent.trim()));

// 公众号要把本篇「更多文章」关掉（接口不出这一块，关掉才逐字可比）。各账号叫法不同（更多文章、推荐文章），
// 认它下挂的卡片编辑区：开着才有，往上找到同一行的开关点掉；没有它（本来关着，或账号没有底部区域）就不动。
async function moreArticlesOff(win) {
  const doc = win.document;
  await waitFor(() => doc.querySelector('[role=switch]'), '底部区域', 3000).catch(() => null);
  await sleep(500);
  let row = doc.querySelector('.ed-ma');
  while (row && !row.querySelector('[role=switch]')) row = row.parentElement;
  if (!row) return;
  const toggle = row.querySelector('[role=switch]');
  if (toggle.getAttribute('aria-checked') === 'true') toggle.click();
  await waitFor(() => toggle.getAttribute('aria-checked') === 'false' && !doc.querySelector('.ed-ma'), '更多文章关上');
  await sleep(1500);
}

async function captureIn(win, { account, input, noMoreArticles = false }) {
  ensureAnimationFrames(win);
  await waitFor(() => win._activeRuleState === 'resolved', '规则加载');
  const copied = installClipboardRecorder(win);
  await importInput(win, input);
  await waitFor(() => {
    const area = win.document.getElementById('contentArea');
    const button = copyButton(win.document);
    return area && area.textContent.trim().length > 0 && button && !button.disabled;
  }, '预览出来、复制键能点');
  if (noMoreArticles) await moreArticlesOff(win);
  const html = await waitFor(async () => {
    const before = copied.length;
    copyButton(win.document).click();
    for (let i = 0; i < 20 && copied.length === before; i++) await sleep(150);
    if (copied.length > before) return copied[copied.length - 1];
    await sleep(700);
    return null;
  }, '复制成功', 60000);
  const name = `${account}--${input.id}`;
  await save(`${name}.html`, normalizeImageSources(html));
  const rules = await (await fetch(`/api/rules/active?account=${encodeURIComponent(account)}`, { cache: 'no-store' })).text();
  await save(`rules--${account}.json`, rules);
  if (input.kind === 'url') {
    const payload = await (await fetch('/api/fetch-article', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: input.value, account }),
    })).text();
    await save(`${name}.fetch.json`, payload);
  }
  return { name, bytes: html.length, images: (html.match(/<img\b/gi) || []).length };
}

// 本地采集入口代填身份。编辑器由浏览器直接加载，沿用它的响应头和嵌入限制。
async function captureSample(sample) {
  const url = new URL(sample.path, document.baseURI);
  if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) throw new Error('编辑器必须同源');
  const frame = document.createElement('iframe');
  if (window !== window.top || window.credentialless || !('credentialless' in frame)) {
    throw new Error('请在支持临时隔离页面的普通 Chromium 标签页采集');
  }
  frame.credentialless = true;
  frame.srcdoc = '<!doctype html><body>';
  frame.style.cssText = 'position:fixed;left:0;top:0;width:1440px;height:900px;border:0;background:#fff;z-index:99999';
  try {
    const ready = new Promise(resolve => frame.addEventListener('load', resolve, { once: true }));
    document.body.appendChild(frame);
    await ready;
    const isolated = frame.contentWindow;
    const peers = 'iframe[credentialless]';
    if (!isolated.credentialless || isolated.localStorage.length || isolated.sessionStorage.length ||
        [...document.querySelectorAll(peers)].some(other => other !== frame)) {
      throw new Error('隔离存储不可用或正在共用，请换空白标签页采集');
    }
    const { localStorage: local, sessionStorage: session } = isolated;
    const editor = isolated.document.createElement('iframe');
    editor.credentialless = true;
    editor.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0';
    editor.src = url.href;

    // 同一标签页的临时帧共用存储。另一个帧即使写完就退出，也不能再清空这个区。
    let shared = false;
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes' && record.target !== frame) shared = true;
        for (const node of record.addedNodes) {
          if (node.matches?.(peers) || node.querySelector?.(peers)) shared = true;
        }
      }
    });
    observer.observe(document, { subtree: true, childList: true, attributeFilter: ['credentialless'] });
    isolated.addEventListener('storage', event => {
      if (event.url !== url.href) shared = true;
    });
    let result;
    try {
      const loaded = new Promise(resolve => editor.addEventListener('load', resolve, { once: true }));
      isolated.document.body.appendChild(editor);
      await loaded;
      if (!editor.contentDocument || editor.contentWindow.location.href !== url.href ||
          editor.contentDocument.contentType !== 'text/html' || !editor.contentWindow.credentialless) {
        throw new Error('编辑器加载失败或已跳转');
      }
      // storage 只通知其他文档，编辑器自己收到的事件一定来自别处。
      editor.contentWindow.addEventListener('storage', () => { shared = true; });
      result = await captureIn(editor.contentWindow, sample);
    } finally {
      editor.remove();
      observer.disconnect();
      if (!shared) {
        local.clear();
        session.clear();
      }
    }
    if (shared) throw new Error('有其他页面共用临时存储，已保留数据，请换空白标签页重试');
    return result;
  } finally {
    frame.remove();
  }
}

window.__layoutCaptureAll = async samples => {
  if (window.__layoutCaptureRunning) throw new Error('当前标签页正在采集，请等待完成');
  window.__layoutCaptureRunning = true;
  try {
    const results = [];
    window.__layoutCaptureResults = results;
    window.__layoutCaptureDone = false;
    for (const sample of samples) {
      try {
        results.push({ ok: true, ...(await captureSample(sample)) });
      } catch (err) {
        results.push({ ok: false, name: `${sample.account}--${sample.input.id}`, error: String(err && err.message || err) });
      }
    }
    await save('capture-results.json', JSON.stringify(results, null, 2));
    window.__layoutCaptureDone = true;
    return results;
  } finally {
    window.__layoutCaptureRunning = false;
  }
};
