// Image upload — base64 images (from DOCX) are uploaded to OSS.
// Website-channel WeChat image CDN URLs are optionally re-hosted to our CDN.
import { fetchWithTimeout } from './fetch-timeout.js';

const assetQuery = new URL(import.meta.url).search;
const { authFetch } = await import('./auth-session.js' + assetQuery);
const { BASE } = await import('./site-base.js' + assetQuery);
const {
  isMmbizUrl, arrayBufferToBase64, collectSrcs, replaceSrcs, materializeLazyImages,
} = await import('./copy-images.js' + assetQuery);

// The API admits at most six concurrent expensive image requests in total.
// Keep two slots free for the independently prepared more-articles image and
// explicit asset uploads from the same editor session.
const BASE64_UPLOAD_CONCURRENCY = 4;

function isRemoteUploadUrl(url) {
  return /^https?:\/\//i.test(String(url || '').trim());
}

// Upload a single base64 image to OSS. Returns OSS URL or null on failure.
async function uploadOne(task) {
  const body = JSON.stringify({ base64_images: { [task.key]: task.src } });
  try {
    const resp = await fetchWithTimeout(BASE + 'api/oss-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    }, { timeoutMs: 20000, fetchImpl: authFetch });
    if (!resp.ok) return null;
    const { results } = await resp.json();
    const url = results[task.key] || Object.values(results)[0] || null;
    return isRemoteUploadUrl(url) ? url : null;
  } catch {
    return null; // 超时/网络错误与上传失败同等处理，交给上层重试机制
  }
}

export async function uploadAssetFile(file) {
  if (!file || !/^image\//i.test(file.type || '')) throw new Error('请选择图片文件');
  const base64 = arrayBufferToBase64(await file.arrayBuffer());
  const src = 'data:' + (file.type || 'image/png') + ';base64,' + base64;
  const url = await uploadOne({ key: 'asset_' + Date.now().toString(36), src });
  if (!url) throw new Error('图片上传失败');
  return url;
}

// Upload base64 images from DOCX to OSS. External URLs are used directly.
// WeChat image URLs are skipped unless transferMmbiz=true (preserves GIF animations
// for the WeChat account channel; re-hosts them for the website channel).
//
// Returns { articleCopy, footerCopy, total, failed, failedSrcs }.
// failedSrcs contains original src strings of images that failed even after retry.
export async function uploadNonCdnImages(articleCopy, footerCopy, options = {}) {
  return uploadImages(articleCopy, footerCopy, { ...options, only: null });
}

// 「重试上传」只重试上次失败的那几张，和首次上传同一条路：微信图床图走 urls 模式、本站图先读成 base64、
// base64 逐张传。失败的微信图只会出现在网站渠道，所以这里照网站渠道转存。
export async function retryFailedImages(articleCopy, footerCopy, failedSrcs, { onProgress, onPrepareProgress, onLog } = {}) {
  return uploadImages(articleCopy, footerCopy, {
    onProgress,
    onPrepareProgress,
    onLog,
    only: new Set(failedSrcs || []),
    transferMmbiz: true,
  });
}

// 上传内核：only 为 null 时处理整篇的图，给了 Set 就只处理这些（本站图读成 base64 后的新地址一并算进去）。
async function uploadImages(articleCopy, footerCopy, { onProgress, onPrepareProgress, onLog, onMaterialized, transferMmbiz = false, only = null } = {}) {
  const materialized = await materializeLazyImages(articleCopy, footerCopy, { onProgress: onPrepareProgress, onLog, only });
  const replacements = new Map();
  const materializedReplacements = new Map(materialized.replacements || []);
  const lazyOriginByDataUrl = new Map();
  const wantedSet = only ? new Set(only) : null;
  if (materialized.replacements) {
    for (const [origSrc, dataUrl] of materialized.replacements.entries()) {
      if (!lazyOriginByDataUrl.has(dataUrl)) lazyOriginByDataUrl.set(dataUrl, new Set());
      lazyOriginByDataUrl.get(dataUrl).add(origSrc);
      if (wantedSet) wantedSet.add(dataUrl);
    }
  }
  const wanted = src => !wantedSet || wantedSet.has(src);
  articleCopy = materialized.articleCopy;
  footerCopy = materialized.footerCopy;
  const lazyFailedSrcs = materialized.failedSrcs || [];

  // Website channel: re-host WeChat image CDN images on our CDN. Pull each URL through
  // the server proxy → base64, so the upload pass below re-hosts it and replaces
  // the mmbiz src. The WeChat channel keeps transferMmbiz=false: mmbiz URLs work
  // as-is inside mp.weixin.qq.com and re-hosting would strip GIF animation.
  const mmbizFailedSrcs = [];
  if (transferMmbiz) {
    const urlList = collectSrcs(articleCopy + '\n' + footerCopy, src => isMmbizUrl(src) && wanted(src));
    if (urlList.length > 0) {
      onLog && onLog('info', '网站渠道：转存微信图床到 CDN', { count: urlList.length });
      onProgress && onProgress(0, urlList.length);
      // 把 mmbiz URL 列表整体交给后端 /api/oss-upload 的 urls 模式：后端在服务器内部
      // 并发「取图 + 传 OSS」，直接返回 {mmbiz_url: oss_url}。比前端逐张「取图→base64
      // →上传」快一个量级——后端服务器并发取 mmbiz 不触发微信反爬限流（浏览器并发才
      // 会），且服务器到 OSS 走内网。实测 19 张 ~1.3s（前端逐张串行 ~20s）。
      try {
        const resp = await fetchWithTimeout(BASE + 'api/oss-upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: urlList }),
        }, { timeoutMs: 60000, timeoutMessage: '图床转存超时', fetchImpl: authFetch });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const { results } = await resp.json();
        let done = 0;
        const hosted = new Map();
        for (const url of urlList) {
          const ossUrl = results && results[url];
          if (ossUrl) {
            hosted.set(url, ossUrl);
          } else {
            onLog && onLog('error', '微信图床转存失败（保留原链接）', { url: url.slice(0, 60) });
            mmbizFailedSrcs.push(url);
          }
          done++;
          onProgress && onProgress(done, urlList.length);
        }
        for (const [mmbizUrl, ossUrl] of hosted.entries()) {
          replacements.set(mmbizUrl, ossUrl);
        }
        articleCopy = replaceSrcs(articleCopy, hosted);
        footerCopy = replaceSrcs(footerCopy, hosted);
      } catch (err) {
        // 整体请求失败：全部保留原 mmbiz 链接，标记失败（可重试）。
        onLog && onLog('error', '微信图床批量转存请求失败', { err: String(err) });
        for (const url of urlList) mmbizFailedSrcs.push(url);
        onProgress && onProgress(urlList.length, urlList.length);
      }
    }
  }

  const preUploadFailed = lazyFailedSrcs.concat(mmbizFailedSrcs);
  onMaterialized && onMaterialized({
    articleCopy,
    footerCopy,
    failed: preUploadFailed.length,
    failedSrcs: preUploadFailed,
    replacements: new Map(replacements),
    materializedReplacements: new Map(materializedReplacements),
  });

  // Refresh combined HTML if any lazy / mmbiz → data: substitutions happened.
  const refreshedHtml = articleCopy + '\n' + footerCopy;

  // base64 data URIs (from DOCX, materialized lazy refs) — upload to OSS. Other HTTP URLs
  // are used directly (remaining mmbiz URLs are kept as-is).
  const tasks = collectSrcs(refreshedHtml, src => src.startsWith('data:image/') && wanted(src))
    .map((src, i) => ({ type: 'base64', src, key: 'img_' + i }));
  const mmbizCount = collectSrcs(refreshedHtml, isMmbizUrl).length;

  if (tasks.length === 0) {
    const earlyFailed = lazyFailedSrcs.concat(mmbizFailedSrcs);
    onLog && onLog('info', '无需上传', { mmbiz剩余: mmbizCount });
    return {
      articleCopy,
      footerCopy,
      total: 0,
      failed: earlyFailed.length,
      failedSrcs: earlyFailed,
      replacements,
      materializedReplacements,
    };
  }

  onLog && onLog('info', '开始上传Base64图片到OSS', { base64: tasks.length, 外链直接使用: true, mmbiz跳过: mmbizCount });
  onProgress && onProgress(0, tasks.length);

  let done = 0;
  const failedTasks = [];
  const concurrency = Math.min(tasks.length, BASE64_UPLOAD_CONCURRENCY);
  let next = 0;

  async function worker() {
    while (next < tasks.length) {
      const task = tasks[next++];
      let cdnUrl = null;
      try {
        cdnUrl = await uploadOne(task);
      } catch {}

      // Auto-retry once on failure
      if (!cdnUrl) {
        try {
          cdnUrl = await uploadOne(task);
        } catch {}
      }

      if (cdnUrl) {
        const hosted = new Map([[task.src, cdnUrl]]);
        replacements.set(task.src, cdnUrl);
        const lazyOrigins = lazyOriginByDataUrl.get(task.src);
        if (lazyOrigins) {
          for (const origSrc of lazyOrigins) replacements.set(origSrc, cdnUrl);
        }
        articleCopy = replaceSrcs(articleCopy, hosted);
        footerCopy = replaceSrcs(footerCopy, hosted);
        onLog && onLog('info', '图片上传成功', { cdn: cdnUrl.substring(0, 60) + '...' });
      } else {
        failedTasks.push(task);
        onLog && onLog('error', '图片上传失败(已重试)', { src: task.src.substring(0, 80) });
      }
      done++;
      onProgress && onProgress(done, tasks.length);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const failedSrcs = lazyFailedSrcs.concat(mmbizFailedSrcs, failedTasks.map(t => t.src));
  if (failedSrcs.length > 0) {
    onLog && onLog('warn', '上传完成，' + failedSrcs.length + '张失败（已自动重试1次）');
  } else {
    onLog && onLog('info', '全部图片上传成功', { total: tasks.length });
  }

  return {
    articleCopy,
    footerCopy,
    total: tasks.length,
    failed: failedSrcs.length,
    failedSrcs,
    replacements,
    materializedReplacements,
  };
}
