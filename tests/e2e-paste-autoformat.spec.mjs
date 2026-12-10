/**
 * 「粘贴就自动排版」真实浏览器验证（2026-08-06，红线 32）。
 * 真按 Cmd/Ctrl+V，不模拟事件；断言全程没有点过任何按钮。
 *
 * 2026-12-10 改成点新编辑器（frontend/src/editor），并补上三条以前没测的：
 * 链接还在抓时换账号或清空、晚到的结果不上屏；清空导入框预览跟着清空；手机宽度粘贴同样自动排版。
 * 链接在抓原文时左栏转圈、写「正在提取原文」，排出来就收起。
 */
import { test, expect } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import {
  chooseAccount,
  copyButton,
  emptyState,
  horizontalOverflow,
  importBox,
  newEditorContext,
  openEditor,
  pasteIntoImportBox,
  previewBody,
  urlBusy,
} from './e2e-editor.mjs';

const SHOT_DIR = path.resolve('tests/e2e-screenshots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const ARTICLE = {
  title: '粘贴即排版：一条链接就够了',
  source_name: 'FBIF食品饮料创新',
  blocks: [
    { k: 'txt', runs: [{ type: 'txt', text: '来源：轻食online' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '作者：RR' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '编辑：TiTi' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '这一段来自被拦截的抓取接口，用来确认排版真的跑完了。' }] },
    { k: 'txt', runs: [{ type: 'txt', text: '第二段正文，验证多段落也正常落到预览区。' }] },
  ],
};
const LINK = 'https://mp.weixin.qq.com/s/paste-auto-format';
const isFetchArticle = url => url.pathname === '/api/fetch-article';

function fulfillArticle(route) {
  return route.fulfill({
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(ARTICLE),
  });
}

async function openPasteEditor(page, path = '/mp/fbif') {
  await page.route(isFetchArticle, fulfillArticle);
  await openEditor(page, path);
  // 任何一次真实点击都会让本用例失去意义，直接把点击计数暴露出来。
  await page.evaluate(() => {
    window.__clicks = 0;
    document.addEventListener('click', () => { window.__clicks += 1; }, true);
  });
}

const clicks = page => page.evaluate(() => window.__clicks);
const articleTitle = page => page.getByRole('heading', { name: ARTICLE.title });

/** 拦住抓取接口：等放行才回文章，用来造「链接还在抓」的那段时间。 */
async function holdFetchArticle(page) {
  let release;
  let markSeen;
  const held = new Promise(resolve => { release = resolve; });
  const seen = new Promise(resolve => { markSeen = resolve; });
  await page.route(isFetchArticle, async route => {
    markSeen();
    await held;
    await fulfillArticle(route);
  });
  return { seen, release };
}

/** 放行晚到的抓取结果，等它回到页面、再给内核留出上屏的时间。 */
async function releaseLateArticle(page, hold) {
  const finished = page.waitForEvent('requestfinished', request => isFetchArticle(new URL(request.url())));
  hold.release();
  await finished;
  // 晚到的结果要是会上屏，这段时间足够它出来（同一份桩正常排版只要几十毫秒）。
  await page.waitForTimeout(1000);
}

test('粘贴一条链接后不点任何按钮，文章自动排版出来', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openPasteEditor(page);

  await pasteIntoImportBox(page, LINK);

  await expect(articleTitle(page)).toBeVisible({ timeout: 15000 });
  await expect(previewBody(page)).toContainText('这一段来自被拦截的抓取接口');
  const previewText = await previewBody(page).innerText();
  expect(previewText).toMatch(/来源：轻食online[\s\S]*作者：RR[\s\S]*编辑：TiTi[\s\S]*这一段来自被拦截的抓取接口/);
  expect(await clicks(page)).toBe(0);

  await page.screenshot({ path: path.join(SHOT_DIR, 'paste-autoformat-link.png'), fullPage: false });
  await context.close();
});

test('粘贴正文同样自动排版，页面上没有导入按钮', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openPasteEditor(page);

  await pasteIntoImportBox(page, '茶饮行业在 2026 年出现了新的分层。\n第二段：低糖产品成为货架主力。');

  await expect(previewBody(page)).toContainText('茶饮行业在 2026 年出现了新的分层', { timeout: 15000 });
  await expect(previewBody(page)).toContainText('低糖产品成为货架主力');
  expect(await clicks(page)).toBe(0);
  await expect(page.getByRole('button', { name: /^(导入|导入排版|开始排版|提交|排版)$/ })).toHaveCount(0);

  await page.screenshot({ path: path.join(SHOT_DIR, 'paste-autoformat-body.png'), fullPage: false });
  await context.close();
});

// 不设导入按钮，手打输入的键盘路径必须还在（design.md 否决项：键盘无法完成核心操作）。
test('手打正文用 Cmd/Ctrl+Enter 仍能提交', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openPasteEditor(page);

  await importBox(page).focus();
  await page.keyboard.type('手动敲进去的一段正文。');
  await page.keyboard.press('ControlOrMeta+Enter');

  await expect(previewBody(page)).toContainText('手动敲进去的一段正文', { timeout: 15000 });
  expect(await clicks(page)).toBe(0);
  await context.close();
});

test('追加粘贴按框里的最终全文重排', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openPasteEditor(page);

  await pasteIntoImportBox(page, '第一次粘进来的开头段。');
  await expect(previewBody(page)).toContainText('第一次粘进来的开头段', { timeout: 15000 });

  // 光标停在末尾，再粘一段：预览应同时包含两段。
  await importBox(page).press('End');
  await page.keyboard.press('Enter');
  await pasteIntoImportBox(page, '第二次追加进来的补充段。');

  await expect(previewBody(page)).toContainText('第二次追加进来的补充段', { timeout: 15000 });
  await expect(previewBody(page)).toContainText('第一次粘进来的开头段');
  expect(await clicks(page)).toBe(0);
  await context.close();
});

// 新补（2026-12-10）：链接粘进去还在抓的时候人改主意了，晚到的那篇不能再冒出来盖掉。
// 内核作废的是这次抓取的结果（createUrlImportHandler 的 invalidate），请求本身照样跑完，这里放行后看它不上屏。
test('链接还在抓时换账号，晚到的结果不上屏', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openEditor(page);
  const hold = await holdFetchArticle(page);

  await pasteIntoImportBox(page, LINK);
  await hold.seen;
  await chooseAccount(page, 'FoodTalks什么是系列');
  await expect(page).toHaveURL(/foodtalks-series/);

  await releaseLateArticle(page, hold);
  await expect(articleTitle(page)).toHaveCount(0);
  await expect(previewBody(page)).not.toContainText('这一段来自被拦截的抓取接口');
  await expect(emptyState(page)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await context.close();
});

test('链接还在抓时清空导入框，晚到的结果不上屏', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openEditor(page);
  const hold = await holdFetchArticle(page);

  await pasteIntoImportBox(page, LINK);
  await hold.seen;
  await expect(urlBusy(page), '抓原文时左栏要说正在做什么').toBeVisible();
  await importBox(page).press('ControlOrMeta+A');
  await importBox(page).press('Backspace');
  await expect(importBox(page)).toHaveValue('');

  await releaseLateArticle(page, hold);
  await expect(articleTitle(page)).toHaveCount(0);
  await expect(previewBody(page)).not.toContainText('这一段来自被拦截的抓取接口');
  await expect(emptyState(page)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await context.close();
});

// 新补（2026-12-10）：框里的字删光了，右边不能还挂着上一篇、复制键也不能还能复制它。
test('清空导入框，预览跟着清空', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openPasteEditor(page);

  await pasteIntoImportBox(page, '这一段粘进来以后又被整段删掉。');
  await expect(previewBody(page)).toContainText('这一段粘进来以后又被整段删掉', { timeout: 15000 });
  await expect(copyButton(page)).toBeEnabled();

  await importBox(page).press('ControlOrMeta+A');
  await importBox(page).press('Backspace');

  await expect(emptyState(page)).toBeVisible();
  await expect(previewBody(page)).toBeHidden();
  await expect(copyButton(page)).toBeDisabled();
  await context.close();
});

// 新补（2026-12-10）：手机宽度下左栏叠在预览上面，粘贴照样直接排版、不横向溢出。
test('手机宽度粘贴同样自动排版', async ({ browser }) => {
  const context = await newEditorContext(browser, { width: 390, height: 844, clipboard: true });
  const page = await context.newPage();
  await openPasteEditor(page);

  await pasteIntoImportBox(page, LINK);

  await expect(articleTitle(page)).toBeVisible({ timeout: 15000 });
  await expect(previewBody(page)).toContainText('这一段来自被拦截的抓取接口');
  expect(await clicks(page)).toBe(0);
  expect(await horizontalOverflow(page), '手机宽度不得横向溢出').toBeLessThanOrEqual(5);

  await page.screenshot({ path: path.join(SHOT_DIR, 'paste-autoformat-mobile.png'), fullPage: false });
  await context.close();
});

// 交互层全渠道统一（ADR：能力共用、视觉隔离、交互统一），FoodTalks 编辑页走同一套粘贴即排版。
// 抓原文那段时间左栏转圈、写「正在提取原文」（总量未知，不拿百分比充数），排出来就收起。
test('网站渠道粘贴链接同样自动排版', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await openPasteEditor(page, '/ft/default');
  const hold = await holdFetchArticle(page);

  await pasteIntoImportBox(page, 'https://www.foodtalks.cn/news/62285');
  await hold.seen;
  await expect(urlBusy(page), '抓原文时左栏要说正在做什么').toBeVisible();
  // 字旁边那个转圈（转圈组件没给角色，看字的上一层里有图标）。
  await expect(urlBusy(page).locator('xpath=..').locator('svg')).toBeVisible();
  hold.release();

  await expect(articleTitle(page)).toBeVisible({ timeout: 15000 });
  await expect(previewBody(page)).toContainText('这一段来自被拦截的抓取接口');
  await expect(urlBusy(page), '排出来以后转圈收起').toBeHidden();
  expect(await clicks(page)).toBe(0);

  await page.screenshot({ path: path.join(SHOT_DIR, 'paste-autoformat-site.png'), fullPage: false });
  await context.close();
});
