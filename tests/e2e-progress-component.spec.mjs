// 导入进度条的浏览器级验收（2026-08-05 用户裁定：进度是导入区里的一行状态，不是灰底上一块
// 无圆角白底 + 满宽饱和蓝粗条）。
//
// 2026-12-10 改成点新编辑器（frontend/src/editor）：进度行是飞书组件库的 Progress（名字「导入进度」），
// 不再直接改进度条的 DOM 摆状态，改成真导入一篇、把正文图片的请求拦住不放，让进度停在「正在准备正文图片」
// 那一步再量。导入链路本身由 e2e-preview-speed / e2e-feishu-import-progress 覆盖。
// 「分母未知时隐藏百分比」不在这里考：分母未知时左栏只写阶段、不画进度条（frontend/src/editor/ImportPanel.tsx）。
import { test, expect } from '@playwright/test';
import {
  DOCX_MIME,
  TINY_PNG,
  buildImageDocx,
  horizontalOverflow,
  importBox,
  importProgress,
  newEditorContext,
  openEditor,
  uploadFile,
} from './e2e-editor.mjs';

const STAGE_TEXT = /正在准备正文图片 \d+\/\d+/;

/** 打开编辑器，上传一篇 25 张图的稿，图片请求全拦住：进度停在「正在准备正文图片」。返回放行函数。 */
async function holdImportAtImages(browser, options) {
  const context = await newEditorContext(browser, options);
  const page = await context.newPage();
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/doc-cache/progress-component/**', async route => {
    await held;
    await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG }).catch(() => {});
  });
  await openEditor(page);
  await expect(importProgress(page), '空闲时不显示进度').toHaveCount(0);

  const fixture = await buildImageDocx({
    text: '进度条组件验收',
    imageCount: 25,
    imageUrl: i => `/api/doc-cache/progress-component/image${i}.png`,
  });
  await uploadFile(page, { name: 'progress-component.docx', mimeType: DOCX_MIME, buffer: fixture });
  await expect(page.getByText(STAGE_TEXT)).toBeVisible({ timeout: 10000 });
  await expect(importProgress(page)).toBeVisible();
  return { context, page, release };
}

/** 进度行各部分的位置：条、阶段文案、百分比读数，和导入框、上传按钮、底部区域对照。 */
async function measure(page) {
  // 底部区域等文章出来才有，没有就不量（boundingBox 会一直等它出现）。
  const box = async locator => ((await locator.count()) ? locator.boundingBox() : null);
  const bar = importProgress(page);
  return {
    bar: await box(bar),
    text: await box(page.getByText(STAGE_TEXT)),
    percent: await box(page.getByText(/^\d+%$/)),
    composer: await box(page.locator('.ed-composer-box')),
    input: await box(importBox(page)),
    upload: await box(page.getByRole('button', { name: '上传文件' })),
    bottom: await box(page.getByRole('region', { name: '底部区域' })),
    style: await bar.evaluate(el => {
      // 进度行 = 条往上第一层带上阶段文案的那块。
      let row = el;
      while (row.parentElement && !/正在准备正文图片/.test(row.textContent || '')) row = row.parentElement;
      const text = [...row.querySelectorAll('*')].find(node => node.children.length === 0 && /正在准备正文图片/.test(node.textContent || ''));
      const cs = getComputedStyle(text);
      return {
        rowBg: getComputedStyle(row).backgroundColor,
        textLines: Math.round(text.getBoundingClientRect().height / parseFloat(cs.lineHeight)),
      };
    }),
  };
}

test('进度行落在导入区里，与导入框对齐，上传按钮收在导入框内', async ({ browser }) => {
  const { context, page, release } = await holdImportAtImages(browser);
  const geo = await measure(page);

  // 上传文件按钮收在导入框底部内栏，进度行在导入框下面、底部区域上面，左右不出导入框。
  expect(geo.upload.x, '上传按钮左边缘在导入框内').toBeGreaterThanOrEqual(geo.composer.x);
  expect(geo.upload.x + geo.upload.width, '上传按钮右边缘不出导入框').toBeLessThanOrEqual(geo.composer.x + geo.composer.width);
  expect(geo.upload.y, '上传按钮在输入区域下方').toBeGreaterThanOrEqual(geo.input.y + geo.input.height - 1);
  expect(geo.upload.y + geo.upload.height, '上传按钮底边缘在导入框内').toBeLessThanOrEqual(geo.composer.y + geo.composer.height);
  expect(geo.bar.y, '进度行在导入框下面').toBeGreaterThan(geo.composer.y + geo.composer.height);
  if (geo.bottom) expect(geo.bar.y + geo.bar.height, '进度行在底部区域上面').toBeLessThan(geo.bottom.y);
  expect(Math.abs(geo.bar.x - geo.composer.x), '进度条左边与导入框对齐').toBeLessThanOrEqual(1.5);
  expect(Math.abs(geo.text.x - geo.composer.x), '阶段文案左边与导入框对齐').toBeLessThanOrEqual(1.5);
  expect(geo.percent.x + geo.percent.width, '百分比读数不出导入框右边').toBeLessThanOrEqual(geo.composer.x + geo.composer.width + 0.5);

  // 自身不带背景（底色由左栏给），细条，文案一行。
  expect(geo.style.rowBg, '进度行不得自带背景色').toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
  expect(geo.bar.height, '进度条应为细条').toBeLessThanOrEqual(4);
  expect(geo.style.textLines, '阶段文案一行').toBe(1);

  release();
  await context.close();
});

test('窄屏 390 无横向溢出，进度行仍在导入区里', async ({ browser }) => {
  const { context, page, release } = await holdImportAtImages(browser, { width: 390, height: 844 });
  const geo = await measure(page);

  expect(await horizontalOverflow(page), '窄屏不得横向溢出').toBeLessThanOrEqual(0);
  expect(geo.bar.x, '窄屏进度条左边不出导入框').toBeGreaterThanOrEqual(geo.composer.x - 0.5);
  expect(geo.percent.x + geo.percent.width, '窄屏百分比不出导入框右边').toBeLessThanOrEqual(geo.composer.x + geo.composer.width + 0.5);
  expect(geo.style.textLines, '窄屏阶段文案一行').toBe(1);

  release();
  await context.close();
});

// 系统开了「减少动态效果」，进度条宽度直接跳到位、不做过渡（组件库 458f549 起照做）。
test('reduced-motion 下进度条宽度不做过渡', async ({ browser }) => {
  const { context, page, release } = await holdImportAtImages(browser, { reducedMotion: true });
  const transition = await importProgress(page).evaluate(el => {
    const fill = el.firstElementChild || el;
    return Math.max(...getComputedStyle(fill).transitionDuration.split(',').map(s => parseFloat(s) || 0));
  });
  release();
  await context.close();
  console.log(`[reduced-motion] 进度条宽度过渡 ${transition}s`);
  expect(transition, 'reduced-motion 下条宽过渡应取消').toBeLessThan(0.01);
});
