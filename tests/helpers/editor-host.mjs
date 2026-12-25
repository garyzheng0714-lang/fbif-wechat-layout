// 假编辑器宿主：在 Node 里把真引擎（public/js/editor-session.js 的 initApp）跑起来。
//
// 编辑器把界面交给 host：引擎只改 host 的界面状态（host.set），预览正文写进 host.contentArea。
// 这里用一个普通对象存界面状态，contentArea / previewScroll 用 linkedom 造，网络、剪贴板、图片解码换成
// 测试能控制的假货，引擎和模板一行不改。
//
// 用法：
//   import { openEditor, network, clipboard, deferred, tick } from './helpers/editor-host.mjs';
//   const editor = openEditor(template);         // 每次都是一页新的编辑器
//   editor.api.handleText('……');                 // 引擎返回的操作
//   editor.state().copy.tone                     // 界面状态（字段见 initialChromeState()）
//
// 一个测试文件只引一次（node --test 每个文件一个进程，全局互不影响）。

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { DOMParser as XmldomParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { deferred } from './async.mjs';
import { memoryStorage } from './browser.mjs';

export { deferred, flush, tick, waitFor } from './async.mjs';

export const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public');
export const ORIGIN = 'https://layout.test';
// 公众号复制末尾那段零高度光标段（engine.js withPasteTail）。
export const PASTE_TAIL = '<p style="margin:0;padding:0;line-height:0;font-size:0;min-height:0;height:0;"><br/></p>';


// ---- 存储（localStorage / sessionStorage 同一份，测试间可清） ----
export const storage = memoryStorage();

// ---- 网络：先按测试登记的路由答，没登记的照 public/ 里的文件答 ----
// route(match, handler)：match 是网址前缀或 (url, init) => boolean；handler 返回 Response（可以是 Promise）。
// 先登记的先匹配；reset() 清掉所有路由和请求记录。
export const network = {
  routes: [],
  requests: [],
  route(match, handler) {
    const test = typeof match === 'function' ? match : url => url.startsWith(match);
    const entry = { test, handler };
    this.routes.push(entry);
    return () => { this.routes = this.routes.filter(route => route !== entry); };
  },
  reset() {
    this.routes = [];
    this.requests = [];
  },
};

async function fetchImpl(input, init = {}) {
  const raw = typeof input === 'string' ? input : String(input && input.url || input);
  const url = /^(?:blob|data):/i.test(raw) ? raw : new URL(raw, ORIGIN + '/').href;
  network.requests.push({ url, init });
  for (const route of network.routes) {
    if (route.test(url, init)) return route.handler(url, init);
  }
  if (url.startsWith('blob:')) {
    const blob = blobs.get(url);
    return blob ? new Response(blob, { headers: { 'Content-Type': blob.type || 'image/png' } }) : new Response('', { status: 404 });
  }
  if (!url.startsWith(ORIGIN + '/')) return new Response('', { status: 404 });
  const pathname = decodeURIComponent(new URL(url).pathname);
  try {
    return new Response(await readFile(path.join(PUBLIC_DIR, pathname)));
  } catch {
    return new Response('', { status: 404 });
  }
}

// 图片上传接口（/api/oss-upload 的 base64 模式）：src → 托管后的地址；没写的算上传失败。
export function ossResults(results) {
  return new Response(JSON.stringify({ results }), { headers: { 'Content-Type': 'application/json' } });
}

// ---- 剪贴板：记下每次写入；fail 为 true 时写入失败 ----
export const clipboard = {
  writes: [],
  fail: false,
  pending: null, // 给一个 Promise 时，写入要等它兑现才完成
  reset() {
    this.writes = [];
    this.fail = false;
    this.pending = null;
  },
};

// ---- 图片解码：引擎预解码本地图片、更多文章合成封面都靠 new Image()。
// 默认马上解码成功；hold(src) 让这张图停在半路，测试决定何时完成。
// holdWhere(match) 让之后所有符合条件的图都停住，停住的按请求先后记在 held 里（{ src, resolve, reject }）。
export const images = {
  requested: [],
  holds: new Map(),
  matchers: [],
  held: [],
  hold(src) {
    const task = deferred();
    this.holds.set(src, task);
    return task;
  },
  holdWhere(match) {
    this.matchers.push(match);
  },
  pendingFor(src) {
    if (this.holds.has(src)) return this.holds.get(src).promise;
    if (this.matchers.some(match => match(src))) {
      const task = deferred();
      this.held.push({ src, ...task });
      return task.promise;
    }
    return null;
  },
  reset() {
    this.requested = [];
    this.holds = new Map();
    this.matchers = [];
    this.held = [];
  },
};

function FakeImage() {
  const img = globalThis.document.createElement('img');
  img._imgManaged = true;
  img._complete = false;
  img._naturalWidth = 0;
  img._naturalHeight = 0;
  img._src = '';
  img._ready = null;
  img.onload = null;
  img.onerror = null;
  img.decoding = 'auto';
  Object.defineProperty(img, 'src', {
    configurable: true,
    get() { return this._src; },
    set(value) {
      this._src = String(value || '');
      if (this._src) this.setAttribute('src', this._src);
      else this.removeAttribute('src');
      if (!this._src) return;
      images.requested.push(this._src);
      const ready = images.pendingFor(this._src) || Promise.resolve(true);
      this._ready = ready.then(ok => {
        if (ok === false) throw new Error('image failed');
        this._complete = true;
        this._naturalWidth = 640;
        this._naturalHeight = 480;
        if (typeof this.onload === 'function') this.onload();
        return this;
      }, error => {
        this._complete = true;
        if (typeof this.onerror === 'function') this.onerror(error);
        throw error;
      });
      this._ready.catch(() => {});
    },
  });
  return img;
}

function installFakeImages(window) {
  const proto = window.HTMLImageElement && window.HTMLImageElement.prototype;
  if (!proto || proto.__editorHostImage) return;
  Object.defineProperty(proto, '__editorHostImage', { value: true });
  Object.defineProperty(proto, 'complete', {
    configurable: true,
    get() {
      if (this._imgManaged) return !!this._complete;
      return Boolean(this.getAttribute('src'));
    },
    set(value) {
      this._imgManaged = true;
      this._complete = !!value;
    },
  });
  Object.defineProperty(proto, 'naturalWidth', {
    configurable: true,
    get() {
      if (this._imgManaged) return this._naturalWidth || 0;
      return this.getAttribute('src') ? 640 : 0;
    },
    set(value) {
      this._imgManaged = true;
      this._naturalWidth = Number(value) || 0;
    },
  });
  Object.defineProperty(proto, 'naturalHeight', {
    configurable: true,
    get() {
      if (this._imgManaged) return this._naturalHeight || 0;
      return this.getAttribute('src') ? 480 : 0;
    },
    set(value) {
      this._imgManaged = true;
      this._naturalHeight = Number(value) || 0;
    },
  });
  proto.decode = function decode() {
    if (this._imgManaged) {
      return this._ready ? this._ready.then(() => undefined) : Promise.reject(new Error('no src'));
    }
    return this.getAttribute('src') ? Promise.resolve() : Promise.reject(new Error('no src'));
  };
}

// ---- 解析 Word 用的全局（parser.js 的 parseDocx 要 JSZip、DOMParser、URL.createObjectURL） ----
// parser.js 只用到 querySelectorAll(标签名)（读 rels 里的 Relationship），xmldom 没有，按标签名补上。
class DOMParserShim {
  parseFromString(source, mimeType) {
    const doc = new XmldomParser({ onError: () => {} }).parseFromString(source, mimeType);
    doc.querySelectorAll = selector => Array.from(doc.getElementsByTagName(selector));
    return doc;
  }
}
let blobCounter = 0;
const blobs = new Map();
export function blobFor(url) { return blobs.get(url); }

// ---- 装全局：引擎在模块加载时就会读 window / fetch，必须先装好再 import ----
function installGlobals() {
  globalThis.localStorage = storage;
  globalThis.sessionStorage = storage;
  globalThis.location = new URL(ORIGIN + '/mp/fbif');
  globalThis.fetch = fetchImpl;
  globalThis.ClipboardItem = class { constructor(items) { this.items = items; } };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        async write([item]) {
          if (clipboard.pending) await clipboard.pending;
          if (clipboard.fail) throw new Error('clipboard denied');
          clipboard.writes.push({
            html: await item.items['text/html'].text(),
            text: await item.items['text/plain'].text(),
          });
        },
        async writeText(text) {
          if (clipboard.fail) throw new Error('clipboard denied');
          clipboard.writes.push({ text });
        },
      },
    },
  });
  globalThis.Image = FakeImage;
  // 浏览器里 JSZip 直接读 File；Node 版的 JSZip 不认 Blob，先换成字节再交给它。
  globalThis.JSZip = {
    loadAsync: async (data, options) => JSZip.loadAsync(data instanceof Blob ? await data.arrayBuffer() : data, options),
  };
  globalThis.DOMParser = DOMParserShim;
  URL.createObjectURL = blob => {
    const url = `blob:${ORIGIN}/${++blobCounter}`;
    blobs.set(url, blob);
    return url;
  };
  URL.revokeObjectURL = () => {};
}

// ---- 画布：更多文章卡片要把封面和标题合成一张图（more-articles.js compositeCard）。
// linkedom 没有画布，这里给一个只记笔画的 2D 画布，合成结果是一张按笔画算出来的 PNG data 地址，
// 同一张卡合成两次结果一样、不同卡不一样。
function fakeCanvasContext() {
  const ops = [];
  return {
    ops,
    fillStyle: '#000',
    font: '10px sans-serif',
    textBaseline: 'alphabetic',
    fillRect: (...args) => ops.push(['fillRect', ...args]),
    drawImage: (img, ...args) => ops.push(['drawImage', img && img.src, ...args]),
    fillText(text, x, y) { ops.push(['fillText', String(text), x, y]); },
    measureText(text) {
      const size = Number((/(\d+(?:\.\d+)?)px/.exec(this.font) || [])[1]) || 10;
      return { width: String(text).length * size };
    },
  };
}

function installFakeCanvas(window) {
  const proto = window.HTMLCanvasElement && window.HTMLCanvasElement.prototype;
  if (!proto || proto.__editorHostCanvas) return;
  Object.defineProperty(proto, '__editorHostCanvas', { value: true });
  proto.getContext = function getContext(kind) {
    if (kind !== '2d') return null;
    if (!this.__ctx) this.__ctx = fakeCanvasContext();
    return this.__ctx;
  };
  proto.toDataURL = function toDataURL() {
    const ops = this.__ctx ? this.__ctx.ops : [];
    return 'data:image/png;base64,' + Buffer.from(JSON.stringify(ops)).toString('base64');
  };
}

// 页面上只有引擎要的两个容器：预览滚动区和预览正文。界面其余部分归编辑器（React），不在这里。
const PAGE_HTML = '<!doctype html><html><body><div id="previewScroll"><div id="contentArea"></div></div></body></html>';

// linkedom 的 window 写到哪个属性都落在同一个进程全局上：上一页的 windowProps 和引擎写的 window._*
// （本篇规则、页脚开关、文章信息）不删就带进下一页。
let pageProps = [];
const PROCESS_GLOBALS = new Set(['__filename', '__dirname']);

export function openPage({ url = '/mp/fbif', windowProps = {} } = {}) {
  globalThis.location = new URL(url, ORIGIN);
  const { window, document } = parseHTML(PAGE_HTML);
  const stale = Object.keys(window).filter(key => key.startsWith('_') && !PROCESS_GLOBALS.has(key));
  for (const key of [...pageProps, ...stale]) delete window[key];
  pageProps = Object.keys(windowProps);
  installFakeCanvas(window);
  installFakeImages(window);
  // linkedom 的输入框不能选中、页面也不认 execCommand：复制 HTML 的同步路径照浏览器拒绝时处理，落到 writeText。
  window.HTMLTextAreaElement.prototype.select ??= function select() {};
  document.execCommand ??= () => false;
  Object.assign(window, {
    localStorage: storage,
    sessionStorage: storage,
    location: globalThis.location,
    __APP_BUILD_INFO: { build: 'editor-host-test' },
    _activeRuleState: 'resolved',
    _activeRuleReady: true,
    ...windowProps,
  });
  globalThis.window = window;
  globalThis.document = document;
  globalThis.CustomEvent = window.CustomEvent;
  globalThis.Node = window.Node;
  return {
    window,
    document,
    contentArea: document.getElementById('contentArea'),
    previewScroll: document.getElementById('previewScroll'),
  };
}

installGlobals();
openPage();

const mod = p => import(pathToFileURL(path.join(PUBLIC_DIR, 'js', p)).href);
export const editorSession = await mod('editor-session.js');
export const loadTemplate = async id => (await mod(`templates/${id}.js`)).default;
export const loadModule = mod;

// host：界面状态就是一个普通对象。set 按引擎约定浅合并，changes 记下每次改了什么（看先后顺序用）。
// engineConfig：编辑器控制层拼好的排版配置（options.engineConfig，没给是 {}）。
export function createHost(page, { engineConfig = {} } = {}) {
  let state = editorSession.initialChromeState();
  const changes = [];
  return {
    contentArea: page.contentArea,
    previewScroll: page.previewScroll,
    changes,
    get: () => state,
    set(patch) {
      changes.push(patch);
      state = { ...state, ...patch };
    },
    engineConfig: () => engineConfig,
  };
}

// 开一页新的编辑器并把引擎接上。返回 api 就是 initApp 给编辑器的那套操作。
// 上一个用例开的编辑器在 resetWorld 时关掉（作废在途工作），它的后台任务不会写进下一个用例共用的存储。
const openEditors = [];

export function openEditor(template, options = {}) {
  const page = openPage(options);
  const host = createHost(page, options);
  if (options.state) host.set(options.state);
  host.changes.length = 0;
  const api = editorSession.initApp(template, host);
  openEditors.push(api);
  const events = [];
  for (const name of [
    'fbif:article-input-started',
    'fbif:article-previewed',
    'fbif:article-text-ready',
    'fbif:article-restored',
    'fbif:article-cleared',
    'fbif:article-session-activated',
    'fbif:more-articles-reset',
  ]) {
    page.window.addEventListener(name, event => events.push({ name, detail: event.detail }));
  }
  return {
    ...page,
    host,
    api,
    events,
    state: () => host.get(),
    // 预览正文（去掉引擎留的注释记号），断言看得清。
    previewHtml: () => page.contentArea.innerHTML.replace(/<!--[\s\S]*?-->/g, ''),
    previewText: () => page.contentArea.textContent,
  };
}

// ---- 可控的假模板：排版结果由测试给，hold(key) 让某一篇停在排版半路 ----
// 结果按输入认：blocks 用 data.title，md 用整段文字，docx 用第一段文字。
// footer 给 null 时模板不接管页脚，引擎读当前账号的固定页脚（window._activeRulePack.footerUrl）。
// lines 默认把输入的字包成 <section class="wx-p">；data.lines 给了就原样用（要带图时用）。
export function fakeTemplate({
  id = 'fbif',
  formats = ['.md', '.markdown', '.txt', '.docx'],
  footer = '<section class="fake-footer">页脚</section>',
  copyTarget,
  transferMmbiz,
  bodyOnly,
  render,
} = {}) {
  const holds = new Map();
  const renders = [];
  const footerCalls = [];
  function paragraphText(block) {
    if (!block) return '';
    if (typeof block.text === 'string') return block.text;
    if (Array.isArray(block.runs)) return block.runs.map(run => run.text || '').join('');
    return '';
  }
  function resultFor(kind, payload, opts) {
    if (render) return render(kind, payload, opts);
    let lines;
    if (Array.isArray(payload && payload.lines)) lines = payload.lines;
    else if (kind === 'blocks') lines = (payload.blocks || []).map(block => `<section class="wx-p">${paragraphText(block)}</section>`);
    else if (kind === 'md') lines = String(payload).split(/\n{2,}/).filter(Boolean).map(text => `<section class="wx-p">${text}</section>`);
    else {
      // Word：每段一行，图片（parseDocx 读成 blob: 地址）按顺序跟在后面。
      lines = (payload.paragraphs || []).map(p => `<section class="wx-p">${paragraphText(p)}</section>`)
        .concat(Object.values(payload.imgCache || {}).map(src => `<section class="wx-img"><img src="${src}"></section>`));
    }
    const imgN = lines.join('\n').match(/<img\b/g)?.length || 0;
    return { lines, imgN, headingN: 0, title: kind === 'blocks' ? (payload.title || '') : '' };
  }
  function run(kind, key, payload, opts) {
    renders.push({ kind, key, opts });
    const hold = holds.get(key);
    const make = () => resultFor(kind, payload, opts);
    return hold ? hold.promise.then(make) : make();
  }
  const template = {
    id,
    formats,
    renders,
    footerCalls,
    hold(key) {
      const task = deferred();
      holds.set(key, task);
      return task;
    },
    rendersOf: key => renders.filter(entry => entry.key === key).length,
    processBlocks(payload, opts) { return run('blocks', payload.title || '', payload, opts); },
    processMd(text, opts) { return run('md', String(text).trim(), text, opts); },
    processDocx(payload, opts) {
      const key = paragraphText((payload.paragraphs || [])[0]);
      return run('docx', key, payload, opts);
    },
    renderBottomFooter(opts) {
      footerCalls.push(opts);
      return footer === null ? null : { html: footer, isV2: false };
    },
  };
  if (copyTarget != null) template.copyTarget = copyTarget;
  if (transferMmbiz != null) template.transferMmbiz = transferMmbiz;
  if (bodyOnly != null) template.bodyOnly = bodyOnly;
  return template;
}

// 造一份最小 Word：一段字，可选一张 PNG 图。parseDocx 会把图读成 blob: 地址放进 imgCache。
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
export async function makeDocx(name, text, { image = false } = {}) {
  const zip = new JSZip();
  const drawing = image
    ? '<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    : '';
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p>${image ? `<w:p>${drawing}</w:p>` : ''}</w:body>
</w:document>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${image ? '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>' : ''}</Relationships>`);
  if (image) zip.file('word/media/image1.png', PNG_1X1);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return new File([bytes], name, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

// 引擎每一步都往控制台打排版日志，测试结束后后台的活（更多文章拼图上传等）还会接着打。
// 一载入就关掉整个进程的控制台、不再打开：测试只看结果，标准输出留给测试运行器（见 tools/check-js-quality.mjs）。
for (const name of ['log', 'info', 'warn', 'error']) console[name] = () => {};

// 每个测试开头调一次：清掉存储、网络路由、剪贴板、图片和规则相关的全局。
export function resetWorld() {
  openEditors.splice(0).forEach(api => api.destroy());
  storage.clear();
  network.reset();
  clipboard.reset();
  images.reset();
}
