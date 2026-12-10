// 7 月 31 日原子预览的浏览器级回归：剥到服务器上的图并发取、进度报真实张数、图齐了整篇一次出现。
// 2026-12-10 改成点新编辑器（frontend/src/editor）：从「上传文件」选文件，进度看「导入进度」那条。
import { test, expect } from '@playwright/test';
import {
  DOCX_MIME,
  TINY_PNG,
  buildImageDocx,
  copyButton,
  importProgress,
  newEditorContext,
  openEditor,
  previewBody,
  previewImages,
  uploadFile,
} from './e2e-editor.mjs';

const IMAGE_COUNT = 24;
const IMAGE_DELAY_MS = 600;
const IMAGE_DELAY_STEP_MS = 25;
const PREVIEW_TEXT = 'PREVIEW_ATOMIC_TEXT：正文与图片必须一次出现';

test('7 月 31 日原子预览：24 张剥图并发准备、显示真实进度、完整后整篇出现', async ({ browser }) => {
  const fixture = await buildImageDocx({
    text: PREVIEW_TEXT,
    imageCount: IMAGE_COUNT,
    imageUrl: i => `/api/doc-cache/preview-speed/image${i}.png`,
  });
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  const requestStartedAt = [];
  const requestFinishedAt = [];
  await page.route('**/api/doc-cache/preview-speed/**', async route => {
    const match = route.request().url().match(/image(\d+)\.png/);
    const index = Number(match?.[1] || 1);
    requestStartedAt.push(Date.now());
    await new Promise(resolve => setTimeout(resolve, IMAGE_DELAY_MS + index * IMAGE_DELAY_STEP_MS));
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'cache-control': 'no-store' },
      body: TINY_PNG,
    });
    requestFinishedAt.push(Date.now());
  });

  await openEditor(page);
  await page.evaluate(() => { window.__previewUploadStartedAt = performance.now(); });
  await uploadFile(page, {
    name: 'preview-atomic-24-images.docx',
    mimeType: DOCX_MIME,
    buffer: fixture,
  });

  // 全套 CI 会同时解析其他 DOCX，先等本用例真正进入图片阶段；并发性从第一张请求开始计时，
  // 不能把共享 runner 的解析排队误判成图片串行。
  await expect.poll(() => requestStartedAt.length, {
    message: 'DOCX 必须进入图片准备阶段',
    timeout: 10000,
  }).toBeGreaterThan(0);
  await expect.poll(() => requestStartedAt.length, {
    message: '第一张图片启动后，其余 23 张必须立即并发启动',
    timeout: 1000,
  }).toBe(IMAGE_COUNT);
  expect(
    requestStartedAt.at(-1) - requestStartedAt[0],
    '24 张图片请求的启动时间差必须小于 1 秒',
  ).toBeLessThan(1000);
  await expect(importProgress(page), '图片准备期间必须显示导入进度').toBeVisible();
  await expect(previewBody(page), '图片未齐时不得提前展示残缺正文').not.toContainText(PREVIEW_TEXT);
  // 分母是本次真正要准备的图片总数：正文 24 张之外还有页脚图，它们同样要在上屏前就绪。
  // 这里只要求分母真实（≥ 正文张数），不写死成 24。
  const progressText = page.getByText(/正在准备正文图片 \d+\/\d+/);
  await expect(progressText, '进度文案必须真实报告图片完成数').toBeVisible({ timeout: 2500 });
  const preparationTotal = Number((await progressText.textContent())?.match(/\d+\/(\d+)/)?.[1] || 0);
  expect(preparationTotal, '准备阶段分母必须覆盖全部正文图片').toBeGreaterThanOrEqual(IMAGE_COUNT);

  await expect(previewBody(page), '24 张图片齐备后正文须在 3 秒内完整出现').toContainText(
    PREVIEW_TEXT,
    { timeout: 3000 },
  );
  const elapsedMs = await page.evaluate(() => performance.now() - window.__previewUploadStartedAt);
  const firstPaint = await previewImages(page, `data:image/png;base64,${TINY_PNG.toString('base64')}`);
  expect(elapsedMs, '24 张图并发准备后完整预览仍须 ≤3s').toBeLessThanOrEqual(3000);
  expect(requestFinishedAt, '正文出现前每张图片请求必须完成').toHaveLength(IMAGE_COUNT);
  expect(firstPaint.total, '完整预览必须包含 fixture 的全部 24 张图').toBe(IMAGE_COUNT);
  expect(firstPaint.ready, '预览首帧的 24 张图必须全部可显示').toBe(IMAGE_COUNT);
  expect(firstPaint.placeholders, '预览首帧不得残留 doc-cache 占位地址').toBe(0);

  await copyButton(page).click();
  await expect(copyButton(page), '完整预览出现后复制必须立即成功，不再进入图片准备中').toContainText('已复制');

  console.log(
    `[preview-atomic] complete=${elapsedMs.toFixed(1)}ms`
    + ` images=${firstPaint.ready}/${IMAGE_COUNT}`
    + ` min-delay=${IMAGE_DELAY_MS}ms requests=${requestStartedAt.length}`
    + ' progress=visible copy=已复制 pending-refs=0',
  );
  await context.close();
});
