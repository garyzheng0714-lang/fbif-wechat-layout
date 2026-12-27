// more-articles-editor.js — 「更多文章」卡片编辑：抓链接、换封面、裁剪、增删排序，算出每张卡此刻该显示什么。
//
// 不画页面：界面在 frontend/src/editor/MoreArticles.tsx，照 view() 画、调这里的方法。
// 卡片本身存在 more-articles.js（按账号存本机）；改完一次就交给引擎重画预览里的「更多文章」。
// 抓链接按卡片对象记版本（红线 25）：拖拽后同一张卡照样收口，删掉的卡上迟到的结果落不到新卡上。

const assetQuery = new URL(import.meta.url).search;
const {
  fetchMoreArticleMetaCached,
  isValidMoreArticleUrl,
  shouldAutoFetchMoreArticleUrl,
} = await import('./more-articles-meta.js' + assetQuery);
const { BASE } = await import('./site-base.js' + assetQuery);
const {
  loadCards,
  saveCards,
  resetCards,
  compositePreviewDataUrl,
  emptyCard,
  makeFreshUploadCards,
  computeBannerTitleLayout,
  getBannerStyleSpec,
} = await import('./more-articles.js' + assetQuery);

const DEBOUNCE_MS = 400;
const COVER_EDGE = 1600;
const COVER_QUALITY = 0.85;
const DEFAULT_CROP = { x: 0.5, y: 0.5, scale: 1 };

// 选封面时图片从哪读：本页的图（data:、blob:、站内路径）直接读，外站的图走图片代理才能画进画布。
export function coverPickerImageSource(rawUrl) {
  const url = String(rawUrl || '');
  const absoluteUrl = url.startsWith('//') ? 'https:' + url : url;
  if (
    absoluteUrl.startsWith('data:') ||
    absoluteUrl.startsWith('blob:') ||
    (absoluteUrl.startsWith('/') && !absoluteUrl.startsWith('//')) ||
    (typeof location !== 'undefined' && absoluteUrl.startsWith(location.origin + '/'))
  ) {
    return { src: absoluteUrl, crossOrigin: false };
  }
  return { src: BASE + 'api/image-proxy?url=' + encodeURIComponent(absoluteUrl), crossOrigin: true };
}

// 可选的封面：这张卡自己的图在前（已换的封面、抓到的头图、那篇文章里的图），本文的图兜底（红线 15）。
export function buildCoverPickerSources(card = {}, articleSrcs = []) {
  const srcs = [];
  const seen = new Set();
  const add = (raw) => {
    let src = String(raw || '').trim();
    if (!src) return;
    if (src.startsWith('//')) src = 'https:' + src;
    if (seen.has(src)) return;
    seen.add(src);
    srcs.push(src);
  };
  add(card.cover_data_url);
  add(card.imgurl);
  if (Array.isArray(card.image_urls)) card.image_urls.forEach(add);
  if (Array.isArray(articleSrcs)) articleSrcs.forEach(add);
  return srcs;
}

function drawResized(source, w, h) {
  const scale = Math.min(1, COVER_EDGE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', COVER_QUALITY);
}

async function fileToCoverDataUrl(file) {
  const bmp = await createImageBitmap(file);
  try { return drawResized(bmp, bmp.width, bmp.height); } finally { if (bmp.close) bmp.close(); }
}

async function urlToCoverDataUrl(rawUrl) {
  const source = coverPickerImageSource(rawUrl);
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    if (source.crossOrigin) i.crossOrigin = 'anonymous';
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('image load failed'));
    i.src = source.src;
  });
  return drawResized(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
}

// 裁剪框上叠的标题：和合成封面同一套排法（1000×300 画板按框宽缩放）。
let overlayCtx = null;
export function cropTitleOverlay(title, stageWidth) {
  const styleSpec = getBannerStyleSpec();
  if (!overlayCtx) overlayCtx = document.createElement('canvas').getContext('2d');
  const layout = computeBannerTitleLayout(overlayCtx, String(title || '').trim(), { scale: stageWidth / styleSpec.width, styleSpec });
  return { ...layout, overlayAlpha: styleSpec.overlayAlpha };
}

function hasCover(card) { return !!(card.cover_data_url || card.imgurl); }

// createMoreArticlesEditor：一个编辑器一份卡片。
//   pushPreview(cards)      卡片改了，让引擎重画预览（engine.updateMoreArticles）
//   getArticleImageSrcs()   本文的图，选封面时兜底
export function createMoreArticlesEditor({ pushPreview, getArticleImageSrcs = () => [] } = {}) {
  let cards = [];
  let seq = 0;
  let snapshot = [];
  const listeners = new Set();
  const meta = new WeakMap();

  function info(card) {
    let m = meta.get(card);
    if (!m) {
      m = { key: 'ma' + (++seq), input: null, version: 0, coverVersion: 0, inFlight: '', committed: '', status: null, thumb: null, thumbSeq: 0, saveTimer: 0, fetchTimer: 0 };
      meta.set(card, m);
    }
    return m;
  }

  function emit() {
    snapshot = cards.map((card, index) => {
      const m = info(card);
      return {
        key: m.key,
        index,
        url: m.input != null ? m.input : (card.href || ''),
        status: m.status,
        thumb: m.thumb || { kind: 'loading', url: '' },
        canCrop: hasCover(card),
      };
    });
    listeners.forEach(fn => fn());
  }

  const byKey = key => cards.find(card => info(card).key === key) || null;
  const push = () => { if (pushPreview) Promise.resolve(pushPreview(cards)).catch(() => {}); };
  const bump = card => ++info(card).version;
  const current = (card, version) => cards.includes(card) && info(card).version === version;

  function setStatus(card, text, tone) {
    info(card).status = text ? { text, tone } : null;
    emit();
  }

  function stopTimers(card) {
    const m = info(card);
    clearTimeout(m.saveTimer);
    clearTimeout(m.fetchTimer);
  }

  async function refreshThumb(card) {
    const m = info(card);
    const mine = ++m.thumbSeq;
    if (!(card.href || card.imgurl || card.cover_data_url || card.title)) {
      m.thumb = { kind: 'empty', url: '' };
      emit();
      return;
    }
    let thumb;
    try {
      const url = await compositePreviewDataUrl(card);
      thumb = url ? { kind: 'image', url } : { kind: 'none', url: '' };
    } catch {
      thumb = { kind: 'failed', url: '' };
    }
    if (mine !== m.thumbSeq || !cards.includes(card)) return;
    m.thumb = thumb;
    emit();
  }

  // 通知和推送都可能同步关闭编辑器、移除卡片或改链。先存好成功值，回调返回后再判断能否继续。
  function saveAndPreview(card, success) {
    if (!cards.includes(card)) return;
    const { version } = info(card);
    saveCards(cards);
    if (success) setStatus(card, success, 'success');
    if (!current(card, version)) return;
    push();
    if (current(card, version)) return refreshThumb(card);
  }

  function refreshList({ changed = false } = {}) {
    // 一张都没有、或全是空卡：换成规则里的默认推荐。
    const seed = cards.every(c => !c.href && !c.imgurl && !c.title && !c.cover_data_url);
    if (seed) {
      cards.forEach(stopTimers);
      cards = makeFreshUploadCards();
      saveCards(cards);
    }
    const list = cards;
    for (const card of list) {
      if (!info(card).thumb) refreshThumb(card);
      if (cards !== list) return; // 空卡的缩略图会同步通知。
    }
    emit();
    if (cards === list && (changed || seed)) push();
  }

  function persist() {
    // 先存删除后的列表。即使空间不够写入默认推荐，重开也不会恢复已删的卡。
    saveCards(cards);
    refreshList({ changed: true });
  }

  async function fetchMeta(card, { quiet = false } = {}) {
    const m = info(card);
    const url = String(m.input != null ? m.input : card.href || '').trim();
    if (!isValidMoreArticleUrl(url)) {
      if (!quiet) setStatus(card, '需要公众号链接', 'error');
      return;
    }
    if (url === m.inFlight || url === m.committed) return;
    m.inFlight = url;
    const version = bump(card);
    setStatus(card, '抓取中', 'loading');
    if (!current(card, version)) return;
    try {
      const got = await fetchMoreArticleMetaCached(url);
      if (!current(card, version)) return;
      card.href = got.source_url || url;
      m.inFlight = '';
      m.committed = card.href;
      m.input = card.href;
      if (got.title) card.title = got.title;
      if (got.cover_url) {
        if (!card.cover_data_url && got.cover_url !== card.imgurl) card.crop = { ...DEFAULT_CROP };
        card.imgurl = got.cover_url;
      }
      card.image_urls = Array.isArray(got.image_urls) ? got.image_urls : [];
      card.composite_url = null;
      card.composite_hash = null;
      card.final_url = null;
      delete card.copy_data_url;
      delete card.copy_data_key;
      await saveAndPreview(card, '已抓取');
    } catch (err) {
      if (!current(card, version)) return;
      m.inFlight = '';
      console.warn('[more-articles] fetch meta failed', err);
      setStatus(card, '抓取失败：' + err.message, 'error');
    }
  }

  // 选封面前先把那篇文章的图取来（老卡只有链接、没存图库）。过期了返回 false。
  async function ensureImageLibrary(card) {
    if (Array.isArray(card.image_urls) && card.image_urls.length > 0) return true;
    const m = info(card);
    const url = String(card.href || m.input || '').trim();
    if (!isValidMoreArticleUrl(url)) return true;
    const version = bump(card);
    setStatus(card, '加载图片库中', 'loading');
    if (!current(card, version)) return false;
    try {
      const got = await fetchMoreArticleMetaCached(url);
      if (!current(card, version)) return false;
      card.href = got.source_url || url;
      m.input = card.href;
      if (got.title && !card.title) card.title = got.title;
      if (got.cover_url && !card.imgurl) card.imgurl = got.cover_url;
      card.image_urls = Array.isArray(got.image_urls) ? got.image_urls : [];
      saveCards(cards);
      await refreshThumb(card);
      if (!current(card, version)) return false;
      setStatus(card, card.image_urls.length ? `已加载 ${card.image_urls.length} 张图片` : '', 'success');
      return current(card, version);
    } catch (err) {
      if (!current(card, version)) return false;
      console.warn('[more-articles] fetch image library failed', err);
      setStatus(card, '', '');
      return current(card, version);
    }
  }

  async function applyCover(card, makeDataUrl) {
    // 只有换文章或再次选图才作废旧选图，同一篇的抓取和图库加载不影响它。
    const m = info(card);
    const version = ++m.coverVersion;
    const currentCover = () => cards.includes(card) && m.coverVersion === version;
    setStatus(card, '处理图片中', 'loading');
    if (!currentCover()) return;
    let dataUrl;
    try {
      dataUrl = await makeDataUrl();
    } catch (err) {
      if (!currentCover()) return;
      console.warn('[more-articles] cover failed', err);
      setStatus(card, '图片处理失败', 'error');
      return;
    }
    if (!currentCover()) return;
    card.cover_data_url = dataUrl;
    card.composite_url = null;
    card.composite_hash = null;
    card.crop = { ...DEFAULT_CROP };
    await saveAndPreview(card, '已替换');
  }

  return {
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    view: () => snapshot,

    /** 重新读卡片：换账号、规则变了、新文章把卡片换成默认推荐以后。 */
    reload() {
      cards.forEach(stopTimers);
      cards = loadCards();
      refreshList();
    },
    add() {
      cards = [...cards, emptyCard()];
      persist();
    },
    remove(key) {
      const card = byKey(key);
      if (!card) return;
      stopTimers(card);
      cards = cards.filter(c => c !== card);
      persist();
    },
    move(key, toIndex) {
      const from = cards.findIndex(c => info(c).key === key);
      const to = Math.max(0, Math.min(cards.length - 1, toIndex));
      if (from < 0 || from === to) return;
      const next = cards.slice();
      const [card] = next.splice(from, 1);
      next.splice(to, 0, card);
      cards = next;
      persist();
    },
    /** 清空：回到规则里的默认推荐。 */
    reset() {
      resetCards();
      cards.forEach(stopTimers);
      cards = [];
      refreshList();
    },

    /** 链接框每改一下：作废在途的抓取，停顿一下存起来、像公众号链接就自动抓。 */
    setUrl(key, value) {
      const card = byKey(key);
      if (!card) return;
      const m = info(card);
      bump(card);
      m.inFlight = '';
      m.input = value;
      const url = String(value || '').trim();
      if (url !== String(card.href || '').trim()) {
        m.coverVersion++;
        if (m.status?.tone === 'loading') m.status = null;
        // 封面和裁剪跟着文章走。同一篇的抓取可能晚于选图完成。
        m.committed = '';
        card.cover_data_url = null;
        card.crop = { ...DEFAULT_CROP };
      }
      card.href = url;
      // 先登记两个回调，通知里改链或关闭时就能一起取消。
      stopTimers(card);
      m.saveTimer = setTimeout(() => saveAndPreview(card), DEBOUNCE_MS);
      m.fetchTimer = setTimeout(() => {
        if (cards.includes(card) && shouldAutoFetchMoreArticleUrl(m.input || '', m.inFlight || m.committed)) fetchMeta(card);
      }, DEBOUNCE_MS);
      emit();
    },
    /** 回车马上抓；粘贴（quiet）不是公众号链接就不报错。 */
    fetchNow(key, opts) {
      const card = byKey(key);
      if (card) return fetchMeta(card, opts);
    },

    /** 选封面的图：先补齐那篇文章的图库。过期了返回 null。 */
    async coverSources(key) {
      const card = byKey(key);
      if (!card || !await ensureImageLibrary(card) || !cards.includes(card)) return null;
      const srcs = buildCoverPickerSources(card, getArticleImageSrcs() || []);
      return srcs.map(src => ({ src, thumb: coverPickerImageSource(src).src }));
    },
    applyCoverUrl(key, url) {
      const card = byKey(key);
      if (card) return applyCover(card, () => urlToCoverDataUrl(url));
    },
    applyCoverFile(key, file) {
      const card = byKey(key);
      if (card) return applyCover(card, () => fileToCoverDataUrl(file));
    },

    /** 裁剪框要的：图、标题、现在的裁剪。 */
    cropTarget(key) {
      const card = byKey(key);
      if (!card || !hasCover(card)) return null;
      return {
        src: card.cover_data_url || BASE + 'api/image-proxy?url=' + encodeURIComponent(card.imgurl || ''),
        title: card.title || '',
        crop: { ...DEFAULT_CROP, ...(card.crop && typeof card.crop === 'object' ? card.crop : {}) },
      };
    },
    setCrop(key, crop) {
      const card = byKey(key);
      if (!card) return;
      card.crop = { x: crop.x, y: crop.y, scale: crop.scale };
      card.composite_url = null;
      card.composite_hash = null;
      saveAndPreview(card);
    },

    destroy() {
      cards.forEach(stopTimers);
      // 已发出的抓取、图库和封面任务回写前都会检查卡片是否仍在列表中。
      cards = [];
      snapshot = [];
      listeners.clear();
    },
  };
}
