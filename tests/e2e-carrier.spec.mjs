/**
 * 载体开关「文章 | 贴图」真实浏览器验证（2026-10-27 用户裁定，红线 48）。
 * 贴图编辑器只认一个段落里的 <br>：贴图载体复制出的 text/html 必须是 <p>甲<br><br>乙</p>，
 * 文章载体的排版与复制保持原样；切换不重新导入，刷新、切账号都留在用户选的载体。
 *
 * 2026-12-10 改成点新编辑器（frontend/src/editor）。
 */
import { test, expect } from '@playwright/test';
import {
  accountSelect,
  carrierButton,
  carrierOption,
  chooseAccount,
  copyButton,
  currentAccount,
  importBox,
  newEditorContext,
  openEditor,
  pasteIntoImportBox,
  previewBody,
  readClipboard,
} from './e2e-editor.mjs';

const SAMPLE = '“这是啥？”\n\n“马冬莓。”\n\n……行了，别问了。\n\n大九酿造展位：3C馆 K30（3楼，「马冬莓」等你！）';
const STICKER_HTML = '<p>“这是啥？”<br><br>“马冬莓。”<br><br>……行了，别问了。<br><br>大九酿造展位：3C馆 K30（3楼，「马冬莓」等你！）</p>';
const ACCOUNT_NAME = 'FBIF食品饮料创新';
const PREVIEW_DATE = /^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/;

async function pasteSample(page) {
  await pasteIntoImportBox(page, SAMPLE);
  await expect(previewBody(page)).toContainText('马冬莓', { timeout: 15000 });
}

async function copyAndRead(page) {
  await copyButton(page).click();
  await expect(copyButton(page)).toHaveText('已复制');
  return readClipboard(page);
}

// 预览里引擎留了一个页脚位置的注释标记，不是内容。
function previewHtml(page) {
  return previewBody(page).evaluate(el => el.innerHTML.replace(/<!--[\s\S]*?-->/g, ''));
}

/** 贴图预览：只有正文那一个 <p>，没有文章头（发文时间）和微信底栏（账号头像），和贴图编辑器 1:1。 */
async function expectStickerPreview(page) {
  await expect(previewBody(page)).toHaveAttribute('data-template', 'sticker');
  await expect.poll(() => previewHtml(page)).toBe(STICKER_HTML);
  await expect(page.getByText(PREVIEW_DATE)).toHaveCount(0);
  await expect(page.getByRole('img', { name: ACCOUNT_NAME, exact: true })).toHaveCount(0);
}

test('开关在左栏第一行、账号旁边，默认文章；收起左栏时一起收起；只有公众号编辑器有', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openEditor(page);

  await expect(carrierOption(page, '文章')).toBeChecked();
  await expect(carrierOption(page, '贴图')).not.toBeChecked();

  const chip = await accountSelect(page).boundingBox();
  const article = await carrierButton(page, '文章').boundingBox();
  const sticker = await carrierButton(page, '贴图').boundingBox();
  const box = await importBox(page).boundingBox();
  expect(Math.abs((chip.y + chip.height / 2) - (article.y + article.height / 2)), '开关与账号同一行、竖直居中').toBeLessThan(1.5);
  expect(article.x, '开关在账号右边').toBeGreaterThanOrEqual(chip.x + chip.width);
  expect(sticker.x + sticker.width, '开关不超出左栏右边').toBeLessThanOrEqual(box.x + box.width + 0.5);

  await page.getByRole('button', { name: '收起左侧栏' }).click();
  await expect(accountSelect(page)).not.toBeInViewport();
  await expect(carrierButton(page, '文章')).not.toBeInViewport();
  await page.getByRole('button', { name: '展开左侧栏' }).click();
  await expect(accountSelect(page)).toBeInViewport();

  // FoodTalks 编辑页：左栏照样有账号，旁边没有载体开关（红线 48 只给公众号）。
  await openEditor(page, '/ft/default');
  await expect(currentAccount(page, '网站默认')).toBeVisible();
  await expect(carrierOption(page, '文章')).toHaveCount(0);
  await expect(carrierOption(page, '贴图')).toHaveCount(0);
  await context.close();
});

test('贴图：不重新导入就按原文重排成一个 <p>，复制写的就是它；切回文章与原来逐字一样', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openEditor(page);
  await pasteSample(page);
  const articlePreview = await previewBody(page).innerHTML();
  const articleCopy = await copyAndRead(page);
  expect(articleCopy.html).toContain('<section');

  const imports = [];
  page.on('request', request => { if (/\/api\/(fetch-article|feishu)/.test(request.url())) imports.push(request.url()); });
  await carrierButton(page, '贴图').click();
  await expectStickerPreview(page);
  const stickerCopy = await copyAndRead(page);
  expect(stickerCopy.html).toContain(STICKER_HTML);
  expect(stickerCopy.html).not.toMatch(/<section|style=/);
  expect(stickerCopy.text).toBe(SAMPLE);

  await carrierButton(page, '文章').click();
  await expect(previewBody(page)).toHaveAttribute('data-template', 'fbif');
  await expect.poll(() => previewBody(page).innerHTML()).toBe(articlePreview);
  const articleAgain = await copyAndRead(page);
  expect(articleAgain.html).toBe(articleCopy.html);
  expect(imports).toEqual([]);
  await context.close();
});

test('快速连点只认最后一次；键盘方向键也能切', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openEditor(page);
  await pasteSample(page);

  // 同一个任务里连点三下（文章 → 贴图 → 文章 → 贴图），不给中间的切换跑完的机会。
  const sticker = await carrierOption(page, '贴图').elementHandle();
  const article = await carrierOption(page, '文章').elementHandle();
  await page.evaluate(([s, a]) => { s.click(); a.click(); s.click(); }, [sticker, article]);
  await expectStickerPreview(page);
  await expect(carrierOption(page, '贴图')).toBeChecked();

  await carrierOption(page, '贴图').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(carrierOption(page, '文章')).toBeFocused();
  await expect(carrierOption(page, '文章')).toBeChecked();
  await expect(previewBody(page)).toHaveAttribute('data-template', 'fbif');
  await expect(previewBody(page).locator('section').first()).toBeVisible();
  await context.close();
});

test('刷新后留在贴图，恢复的预览与复制都是贴图；切账号也留在贴图', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openEditor(page);
  await pasteSample(page);
  await carrierButton(page, '贴图').click();
  await expectStickerPreview(page);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(importBox(page)).toBeVisible({ timeout: 20000 });
  await expect(carrierOption(page, '贴图')).toBeChecked();
  await expectStickerPreview(page);
  const restored = await copyAndRead(page);
  expect(restored.html).toContain(STICKER_HTML);
  expect(restored.text).toBe(SAMPLE);

  await chooseAccount(page, 'FoodTalks什么是系列');
  await expect(page).toHaveURL(/foodtalks-series/);
  await expect(currentAccount(page, 'FoodTalks什么是系列')).toBeVisible();
  await expect(carrierOption(page, '贴图')).toBeChecked();
  await expectStickerPreview(page);

  await carrierButton(page, '文章').click();
  await expect(previewBody(page)).toHaveAttribute('data-template', 'foodtalks-series');
  await context.close();
});
