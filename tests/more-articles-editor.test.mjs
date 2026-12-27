// 「更多文章」卡片编辑（public/js/more-articles-editor.js）：选封面的图从哪来、抓链接按卡片收口（红线 15、25）。
// 界面在 frontend/src/editor/MoreArticles.tsx，这里只考编辑器本身。
import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { parseHTML } from 'linkedom';
import {
  buildCoverPickerSources,
  coverPickerImageSource,
  createMoreArticlesEditor,
} from '../public/js/more-articles-editor.js';
import {
  isValidMoreArticleUrl,
  shouldAutoFetchMoreArticleUrl,
} from '../public/js/more-articles-meta.js';
import { deferred, flush, tick } from './helpers/async.mjs';

const STORE_KEY = 'more_articles_v1::fbif';

test('选封面：本页的图直接读', () => {
  assert.deepEqual(
    coverPickerImageSource('blob:http://127.0.0.1:19092/abc'),
    { src: 'blob:http://127.0.0.1:19092/abc', crossOrigin: false },
  );
  assert.deepEqual(
    coverPickerImageSource('/api/doc-cache/hash/image.png'),
    { src: '/api/doc-cache/hash/image.png', crossOrigin: false },
  );
});

test('选封面：同站的完整网址直接读', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: { origin: 'http://127.0.0.1:19092' }, configurable: true });
  try {
    assert.deepEqual(
      coverPickerImageSource('http://127.0.0.1:19092/api/doc-cache/hash/image.png'),
      { src: 'http://127.0.0.1:19092/api/doc-cache/hash/image.png', crossOrigin: false },
    );
  } finally {
    if (previous === undefined) delete globalThis.location;
    else Object.defineProperty(globalThis, 'location', previous);
  }
});

test('选封面：外站的图走图片代理，才能画进画布', () => {
  const proxied = '/api/image-proxy?url=https%3A%2F%2Fmmbiz.qpic.cn%2Fsz_mmbiz_jpg%2Fcover%2F0%3Fwx_fmt%3Djpeg';
  assert.deepEqual(coverPickerImageSource('https://mmbiz.qpic.cn/sz_mmbiz_jpg/cover/0?wx_fmt=jpeg'), { src: proxied, crossOrigin: true });
  assert.deepEqual(coverPickerImageSource('//mmbiz.qpic.cn/sz_mmbiz_jpg/cover/0?wx_fmt=jpeg'), { src: proxied, crossOrigin: true });
});

test('选封面：这张卡自己的图在前，本文的图兜底，重复的只留一张', () => {
  const sources = buildCoverPickerSources(
    {
      cover_data_url: 'data:image/jpeg;base64,custom',
      imgurl: 'https://mmbiz.qpic.cn/cover.jpg?wx_fmt=jpeg',
      image_urls: ['https://mmbiz.qpic.cn/body-1.jpg?wx_fmt=jpeg', 'https://mmbiz.qpic.cn/cover.jpg?wx_fmt=jpeg'],
    },
    ['https://mmbiz.qpic.cn/body-2.jpg?wx_fmt=jpeg', 'https://mmbiz.qpic.cn/body-1.jpg?wx_fmt=jpeg'],
  );
  assert.deepEqual(sources, [
    'data:image/jpeg;base64,custom',
    'https://mmbiz.qpic.cn/cover.jpg?wx_fmt=jpeg',
    'https://mmbiz.qpic.cn/body-1.jpg?wx_fmt=jpeg',
    'https://mmbiz.qpic.cn/body-2.jpg?wx_fmt=jpeg',
  ]);
});

test('链接只认公众号文章', () => {
  assert.equal(isValidMoreArticleUrl('https://mp.weixin.qq.com/s/example'), true);
  assert.equal(isValidMoreArticleUrl('https://mp.weixin.qq.com/s?__biz=example'), true);
  assert.equal(isValidMoreArticleUrl('https://weixin.qq.com/s/example'), true);
  assert.equal(isValidMoreArticleUrl('https://mp.weixin.qq.com/not-an-article'), false);
  assert.equal(isValidMoreArticleUrl('https://foo.weixin.qq.com/s/example'), false);
  assert.equal(isValidMoreArticleUrl('https://not-wechat.example.com/s/example'), false);
  assert.equal(shouldAutoFetchMoreArticleUrl('https://mp.weixin.qq.com/s/x', ''), true);
  assert.equal(shouldAutoFetchMoreArticleUrl('https://mp.weixin.qq.com/s/x', 'https://mp.weixin.qq.com/s/x'), false);
});

// 搭一个假页面：本机存储、规则里的默认推荐、抓链接的接口。
async function withEditorHost(fetchImpl, run) {
  const { document, window } = parseHTML('<!doctype html><html><body></body></html>');
  const saved = new Map();
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, String(value)),
    removeItem: key => saved.delete(key),
  };
  const keys = ['window', 'document', 'localStorage', 'location', 'fetch', 'createImageBitmap', 'Image'];
  const previous = Object.fromEntries(keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const previousWarn = console.warn;
  console.warn = () => {};
  Object.assign(globalThis, {
    window,
    document,
    localStorage: storage,
    location: { pathname: '/mp/fbif', origin: 'http://localhost:19090' },
    fetch: fetchImpl,
  });
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  window._activeConfig = {
    config: {
      more_articles_enabled: true,
      more_articles_default_cards: [{
        href: 'https://mp.weixin.qq.com/s/default-recommended',
        title: '默认推荐',
        imgurl: 'https://mmbiz.qpic.cn/default-recommended.jpg',
      }],
    },
  };
  const previewCalls = [];
  const open = () => createMoreArticlesEditor({ pushPreview: cards => { previewCalls.push(structuredClone(cards)); } });
  let editor = open();
  function reopen() {
    editor.destroy();
    editor = open();
    editor.reload();
    return editor;
  }
  try {
    await run({ editor, reopen, previewCalls, stored: () => JSON.parse(saved.get(STORE_KEY) || '[]') });
  } finally {
    editor.destroy();
    // 销毁时取消了链接框的定时器。等本轮缩略图的 Promise 收尾后再还原全局。
    await setImmediate();
    console.warn = previousWarn;
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor === undefined) delete globalThis[key];
      else Object.defineProperty(globalThis, key, descriptor);
    }
  }
}

test('第一次打开、删到一张不剩、恢复默认，都回到规则里的默认推荐', async () => {
  await withEditorHost(async () => { throw new Error('不该抓'); }, async ({ editor, stored }) => {
    editor.reload();
    assert.deepEqual(editor.view().map(c => c.url), ['https://mp.weixin.qq.com/s/default-recommended']);
    assert.equal(editor.view()[0].canCrop, true);

    editor.add();
    assert.equal(editor.view().length, 2);
    assert.equal(editor.view()[1].url, '');
    assert.equal(editor.view()[1].canCrop, false, '没封面不能裁');

    editor.remove(editor.view()[0].key);
    editor.remove(editor.view()[0].key);
    assert.deepEqual(editor.view().map(c => c.url), ['https://mp.weixin.qq.com/s/default-recommended']);

    editor.add();
    editor.reset();
    assert.deepEqual(stored().map(c => c.href), ['https://mp.weixin.qq.com/s/default-recommended']);
  });
});

test('删掉最后一张卡后，即使默认推荐存不下，重开也不会恢复已删卡', async t => {
  await withEditorHost(null, async ({ editor, reopen, stored, previewCalls }) => {
    const old = JSON.stringify([{ href: 'https://mp.weixin.qq.com/s/removed', title: '已删卡' }]);
    localStorage.setItem(STORE_KEY, old);
    editor.reload();
    const setItem = localStorage.setItem;
    let rejected = 0;
    const quota = t.mock.method(localStorage, 'setItem', (key, value) => {
      if (key === STORE_KEY && value.length > old.length) {
        rejected++;
        throw new DOMException('存储已满', 'QuotaExceededError');
      }
      setItem(key, value);
    });
    editor.remove(editor.view()[0].key);
    assert.equal(rejected, 1);
    assert.deepEqual(stored(), []);
    assert.equal(previewCalls.at(-1)[0].title, '默认推荐');
    quota.mock.restore();
    assert.equal(reopen().view()[0].url, 'https://mp.weixin.qq.com/s/default-recommended');
    assert.equal(stored()[0].title, '默认推荐');
  });
});

// 先让当前异步任务排好定时器。一次跳到终点会让中途新增的定时器从终点才开始计时。
async function advanceClock(t, ms) {
  await setImmediate();
  for (let elapsed = 0; elapsed < ms; elapsed++) {
    t.mock.timers.tick(1);
    await setImmediate();
  }
}

async function withPastedUrl(url, run) {
  const asked = [];
  const fetchImpl = async (_endpoint, options) => {
    asked.push(JSON.parse(options.body).url);
    return {
      ok: true,
      async json() {
        return {
          source_url: url,
          title: '新增文章要马上出现在预览',
          cover_url: 'https://mmbiz.qpic.cn/live-preview-new.jpg',
          image_urls: ['https://mmbiz.qpic.cn/live-preview-body.jpg'],
        };
      },
    };
  };
  await withEditorHost(fetchImpl, async ({ editor, previewCalls }) => {
    editor.reload();
    editor.setUrl(editor.view()[0].key, url);
    function assertFetched() {
      assert.deepEqual(asked, [url]);
      assert.deepEqual(editor.view()[0].status, { text: '已抓取', tone: 'success' });
      const latest = previewCalls.at(-1)?.[0];
      assert.equal(latest?.href, url);
      assert.equal(latest?.title, '新增文章要马上出现在预览');
      assert.equal(latest?.imgurl, 'https://mmbiz.qpic.cn/live-preview-new.jpg');
      assert.deepEqual(latest?.image_urls, ['https://mmbiz.qpic.cn/live-preview-body.jpg']);
    }
    await run({ asked, assertFetched });
  });
}

test('手机上粘贴只触发输入：停一下就自动抓，抓到的马上进预览', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withPastedUrl('https://mp.weixin.qq.com/s/live-preview-new', async ({ asked, assertFetched }) => {
    await advanceClock(t, 399);
    assert.deepEqual(asked, [], '停顿不足 400 毫秒时不抓取');
    await advanceClock(t, 1);
    assertFetched();
    await advanceClock(t, 500);
    assertFetched();
  });
});

test('保存和抓取同时到期，保存后的异步操作不影响抓取和预览', async () => {
  // 模拟时钟会连跑两个到期回调，真实定时器会在中间执行微任务。换链接避开抓取缓存。
  await withPastedUrl('https://mp.weixin.qq.com/s/live-preview-order', async ({ assertFetched }) => {
    await tick(900);
    assertFetched();
  });
});

// 卡片移除后，即使漏清计时器，回调也可能提前返回。直接计数输入时登记的回调。
function trackInputTimers(t, editor, key, url) {
  const schedule = globalThis.setTimeout;
  let fired = 0;
  const timers = t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) =>
    schedule(() => { fired++; fn(...args); }, ms));
  try { editor.setUrl(key, url); } finally { timers.mock.restore(); }
  return () => fired;
}

test('链接输入后立即关闭编辑器，未到期的保存和抓取都取消', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fetchImpl = t.mock.fn(async () => { throw new Error('不该抓'); });
  await withEditorHost(fetchImpl, async ({ editor, stored, previewCalls }) => {
    editor.reload();
    const before = stored();
    const count = previewCalls.length;
    const writes = t.mock.method(globalThis.localStorage, 'setItem');
    const fired = trackInputTimers(t, editor, editor.view()[0].key, 'https://mp.weixin.qq.com/s/closed-editor');
    editor.destroy();
    await advanceClock(t, 1000);
    assert.equal(fired(), 0);
    assert.equal(fetchImpl.mock.callCount(), 0);
    assert.equal(writes.mock.callCount(), 0);
    assert.deepEqual(stored(), before);
    assert.equal(previewCalls.length, count);
  });
});

for (const [mode, label] of [['enter', '回车抓取'], ['auto', '定时抓取'], ['library', '加载封面图库']]) {
  test(`${label}已发出时关闭编辑器，迟到的结果不能覆盖重新打开后保存的文章`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const oldUrl = 'https://mp.weixin.qq.com/s/old-' + mode;
    const newUrl = 'https://mp.weixin.qq.com/s/new-' + mode;
    const pending = deferred();
    const reply = (url, title) => ({ ok: true, json: async () => ({ source_url: url, title, image_urls: ['/cover.jpg'] }) });
    const asked = [];
    const fetchImpl = async (_endpoint, options) => {
      const url = JSON.parse(options.body).url;
      asked.push(url);
      return url === oldUrl ? pending.promise : reply(url, '新文章');
    };
    await withEditorHost(fetchImpl, async ({ editor, reopen, previewCalls, stored }) => {
      editor.reload();
      const key = editor.view()[0].key;
      editor.setUrl(key, oldUrl);
      let task;
      if (mode === 'auto') await advanceClock(t, 400);
      else task = mode === 'library' ? editor.coverSources(key) : editor.fetchNow(key);
      assert.deepEqual(asked, [oldUrl]);

      const next = reopen();
      const newKey = next.view()[0].key;
      next.setUrl(newKey, newUrl);
      await next.fetchNow(newKey);
      await advanceClock(t, 400);
      assert.deepEqual(asked, [oldUrl, newUrl]);
      assert.equal(stored()[0].href, newUrl);
      assert.equal(stored()[0].title, '新文章');
      assert.equal(previewCalls.at(-1)?.[0]?.title, '新文章');
      const count = previewCalls.length;
      const writes = t.mock.method(globalThis.localStorage, 'setItem');
      pending.resolve(reply(oldUrl, '旧文章'));
      const result = await task;
      await setImmediate();
      assert.equal(writes.mock.callCount(), 0);
      assert.equal(previewCalls.length, count);
      assert.equal(stored()[0].href, newUrl);
      if (mode === 'library') assert.equal(result, null);
    });
  });
}

function mockCoverCanvas(t) {
  t.mock.method(document, 'createElement', () => ({
    getContext: () => ({ drawImage() {} }),
    toDataURL() { return 'data:image/jpeg;base64,' + this.width; },
  }));
}

// 用不同宽度标记两张图片，按指定顺序结束本地解码或图库加载。
function pendingCovers(t, editor) {
  mockCoverCanvas(t);
  const gallery = new Map();
  globalThis.createImageBitmap = file => file.promise;
  globalThis.Image = class {
    set src(url) {
      const load = gallery.get(url);
      if (!load) return queueMicrotask(() => this.onerror());
      load.promise.then(image => {
        Object.assign(this, image);
        this.onload();
      }, () => this.onerror());
    }
  };
  return (key, source, width) => {
    const load = deferred();
    const url = '/gallery-' + width + '.jpg';
    gallery.set(url, load);
    const task = source === '文件' ? editor.applyCoverFile(key, load) : editor.applyCoverUrl(key, url);
    return {
      success() { load.resolve({ width, height: 1 }); return task; },
      fail() { load.reject(new Error('图片不可用')); return task; },
    };
  };
}

for (const first of ['文件', '图库']) {
  for (const second of ['文件', '图库']) {
    test(`连续换封面：先选${first}后选${second}，第一张晚完成不能覆盖第二张`, async t => {
      await withEditorHost(null, async ({ editor, stored, previewCalls, reopen }) => {
        editor.reload();
        const key = editor.view()[0].key;
        const pick = pendingCovers(t, editor);
        const slow = pick(key, first, 1);
        await pick(key, second, 2).success();
        const count = previewCalls.length;
        const writes = t.mock.method(localStorage, 'setItem');
        await slow.success();
        const expected = 'data:image/jpeg;base64,2';
        assert.equal(stored()[0].cover_data_url, expected);
        assert.equal(previewCalls.at(-1)[0].cover_data_url, expected);
        assert.equal(previewCalls.length, count);
        assert.equal(writes.mock.callCount(), 0);
        const next = reopen();
        assert.equal(next.cropTarget(next.view()[0].key).src, expected);
      });
    });
  }
}

test('连续换封面：最后一张失败，保留已有封面和失败提示，忽略之前的成功或失败', async t => {
  await withEditorHost(null, async ({ editor, stored, previewCalls }) => {
    editor.reload();
    const key = editor.view()[0].key;
    const pick = pendingCovers(t, editor);
    await pick(key, '文件', 1).success();
    const count = previewCalls.length;
    const slow = pick(key, '图库', 2);
    const stale = pick(key, '文件', 3);
    const latest = pick(key, '图库', 4);
    await stale.fail();
    assert.equal(editor.view()[0].status.tone, 'loading');
    await latest.fail();
    await slow.success();
    assert.equal(editor.view()[0].status.text, '图片处理失败');
    assert.equal(stored()[0].cover_data_url, 'data:image/jpeg;base64,1');
    assert.equal(previewCalls.length, count);
  });
});

test('两张卡各自换封面，拖动不取消选图，删除后迟到的结果不再写入', async t => {
  await withEditorHost(null, async ({ editor, stored, previewCalls }) => {
    editor.reload();
    editor.add();
    const [a, b] = editor.view();
    const pick = pendingCovers(t, editor);
    const slow = pick(a.key, '文件', 1);
    await pick(b.key, '图库', 2).success();
    editor.move(a.key, 1);
    await slow.success();
    assert.deepEqual(stored().map(c => c.cover_data_url), ['data:image/jpeg;base64,2', 'data:image/jpeg;base64,1']);
    const removed = pick(b.key, '图库', 3);
    editor.remove(b.key);
    const count = previewCalls.length;
    await removed.success();
    assert.equal(previewCalls.length, count);
    assert.deepEqual(stored().map(c => c.cover_data_url), ['data:image/jpeg;base64,1']);
  });
});

for (const [mode, label] of [
  ['space', '给同一链接加空格'],
  ['auto', '自动抓取成功'],
  ['error', '自动抓取失败'],
  ['library', '加载同一篇文章的图库'],
]) {
  test(`换图过程中${label}，处理完成后保留手选封面`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const url = 'https://mp.weixin.qq.com/s/cover-' + mode;
    const asked = [];
    const fetchImpl = async (_endpoint, options) => {
      asked.push(JSON.parse(options.body).url);
      if (mode === 'error') throw new Error('合成请求失败');
      return { ok: true, json: async () => ({ source_url: url, title: '同一篇文章', image_urls: ['/body.jpg'] }) };
    };
    await withEditorHost(fetchImpl, async ({ editor, reopen, stored, previewCalls }) => {
      const pending = deferred();
      globalThis.createImageBitmap = () => pending.promise;
      mockCoverCanvas(t);
      editor.reload();
      const key = editor.view()[0].key;
      editor.setUrl(key, url);
      if (mode === 'space') await editor.fetchNow(key);
      const work = editor.applyCoverFile(key, 'chosen');
      if (mode === 'space') editor.setUrl(key, url + ' ');
      if (mode === 'library') await editor.coverSources(key);
      else await advanceClock(t, 400);
      assert.deepEqual(asked, [url]);
      if (mode === 'error') assert.equal(editor.view()[0].status.tone, 'error');
      pending.resolve({ width: 1, height: 1 });
      await work;
      const picked = 'data:image/jpeg;base64,1';
      assert.equal(stored()[0].href, url);
      assert.equal(stored()[0].cover_data_url, picked);
      assert.equal(previewCalls.at(-1)[0].cover_data_url, picked);
      assert.deepEqual(editor.view()[0].status, { text: '已替换', tone: 'success' });
      const next = reopen();
      assert.equal(next.cropTarget(next.view()[0].key).src, picked);
    });
  });
}

test('换图时清空链接会结束加载，改链再粘回原链接也不接收之前的封面', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await withEditorHost(null, async ({ editor, stored, previewCalls }) => {
    const pending = deferred();
    globalThis.createImageBitmap = file => file === 'old' ? pending.promise : { width: 1, height: 1 };
    mockCoverCanvas(t);
    editor.reload();
    const { key, url } = editor.view()[0];
    const old = editor.applyCoverFile(key, 'old');
    editor.setUrl(key, '');
    assert.equal(editor.view()[0].status, null);
    editor.setUrl(key, url);
    await editor.applyCoverFile(key, 'new');
    const count = previewCalls.length;
    const writes = t.mock.method(localStorage, 'setItem');
    pending.resolve({ width: 2, height: 1 });
    await old;
    assert.equal(writes.mock.callCount(), 0);
    assert.equal(previewCalls.length, count);
    assert.equal(stored()[0].cover_data_url, 'data:image/jpeg;base64,1');
    assert.equal(editor.view()[0].status.text, '已替换');
  });
});

test('关闭时还在处理的封面不能写回，重新打开后仍能换封面', async t => {
  await withEditorHost(async () => { throw new Error('不该抓'); }, async ({ editor, reopen, stored, previewCalls }) => {
    const pending = deferred();
    globalThis.createImageBitmap = file => file === 'old' ? pending.promise : { width: 1, height: 1 };
    mockCoverCanvas(t);
    editor.reload();
    const oldCover = editor.applyCoverFile(editor.view()[0].key, 'old');
    const next = reopen();
    await next.applyCoverFile(next.view()[0].key, 'new');
    assert.equal(stored()[0].cover_data_url, 'data:image/jpeg;base64,1');
    assert.equal(previewCalls.at(-1)?.[0]?.cover_data_url, 'data:image/jpeg;base64,1');
    const count = previewCalls.length;
    const writes = t.mock.method(globalThis.localStorage, 'setItem');
    pending.resolve({ width: 2, height: 1 });
    await oldCover;
    assert.equal(writes.mock.callCount(), 0);
    assert.equal(stored()[0].cover_data_url, 'data:image/jpeg;base64,1');
    assert.equal(previewCalls.length, count);
  });
});

for (const [event, label] of [['input', '输入'], ['fetch', '抓取成功'], ['cover', '换封面成功']]) {
  for (const sync of [true, false]) {
    test(`${label}通知时${sync ? '同步' : '下一微任务'}关闭，重开保留两张卡且旧编辑器不再写入`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const link = 'https://mp.weixin.qq.com/s/notice-' + event + '-' + sync;
      const second = { href: link + '-second', title: '未编辑的卡' };
      const fetchImpl = async (_endpoint, options) => ({
        ok: true, json: async () => ({ source_url: JSON.parse(options.body).url, title: '新文章' }),
      });
      await withEditorHost(fetchImpl, async ({ editor, reopen, stored, previewCalls }) => {
        localStorage.setItem(STORE_KEY, JSON.stringify([{ href: link, title: '原稿' }, second]));
        editor.reload();
        await setImmediate();
        const key = editor.view()[0].key;
        const writes = t.mock.method(localStorage, 'setItem');
        const counts = () => [writes.mock.callCount(), previewCalls.length];
        let atClose;
        function close() {
          editor.destroy();
          atClose = counts();
        }
        const unsubscribe = editor.subscribe(() => {
          if (event !== 'input' && editor.view()[0].status?.tone !== 'success') return;
          unsubscribe();
          if (sync) close();
          else queueMicrotask(close);
        });
        let fired;
        if (event === 'input') fired = trackInputTimers(t, editor, key, link + '-discard');
        if (event === 'fetch') await editor.fetchNow(key);
        if (event === 'cover') {
          globalThis.createImageBitmap = async () => ({ width: 1, height: 1 });
          mockCoverCanvas(t);
          await editor.applyCoverFile(key, 'cover');
        }
        await setImmediate();
        assert.deepEqual(editor.view(), []);
        assert.deepEqual(counts(), atClose);
        if (event === 'fetch') assert.equal(stored()[0].title, '新文章');
        if (event === 'cover') assert.equal(stored()[0].cover_data_url, 'data:image/jpeg;base64,1');

        const next = reopen();
        assert.deepEqual(next.view().map(c => c.url), [link, second.href]);
        const nextKey = next.view()[0].key;
        next.setUrl(nextKey, link + '-new');
        await next.fetchNow(nextKey);
        next.destroy();
        const saved = counts();
        await advanceClock(t, 900);
        if (fired) assert.equal(fired(), 0);
        assert.deepEqual(counts(), saved);
        assert.equal(stored()[1].title, second.title);
        assert.deepEqual(reopen().view().map(c => c.url), [link + '-new', second.href]);
      });
    });
  }
}

test('抓取成功通知里立即改链，已保存的结果不串到新链接，停顿后正常抓取新文章', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = 'https://mp.weixin.qq.com/s/during-success';
  const next = first + '-next';
  const fetchImpl = async (_endpoint, options) => {
    const url = JSON.parse(options.body).url;
    return { ok: true, json: async () => ({ source_url: url, title: url === first ? '第一篇' : '第二篇' }) };
  };
  await withEditorHost(fetchImpl, async ({ editor, stored, previewCalls }) => {
    editor.reload();
    const key = editor.view()[0].key;
    const before = previewCalls.length;
    const unsubscribe = editor.subscribe(() => {
      if (editor.view()[0].status?.tone !== 'success') return;
      unsubscribe();
      editor.setUrl(key, next);
    });
    editor.setUrl(key, first);
    await editor.fetchNow(key);
    assert.equal(stored()[0].href, first);
    assert.equal(previewCalls.length, before);
    assert.equal(editor.view()[0].url, next);
    await advanceClock(t, 400);
    assert.equal(stored()[0].href, next);
    assert.equal(previewCalls.at(-1)[0].title, '第二篇');
  });
});

test('加载通知里关闭编辑器，抓取、图库和图片解码都不再启动', async t => {
  const request = t.mock.fn(async () => { throw new Error('不该抓'); });
  await withEditorHost(request, async ({ reopen }) => {
    globalThis.createImageBitmap = t.mock.fn(async () => { throw new Error('不该解码'); });
    for (const method of ['fetchNow', 'coverSources', 'applyCoverFile']) {
      const editor = reopen();
      editor.subscribe(() => {
        if (editor.view()[0].status?.tone === 'loading') editor.destroy();
      });
      await editor[method](editor.view()[0].key);
      assert.deepEqual(editor.view(), []);
    }
    assert.equal(request.mock.callCount(), 0);
    assert.equal(createImageBitmap.mock.callCount(), 0);
  });
});

test('新增卡片通知里关闭并重载，旧操作不能推送重载后的卡片', async () => {
  await withEditorHost(null, async ({ editor, previewCalls }) => {
    editor.reload();
    const count = previewCalls.length;
    editor.subscribe(() => {
      editor.destroy();
      editor.reload();
    });
    editor.add();
    assert.equal(editor.view().length, 1);
    assert.equal(previewCalls.length, count);
  });
});

test('不是公众号链接：回车报需要公众号链接，粘贴时不报', async () => {
  await withEditorHost(async () => { throw new Error('不该抓'); }, async ({ editor }) => {
    editor.reload();
    const key = editor.view()[0].key;
    editor.setUrl(key, 'https://example.com/post');
    await editor.fetchNow(key, { quiet: true });
    assert.equal(editor.view()[0].status, null);
    await editor.fetchNow(key);
    assert.deepEqual(editor.view()[0].status, { text: '需要公众号链接', tone: 'error' });
  });
});

test('抓链接只认最新一次，结果跟着卡片走：删卡、拖动、清空再粘回都不串', async () => {
  const pending = new Map();
  const fetchImpl = async (_endpoint, options) => {
    const url = JSON.parse(options.body).url;
    return new Promise(resolve => pending.set(url, resolve));
  };
  const respond = (url, suffix) => pending.get(url)({
    ok: true,
    async json() {
      return {
        source_url: url,
        title: `文章 ${suffix}`,
        cover_url: `https://mmbiz.qpic.cn/latest-wins-${suffix}.jpg`,
        image_urls: [`https://mmbiz.qpic.cn/latest-wins-${suffix}-body.jpg`],
      };
    },
  });

  await withEditorHost(fetchImpl, async ({ editor, previewCalls, stored }) => {
    editor.reload();
    const first = editor.view()[0].key;
    const urlA = 'https://mp.weixin.qq.com/s/latest-wins-a';
    const urlB = 'https://mp.weixin.qq.com/s/latest-wins-b';
    editor.setUrl(first, urlA);
    void editor.fetchNow(first);
    editor.setUrl(first, urlB);
    void editor.fetchNow(first);
    assert.ok(pending.has(urlA));
    assert.ok(pending.has(urlB));

    respond(urlB, 'B');
    await flush();
    respond(urlA, 'A');
    await flush();
    assert.equal(editor.view()[0].url, urlB, '旧回包不改回链接框');
    assert.equal(previewCalls.at(-1)?.[0]?.href, urlB, '预览留最新链接');
    assert.equal(previewCalls.at(-1)?.[0]?.title, '文章 B');
    assert.equal(stored()[0].href, urlB, '本机存的也是最新链接');
    assert.equal(stored()[0].title, '文章 B');

    // C 还在抓时删掉这张卡，补上来的默认卡抓 D；C 晚回来落不到新卡上。
    const urlC = 'https://mp.weixin.qq.com/s/latest-wins-deleted-c';
    editor.setUrl(first, urlC);
    void editor.fetchNow(first);
    editor.remove(first);
    const replacement = editor.view()[0].key;
    assert.notEqual(replacement, first);
    const urlD = 'https://mp.weixin.qq.com/s/latest-wins-replacement-d';
    editor.setUrl(replacement, urlD);
    void editor.fetchNow(replacement);
    respond(urlD, 'D');
    await flush();
    respond(urlC, 'C');
    await flush();
    assert.equal(editor.view()[0].url, urlD);
    assert.equal(stored()[0].href, urlD, '删掉的卡的迟到结果不落到新卡上');
    assert.equal(stored()[0].title, '文章 D');

    // 拖动只换位置不换卡：E 晚回来跟着原卡到第 2 位。
    editor.add();
    const tracked = editor.view()[0].key;
    const urlE = 'https://mp.weixin.qq.com/s/latest-wins-reordered-e';
    editor.setUrl(tracked, urlE);
    void editor.fetchNow(tracked);
    editor.move(tracked, 1);
    respond(urlE, 'E');
    await flush();
    assert.equal(stored()[1].href, urlE, '结果跟着卡片，不按旧位置写');
    assert.equal(stored()[1].title, '文章 E');
    assert.notEqual(stored()[0].href, urlE);
    assert.equal(editor.view()[1].key, tracked);

    // 同一个链接底下复用同一个请求；清空再粘回要重新订上，不能一直停在抓取中。
    const retry = editor.view()[0].key;
    const urlF = 'https://mp.weixin.qq.com/s/latest-wins-clear-and-retry-f';
    editor.setUrl(retry, urlF);
    void editor.fetchNow(retry);
    editor.setUrl(retry, '');
    editor.setUrl(retry, urlF);
    void editor.fetchNow(retry);
    respond(urlF, 'F');
    await flush();
    assert.equal(editor.view()[0].url, urlF);
    assert.equal(stored()[0].href, urlF);
    assert.equal(stored()[0].title, '文章 F', 'A、清空、A 要由最新一次收口');
    assert.deepEqual(editor.view()[0].status, { text: '已抓取', tone: 'success' });
  });
});

for (const reopenFirst of [false, true]) {
  test(`手选封面后${reopenFirst ? '重开再抓' : '自动抓取'}同一篇，保留封面和裁剪，换文章才重置`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const url = 'https://mp.weixin.qq.com/s/keep-cover-' + reopenFirst;
    const other = url + '-other';
    const asked = [];
    const fetchImpl = async (_endpoint, options) => {
      const source = JSON.parse(options.body).url;
      asked.push(source);
      return { ok: true, json: async () => ({ source_url: source, title: '更新标题', cover_url: '/new.jpg' }) };
    };
    await withEditorHost(fetchImpl, async ({ editor, stored, previewCalls, reopen }) => {
      globalThis.createImageBitmap = async () => ({ width: 1, height: 1 });
      mockCoverCanvas(t);
      editor.reload();
      const key = editor.view()[0].key;
      editor.setUrl(key, url);
      await editor.applyCoverFile(key, 'chosen');
      const crop = { x: 0.2, y: 0.6, scale: 1.5 };
      editor.setCrop(key, crop);
      const current = reopenFirst ? reopen() : editor;
      const id = current.view()[0].key;
      if (reopenFirst) await current.fetchNow(id);
      else await advanceClock(t, 400);
      assert.deepEqual(asked, [url]);
      for (const card of [stored()[0], previewCalls.at(-1)[0]]) {
        assert.equal(card.title, '更新标题');
        assert.equal(card.cover_data_url, 'data:image/jpeg;base64,1');
        assert.deepEqual(card.crop, crop);
      }
      current.setUrl(id, other);
      await current.fetchNow(id);
      assert.deepEqual(asked, [url, other]);
      assert.equal(stored()[0].href, other);
      assert.equal(stored()[0].cover_data_url, null);
      assert.deepEqual(current.cropTarget(id).crop, { x: 0.5, y: 0.5, scale: 1 });
    });
  });
}

test('裁剪：外站封面走图片代理，存下裁剪后作废旧的合成图', async () => {
  await withEditorHost(async () => { throw new Error('不该抓'); }, async ({ editor, stored, previewCalls }) => {
    editor.reload();
    const key = editor.view()[0].key;
    const target = editor.cropTarget(key);
    assert.equal(target.src, '/api/image-proxy?url=' + encodeURIComponent('https://mmbiz.qpic.cn/default-recommended.jpg'));
    assert.equal(target.title, '默认推荐');
    assert.deepEqual(target.crop, { x: 0.5, y: 0.5, scale: 1 });

    const before = previewCalls.length;
    editor.setCrop(key, { x: 0.3, y: 0.6, scale: 1.4, extra: 'drop' });
    assert.deepEqual(stored()[0].crop, { x: 0.3, y: 0.6, scale: 1.4 });
    assert.equal(stored()[0].composite_url, null);
    assert.equal(previewCalls.length, before + 1, '裁完马上重画预览');

    editor.add();
    assert.equal(editor.cropTarget(editor.view()[1].key), null, '没封面的卡不给裁');
  });
});
