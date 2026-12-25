/**
 * Playwright E2E 回归：公众号编辑器 7 个状态、FoodTalks 编辑页空状态（8）各 × 3 个断点的截图与溢出检查，加几条交互回归。
 *
 * 2026-12-10 编辑器换成飞书组件库（frontend/src/editor）后改成点新界面：按用户看得到的角色和名字找
 * （tests/e2e-editor.mjs）。
 *
 * Run: npx playwright test tests/e2e-regression.spec.mjs --reporter=list
 * 截图存到 tests/e2e-screenshots/；像素基线在 tests/e2e-baselines/（不入库，npm run test:e2e:baseline 重建）。
 */

import { test, expect } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import { gunzipSync } from 'zlib';
import JSZip from 'jszip';
import {
  BASE,
  DOCX_MIME,
  TINY_PNG,
  copyButton,
  currentAccount,
  emptyState,
  expectArticleShown,
  holdRuleRequest,
  horizontalOverflow,
  importBox,
  importProgress,
  mobileEmptyPrompt,
  mobileSettingsButton,
  moreCopyButton,
  newEditorContext,
  openAdminSection,
  openEditor,
  pasteIntoImportBox,
  previewBody,
  readClipboard,
  uploadFile,
} from './e2e-editor.mjs';
import { loginAsRuleAdmin } from './e2e-login.mjs';
import { REGRESSION_ATTACHMENT_NAME } from './e2e-regression-reporter.mjs';

const VISUAL_ENABLED = process.env.E2E_SKIP_VISUAL !== '1';
const DOCX_PATH = path.resolve('tests/fixtures/tea-pyramid.docx');
const RONGZHONG_ARTICLE_URL = 'https://mp.weixin.qq.com/s/ovbvNYAgeIv9F838bwSa-w';
const RONGZHONG_HTML_GZ = path.resolve('api/testdata/heading-exam/rongzhong-danbaibang.html.gz');
const RONGZHONG_BLOCKS = path.resolve('api/testdata/heading-exam/rongzhong-danbaibang.blocks.json');
const SCREENSHOT_DIR = path.resolve('tests/e2e-screenshots');
const ACCOUNT_NAME = 'FBIF食品饮料创新';
const SITE_ACCOUNT_NAME = 'FoodTalks';
// 预览头上的发文时间（frontend/src/editor/controller.ts previewDate）每分钟都变，截图时盖住。
const PREVIEW_DATE = /^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/;

fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const BREAKPOINTS = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'mobile-390', width: 390, height: 844 },
];

const TEST_RESULTS = new Map();

function watchConsoleErrors(page) {
  const errors = [];
  page.on('console', msg => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  return errors;
}

async function captureAndCheck(page, scenario, bp, { fullPage = true } = {}) {
  const name = `${scenario}__${bp.name}.png`;
  if (VISUAL_ENABLED) {
    const mask = [page.getByText(PREVIEW_DATE)];
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, name), fullPage, mask });
    await expect(page).toHaveScreenshot(name, { fullPage, mask });
  }
  const result = { scenario, breakpoint: bp.name, screenshot: name, issues: [] };
  const overflow = await horizontalOverflow(page);
  if (overflow > 5) result.issues.push(`水平溢出: 多出 ${overflow}px`);
  const testId = test.info().testId;
  if (!TEST_RESULTS.has(testId)) TEST_RESULTS.set(testId, []);
  TEST_RESULTS.get(testId).push(result);
  return result;
}

function noteConsoleErrors(result, errors) {
  if (errors.length > 0) result.issues.push(`控制台错误: ${errors.join('; ')}`);
}

/** 上传样稿，等预览出文章、导入进度收起。 */
async function uploadSample(page) {
  await uploadFile(page, DOCX_PATH);
  await expectArticleShown(page);
  await expect(importProgress(page)).toBeHidden({ timeout: 30000 });
}

const readClipboardText = page => page.evaluate(() => navigator.clipboard.readText());

/** 导入框里填一条公众号链接，按 Cmd/Ctrl+Enter 提交（框里手输的提交方式，红线 32）。 */
async function submitLink(page, url) {
  await importBox(page).fill(url);
  await importBox(page).press('ControlOrMeta+Enter');
}

// 每条用例都开独立的 newEditorContext(browser, bp) 且只读接口、不改规则库，可并行与分片。
test.describe.parallel('FBIF 排版工具 — 全状态回归测试', () => {
  // ---- Scenario 1: 初始空状态 ----
  for (const bp of BREAKPOINTS) {
    test(`1-初始空状态 [${bp.name}]`, async ({ browser }) => {
      const context = await newEditorContext(browser, bp);
      const page = await context.newPage();
      const consoleErrors = watchConsoleErrors(page);

      await openEditor(page);

      await expect(previewBody(page)).toBeHidden();
      await expect(copyButton(page), '还没有文章时不显示复制键').toHaveCount(0);
      await expect(page.getByRole('button', { name: '上传文件' })).toBeVisible();

      if (bp.name === 'mobile-390') {
        await expect(mobileEmptyPrompt(page), '手机端空态显示精简引导').toBeVisible();
        await expect(emptyState(page), '手机端空态不再显示多余的暂无内容框').toBeHidden();
        await expect(page.locator('.ed-m-brand-name'), '手机端空态顶栏保留品牌名称').toBeVisible();
        await expect(page.locator('.ed-m-header .ed-account-compact-name'), '手机端顶栏展示头像与姓名').toBeVisible();
        const dockBox = await page.locator('.ed-m-dock-bottom').boundingBox();
        const heroBox = await page.locator('.ed-m-hero').boundingBox();
        expect(dockBox, '手机端底部拇指导入区应可见').toBeTruthy();
        expect(heroBox, '手机端上方留白引导应可见').toBeTruthy();
        expect(dockBox.y + dockBox.height, '手机端导入区应沉底贴紧视口底端').toBeGreaterThanOrEqual(bp.height - 2);
        expect(dockBox.y, '手机端导入区位于上方引导下方').toBeGreaterThanOrEqual(heroBox.y + heroBox.height - 2);
      } else {
        await expect(emptyState(page)).toBeVisible();
      }

      const result = await captureAndCheck(page, '1-empty-state', bp);
      noteConsoleErrors(result, consoleErrors);
      console.log(`[${bp.name}] Scenario 1 完成: ${result.issues.length} 个问题`);
      await context.close();
    });
  }

  // ---- Scenario 2: 上传 DOCX 全流程 ----
  for (const bp of BREAKPOINTS) {
    test(`2-上传DOCX全流程 [${bp.name}]`, async ({ browser }) => {
      const context = await newEditorContext(browser, bp);
      const page = await context.newPage();
      const consoleErrors = watchConsoleErrors(page);

      await openEditor(page);
      await uploadSample(page);

      await expect(previewBody(page)).toBeVisible();
      await expect(emptyState(page)).toBeHidden();
      if (bp.name === 'mobile-390') {
        const previewBox = await page.locator('.ed-preview').boundingBox();
        const thumbBox = await page.locator('.ed-m-thumb-bar').boundingBox();
        expect(previewBox.y, '手机端有稿态首屏直接进文章预览').toBeLessThanOrEqual(80);
        expect(thumbBox.y + thumbBox.height, '手机端拇指底栏贴紧视口底端').toBeGreaterThanOrEqual(bp.height - 2);
        await mobileSettingsButton(page).click();
        await expect(page.getByText('tea-pyramid.docx', { exact: true }), '设置抽屉里列出刚上传的文件').toBeVisible();
        await page.getByRole('button', { name: '完成', exact: true }).click();
      } else {
        await expect(page.getByText('tea-pyramid.docx', { exact: true }), '导入框下面要列出刚上传的文件').toBeVisible();
      }
      expect(await previewBody(page).evaluate(el => el.innerHTML.length)).toBeGreaterThan(0);

      const result = await captureAndCheck(page, '2-docx-upload', bp);
      noteConsoleErrors(result, consoleErrors);
      console.log(`[${bp.name}] Scenario 2 完成: ${result.issues.length} 个问题`);
      await context.close();
    });
  }

  // ---- Scenario 3: URL 导入全流程 ----
  for (const bp of BREAKPOINTS) {
    test(`3-URL导入全流程 [${bp.name}]`, async ({ browser }) => {
      const context = await newEditorContext(browser, bp);
      const page = await context.newPage();
      const consoleErrors = watchConsoleErrors(page);

      // 抓取接口打桩成确定的报错：这里测「导入失败的前端流程与错误提示」，真打外网时长不可控
      // （曾把 toHaveScreenshot 拖到 120s 超时），外网状态也会让视觉基线不稳。
      await page.route('**/api/fetch-article*', route => route.fulfill({
        status: 422,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ error: '无法抓取该链接（E2E 测试桩）' }),
      }));

      await openEditor(page);
      await submitLink(page, 'https://mp.weixin.qq.com/s/test-article');

      const error = page.getByRole('alert');
      await expect(error, '抓取失败要在左栏给出提示').toBeVisible({ timeout: 15000 });
      if (bp.name === 'mobile-390') {
        await expect(mobileEmptyPrompt(page), '抓取失败留在空态不出残缺预览').toBeVisible();
      } else {
        await expect(emptyState(page), '抓取失败不出残缺预览').toBeVisible();
      }

      const result = await captureAndCheck(page, '3-url-import', bp);
      result.fetchMessage = await error.textContent();
      noteConsoleErrors(result, consoleErrors);
      console.log(`[${bp.name}] Scenario 3 完成: "${result.fetchMessage}", ${result.issues.length} 个问题`);
      await context.close();
    });
  }

  // ---- Scenario 4: 排版完成状态 ----
  for (const bp of BREAKPOINTS) {
    test(`4-排版完成状态 [${bp.name}]`, async ({ browser }) => {
      const context = await newEditorContext(browser, bp);
      const page = await context.newPage();
      const consoleErrors = watchConsoleErrors(page);

      await openEditor(page);
      await uploadSample(page);

      const result = await captureAndCheck(page, '4-layout-done', bp);

      // 预览底部是微信式底栏（红线 6）：账号头像在，底下是白底。
      const footerAvatar = page.getByRole('img', { name: ACCOUNT_NAME, exact: true });
      await expect(footerAvatar, '预览底部要有微信式底栏').toBeVisible();
      const footerBg = await footerAvatar.evaluate(el => {
        for (let node = el; node; node = node.parentElement) {
          const bg = getComputedStyle(node).backgroundColor;
          if (bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
        }
        return 'transparent';
      });
      expect(footerBg, '底栏背景必须是白色').toBe('rgb(255, 255, 255)');

      noteConsoleErrors(result, consoleErrors);
      console.log(`[${bp.name}] Scenario 4 完成: footer=${footerBg}, ${result.issues.length} 个问题`);
      await context.close();
    });
  }

  // ---- Scenario 5: 复制成功状态 ----
  for (const bp of BREAKPOINTS) {
    test(`5-复制成功状态 [${bp.name}]`, async ({ browser }) => {
      const context = await newEditorContext(browser, { ...bp, clipboard: true });
      const page = await context.newPage();
      const consoleErrors = watchConsoleErrors(page);

      await openEditor(page);
      await uploadSample(page);

      await copyButton(page).click();
      // 只写「已复制」：带「N 张图缺失」就是复制层缺图（红线 9）。
      await expect(copyButton(page)).toHaveText('已复制', { timeout: 15000 });
      // 复制只复制不跳转，去后台粘贴的入口由人点开（红线 8）。
      await expect(page.getByRole('link', { name: '公众号后台' })).toBeVisible();
      await expect(page).toHaveURL(`${BASE}/mp/fbif`);

      const result = await captureAndCheck(page, '5-copy-success', bp);
      noteConsoleErrors(result, consoleErrors);
      console.log(`[${bp.name}] Scenario 5 完成: ${result.issues.length} 个问题`);
      await context.close();
    });
  }

  // ---- Scenario 6: 抓取失败状态 ----
  for (const bp of BREAKPOINTS) {
    test(`6-抓取失败状态 [${bp.name}]`, async ({ browser }) => {
      const context = await newEditorContext(browser, bp);
      const page = await context.newPage();
      const consoleErrors = watchConsoleErrors(page);

      // 抓取接口打桩成确定的 500：测「抓取失败的错误提示」，真打无效域名的时长与文案都不可控（同场景 3）。
      await page.route('**/api/fetch-article*', route => route.fulfill({
        status: 500,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ error: '抓取服务暂时不可用（E2E 测试桩）' }),
      }));

      await openEditor(page);
      // 公众号形状的链接（别的域名会被当成正文排版，不走抓取）。
      await submitLink(page, 'https://mp.weixin.qq.com/s/e2e-fetch-error');

      const error = page.getByRole('alert');
      await expect(error, '抓取失败后要显示错误信息').toBeVisible({ timeout: 15000 });

      const result = await captureAndCheck(page, '6-fetch-error', bp);
      result.errorText = await error.textContent();
      noteConsoleErrors(result, consoleErrors);
      console.log(`[${bp.name}] Scenario 6 完成: error="${result.errorText}", ${result.issues.length} 个问题`);
      await context.close();
    });
  }

  // ---- Scenario 7: 规则后台视图 ----
  // 原来用的是没有规则后台权限的账号，入口看不见就整段跳过；现在用规则管理员从头像菜单点进去。
  for (const bp of BREAKPOINTS) {
    test(`7-规则后台视图 [${bp.name}]`, async ({ browser }) => {
      const context = await browser.newContext({ viewport: { width: bp.width, height: bp.height } });
      await loginAsRuleAdmin(context);
      const page = await context.newPage();
      const consoleErrors = watchConsoleErrors(page);

      await openEditor(page);
      await openAdminSection(page, '排版规则');
      await expect(page).toHaveURL(/\/admin\/rules/);
      await expect(page.getByRole('textbox', { name: '规则名称' })).toBeVisible();
      await expect(page.getByLabel('排版样张')).toBeVisible();

      // 只截可见视口：后台页头固定在上面，整页拼接截图会把它随机放进不同的拼接片。
      const result = await captureAndCheck(page, '7-rule-admin', bp, { fullPage: false });
      noteConsoleErrors(result, consoleErrors);
      console.log(`[${bp.name}] Scenario 7 完成: ${result.issues.length} 个问题`);
      await context.close();
    });
  }

  // ---- Scenario 8: FoodTalks 编辑页（网站渠道）空状态 ----
  for (const bp of BREAKPOINTS) {
    test(`8-网站渠道视图 [${bp.name}]`, async ({ browser }) => {
      const context = await newEditorContext(browser, bp);
      const page = await context.newPage();
      const consoleErrors = watchConsoleErrors(page);

      // 写错的 /ft/<账号> 落到网站默认账号（红线 21），地址栏改成它。
      await openEditor(page, '/ft/default');
      await expect(page).toHaveURL(`${BASE}/ft/ft-default`);
      // 旧页面的渠道 tab 已随两层切换器删掉（红线 2）：认左栏第一行的账号是网站账号。
      await expect(currentAccount(page, SITE_ACCOUNT_NAME), '左栏第一行是网站账号').toBeVisible();
      await expect(page.getByRole('region', { name: '文章顶部信息' }), '未排版空态不展示文章顶部信息干扰导入').toHaveCount(0);
      await expect(page.getByRole('button', { name: /排版设置/ }), '未排版空态不展示排版设置').toHaveCount(0);
      await expect(page.getByRole('button', { name: /文章底部拖尾/ }), '未排版空态不展示文章底部拖尾').toHaveCount(0);
      if (bp.name === 'mobile-390') {
        await expect(mobileEmptyPrompt(page)).toBeVisible();
        await expect(emptyState(page)).toBeHidden();
      } else {
        await expect(emptyState(page)).toBeVisible();
      }
      await expect(copyButton(page), '还没有文章时不显示复制键').toHaveCount(0);
      await expect(moreCopyButton(page), '无发稿权限的网站编辑页不再展示多余下拉键').toHaveCount(0);

      const result = await captureAndCheck(page, '8-site-channel', bp);
      noteConsoleErrors(result, consoleErrors);
      console.log(`[${bp.name}] Scenario 8 完成: ${result.issues.length} 个问题`);
      await context.close();
    });
  }

  // ---- Scenario 9: 更多文章编辑必须实时反映到右侧预览 ----
  test('9-更多文章链接抓取后实时更新预览', async ({ browser }) => {
    const context = await newEditorContext(browser);
    const page = await context.newPage();
    const nextURL = 'https://mp.weixin.qq.com/s/e2e-live-preview';
    const nextCover = 'https://example.com/e2e-live-preview.png';
    const tinyPNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xw4AAAAASUVORK5CYII=',
      'base64',
    );

    // 抓取元数据与远程封面都走确定的桩：这里只验「左边抓到后右边立刻换卡」，不把微信限流或图片跨域混进来。
    await page.route('**/api/fetch-article-meta', route => route.fulfill({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({
        source_url: nextURL,
        title: '新增文章必须实时出现在右侧预览',
        cover_url: nextCover,
        image_urls: [nextCover],
      }),
    }));
    await page.route('**/api/image-proxy?**', route => route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: tinyPNG,
    }));

    await openEditor(page);
    await uploadSample(page);

    const urlInputs = page.getByRole('textbox', { name: '粘贴公众号链接自动抓取' });
    await expect(urlInputs).toHaveCount(3);
    const oldThirdLink = previewBody(page).locator('a[href*="2652906407"]');
    await expect(oldThirdLink).toHaveCount(1);
    const oldPreviewSrc = await oldThirdLink.locator('img').getAttribute('src');

    await urlInputs.nth(2).fill(nextURL);
    // 第 3 篇那张卡：同时含「第 3 篇」和链接框的最里层那块。
    const thirdCard = page.locator('div')
      .filter({ has: page.getByText('第 3 篇', { exact: true }) })
      .filter({ has: urlInputs })
      .last();
    await expect(thirdCard.getByText('已抓取', { exact: true })).toBeVisible({ timeout: 20000 });

    const nextLink = previewBody(page).locator(`a[href="${nextURL}"]`);
    await expect(nextLink).toHaveCount(1);
    const nextPreviewSrc = await nextLink.locator('img').getAttribute('src');
    expect(nextPreviewSrc).toMatch(/^data:image\/png;base64,/);
    expect(nextPreviewSrc).not.toBe(oldPreviewSrc);
    await expect.poll(() => page.evaluate(() => (
      JSON.parse(localStorage.getItem('more_articles_v1::fbif') || '[]')[2]?.title
    )), { message: '抓到的那篇要记进本机，刷新后还在' }).toBe('新增文章必须实时出现在右侧预览');

    await context.close();
  });

  // ---- Scenario 10: 浏览器拒绝两种剪贴板写法时必须明确失败 ----
  test('10-剪贴板权限失败不得显示复制成功', async ({ browser }) => {
    const context = await newEditorContext(browser);
    const page = await context.newPage();

    await openEditor(page);
    await uploadSample(page);

    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: async () => { throw new DOMException('clipboard denied', 'NotAllowedError'); },
        },
      });
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: () => false,
      });
    });

    await copyButton(page).click();
    await expect(copyButton(page)).toHaveText('复制失败');
    await expect(page.getByRole('link', { name: '公众号后台' }), '没复制成功就不给去后台粘贴的入口').toHaveCount(0);

    await context.close();
  });

  // ---- Scenario 11: 1440px 桌面在浏览器 125%/150% 缩放后的 CSS viewport ----
  for (const zoom of [125, 150]) {
    test(`11-浏览器缩放 ${zoom}% 无水平溢出`, async ({ browser }) => {
      const scale = zoom / 100;
      const bp = {
        name: `desktop-zoom-${zoom}`,
        width: Math.floor(1440 / scale),
        height: Math.floor(900 / scale),
      };
      const context = await newEditorContext(browser, bp);
      const page = await context.newPage();

      await openEditor(page);
      await uploadSample(page);

      await expect(importBox(page)).toBeVisible();
      await expect(copyButton(page)).toBeVisible();
      const result = await captureAndCheck(page, `11-browser-zoom-${zoom}`, bp);
      expect(result.issues).toEqual([]);

      await context.close();
    });
  }

  // ---- Scenario 12: 规则 API 弱网期间输出保持 fail-closed，响应后自动解锁 ----
  // 规则没经服务端确认（取中、失败、只有本机缓存）时复制键锁住，导入框照常能用；快捷键也绕不过去（红线 26）。
  test('12-规则 API 延迟期间不放行复制，取回后恢复', async ({ browser }) => {
    const context = await newEditorContext(browser, { clipboard: true });
    const page = await context.newPage();
    const TEXT = '规则还没取回来时粘进来的一段正文。';
    const hold = await holdRuleRequest(page);

    await page.goto(BASE + '/mp/fbif', { waitUntil: 'domcontentloaded' });
    await hold.seen;
    const ruleResponse = page.waitForResponse(response => response.url().includes('/api/rules/active'));
    try {
      await pasteIntoImportBox(page, TEXT);
      await expect(previewBody(page)).toContainText(TEXT, { timeout: 15000 });
      await expect(copyButton(page), '规则没确认前复制键不能点').toBeDisabled();

      await page.evaluate(() => navigator.clipboard.writeText('复制前的剪贴板'));
      await importBox(page).blur();
      await page.keyboard.press('ControlOrMeta+Enter');
      await expect(copyButton(page), '按快捷键复制也被规则门拦下').toHaveText('规则未就绪');
      expect(await readClipboardText(page), '规则没确认不得写剪贴板').toBe('复制前的剪贴板');
      await expect(page.getByRole('link', { name: '公众号后台' })).toHaveCount(0);
    } finally {
      hold.release();
    }
    await ruleResponse;

    await expect(copyButton(page), '规则取回后复制键能点').toBeEnabled({ timeout: 15000 });
    await copyButton(page).click();
    await expect(copyButton(page)).toHaveText('已复制', { timeout: 15000 });
    expect(await readClipboardText(page)).toContain(TEXT);

    await context.close();
  });

/** 造一份自带嵌入 PNG 图片字节的轻量化 Word（用于网站图片转存失败拦截与重试恢复双态回归）。 */
async function buildEmbeddedImageDocx({ text, imageCount = 2 }) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Default Extension="png" ContentType="image/png"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`);
  const ids = Array.from({ length: imageCount }, (_, index) => index + 1);
  // 两张图给不同注释尾部字节，确保每张图对应独立的 base64 任务和转存地址。
  for (const i of ids) {
    zip.file(`word/media/image${i}.png`, Buffer.concat([TINY_PNG, Buffer.from(`e2e-img-${i}`)]));
  }
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      ${ids.map(i => `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i}.png"/>`).join('')}
    </Relationships>`);
  const image = i => `
    <w:p><w:r><w:drawing><wp:inline>
      <wp:extent cx="5486400" cy="3086100"/>
      <a:graphic><a:graphicData>
        <pic:pic><pic:blipFill><a:blip r:embed="rId${i}"/></pic:blipFill></pic:pic>
      </a:graphicData></a:graphic>
    </wp:inline></w:drawing></w:r></w:p>
    <w:p><w:r><w:t>图片来源：合成图注${i}</w:t></w:r></w:p>`;
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <w:document
      xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
      xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <w:body>
        <w:p><w:r><w:t>作者：E2E 编辑</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>一、网站转存门禁校验</w:t></w:r></w:p>
        <w:p><w:r><w:t>${text}</w:t></w:r></w:p>
        ${ids.map(image).join('')}
        <w:sectPr/>
      </w:body>
    </w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

  // ---- Scenario 13: FoodTalks 点「复制正文」把带 CMS 结构的富文本写进剪贴板，并弹带后台入口的提示条 ----
  test('13-网站复制正文写入真实剪贴板并保留 CMS 结构', async ({ browser }) => {
    const context = await newEditorContext(browser, { clipboard: true });
    const page = await context.newPage();

    // E2E 测试环境未配置 WECHAT_UPLOAD_ENDPOINT，本地 /api/oss-upload 的 base64 兜底只回显 data:
    // （给公众号粘贴用）；网站渠道必须把 DOCX 正文图与本地页脚素材转成远程 CDN 地址后才放行复制。
    // 这里按与场景 16 / e2e-rule-admin 同口径挂载离线转存替身，同时校验确实收到了真实 data:image/ 载荷。
    let uploadedBase64Count = 0;
    await page.route('https://static.foodtalks.cn/**', route => route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: TINY_PNG,
    }));
    await page.route(url => url.pathname === '/api/oss-upload', async route => {
      const body = route.request().postDataJSON() || {};
      const results = {};
      (body.urls || []).forEach((u, idx) => {
        results[u] = `https://static.foodtalks.cn/e2e/site-copy-u${idx}.png`;
      });
      for (const [k, raw] of Object.entries(body.base64_images || {})) {
        expect(String(raw), `/api/oss-upload 载荷 ${k} 必须是有效 data:image/`).toMatch(/^data:image\//);
        uploadedBase64Count += 1;
        results[k] = `https://static.foodtalks.cn/e2e/site-copy-b${uploadedBase64Count}.png`;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ results }),
      });
    });

    await openEditor(page, '/ft/ft-default');
    await uploadSample(page);
    await expect(page.locator('.ed-status'), '网站图片后台准备与转存必须完成后再复制').toHaveCount(0, { timeout: 30000 });
    await expect(page.getByRole('button', { name: '重试上传' }), '全部转存成功不应出现重试按钮').toHaveCount(0);
    await page.evaluate(() => navigator.clipboard.writeText('复制前的剪贴板'));

    await expect(moreCopyButton(page), '无发稿权限用户为单颗复制正文主按钮').toHaveCount(0);
    await copyButton(page).click();

    await expect(copyButton(page), '复制正文成功要在复制键上报出来').toHaveText('已复制正文', { timeout: 15000 });
    await expect(page.getByText('已复制正文').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('link', { name: /打开 FoodTalks 后台/ })).toBeVisible({ timeout: 5000 });
    await expect.poll(async () => (await readClipboard(page)).html, { message: '复制正文要写进剪贴板 HTML', timeout: 15000 })
      .toContain('<h2');
    const { html: copied } = await readClipboard(page);
    expect(copied).toContain('<h2');
    expect(copied).toContain('<strong>');
    expect(copied).toContain('<a ');
    expect(copied).toContain('<figure class="image">');
    expect(copied).toMatch(/<img\b[^>]*class="mc-img"/);
    expect(copied).toContain('<figcaption>');
    expect(copied).not.toMatch(/<script\b/i);
    expect(uploadedBase64Count, 'DOCX 正文图与本地页脚素材都须经转存接口托管').toBeGreaterThanOrEqual(2);
    expect(copied, '剪贴板必须使用转存后的远程 CDN 图片地址').toContain('https://static.foodtalks.cn/e2e/site-copy-b');
    expect(copied, '网站剪贴板严禁残留 blob/data/站内素材/微信图床或内部标记').not.toMatch(
      /blob:|data:image\/|\/assets\/|\/api\/doc-cache\/|mmbiz\.qpic\.cn|fbif-site-footer-start|outline-offset/i,
    );

    await context.close();
  });

  // ---- Scenario 13b: 坏图拦截与重试恢复独立对偶用例（验证绝不放行未转存图片，重试后真成功写剪贴板） ----
  test('13b-网站图片转存失败拦截不安全复制且重试成功后放行真剪贴板', async ({ browser }) => {
    const context = await newEditorContext(browser, { clipboard: true });
    const page = await context.newPage();
    let uploadMode = 'echo-data';
    let recoveredSeq = 0;

    await page.route('https://static.foodtalks.cn/**', route => route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: TINY_PNG,
    }));
    await page.route(url => url.pathname === '/api/oss-upload', async route => {
      const body = route.request().postDataJSON() || {};
      const base64Entries = Object.entries(body.base64_images || {});
      if (uploadMode === 'echo-data') {
        // 还原未配置转存服务时返回 HTTP 200 + 原样回显 data: 的不安全响应
        await route.fulfill({
          status: 200,
          contentType: 'application/json; charset=utf-8',
          body: JSON.stringify({ results: Object.fromEntries(base64Entries) }),
        });
        return;
      }
      const results = {};
      for (const [k] of base64Entries) {
        recoveredSeq += 1;
        results[k] = `https://static.foodtalks.cn/e2e/retry-ok-${recoveredSeq}.png`;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify({ results }),
      });
    });

    const docxBuffer = await buildEmbeddedImageDocx({ text: '验证坏图拦截与重试恢复的合成正文。', imageCount: 2 });
    await openEditor(page, '/ft/ft-default');
    await uploadFile(page, { name: 'site-retry-guard.docx', mimeType: DOCX_MIME, buffer: docxBuffer });
    await expectArticleShown(page);

    const retryBtn = page.getByRole('button', { name: '重试上传' });
    await expect(retryBtn, '图片未转存成远程链接时必须亮起重试上传').toBeVisible({ timeout: 20000 });
    await expect.poll(async () => previewBody(page).evaluate(root => (
      [...root.querySelectorAll('img')].filter(img => /255,\s*77,\s*79|#ff4d4f/i.test(img.getAttribute('style') || '')).length
    )), { message: '失败的 DOCX 与本地页脚图应在预览区标红框', timeout: 5000 }).toBeGreaterThanOrEqual(2);

    await page.evaluate(() => navigator.clipboard.writeText('复制前的剪贴板'));
    await copyButton(page).click();
    await expect(copyButton(page), '存在未转存图片时复制键必须报图片需重试').toHaveText('图片需重试', { timeout: 5000 });
    await expect(copyButton(page), '拦截闪屏结束后应复位回复制正文不卡死').toHaveText('复制正文', { timeout: 5000 });
    await expect(page.getByRole('link', { name: /打开 FoodTalks 后台/ }), '拦截复制不得弹假成功后台入口').toHaveCount(0);
    expect(await readClipboardText(page), '存在未转存图片不得污染真实剪贴板').toBe('复制前的剪贴板');

    // 转存服务恢复后点击重试上传：清红框、消重试按钮，再点复制正文真成功写剪贴板
    uploadMode = 'oss-ok';
    await retryBtn.click();
    await expect(retryBtn, '重试上传全部成功后重试按钮应消失').toHaveCount(0, { timeout: 20000 });
    await expect(page.locator('.ed-status')).toHaveCount(0, { timeout: 10000 });
    await expect.poll(async () => previewBody(page).evaluate(root => (
      [...root.querySelectorAll('img')].filter(img => /255,\s*77,\s*79|#ff4d4f|outline-offset/i.test(img.getAttribute('style') || '')).length
    )), { message: '重试成功后预览区不得残留红框', timeout: 5000 }).toBe(0);

    await copyButton(page).click();
    await expect(copyButton(page), '重试成功后复制正文必须成功').toHaveText('已复制正文', { timeout: 15000 });
    await expect(page.getByRole('link', { name: /打开 FoodTalks 后台/ })).toBeVisible({ timeout: 5000 });
    await expect.poll(async () => (await readClipboard(page)).html, { message: '重试后剪贴板必须包含转存后的远程 CDN 图片', timeout: 15000 })
      .toContain('https://static.foodtalks.cn/e2e/retry-ok-');
    const { html: recoveredHtml } = await readClipboard(page);
    expect(recoveredHtml).toContain('验证坏图拦截与重试恢复的合成正文。');
    expect(recoveredHtml).toContain('<figure class="image">');
    expect(recoveredHtml).toContain('<figcaption>');
    expect(recoveredHtml).not.toMatch(/blob:|data:image\/|\/assets\/|\/api\/doc-cache\/|mmbiz\.qpic\.cn|fbif-site-footer-start|outline-offset/i);

    await context.close();
  });

  // ---- Scenario 14: FoodTalks 无发稿权限单颗「复制正文」主按钮在桌面、平板和手机断点保持统一几何 ----
  test('14-网站复制正文单按钮在桌面、平板和手机断点保持统一几何', async ({ browser }) => {
    const desktopHeights = [];
    for (const bp of BREAKPOINTS) {
      const context = await newEditorContext(browser, bp);
      const page = await context.newPage();
      await openEditor(page, '/ft/ft-default');

      await expect(copyButton(page), `[${bp.name}] 空态不显示复制按钮`).toHaveCount(0);
      await importBox(page).fill('一段用于校验按钮几何的正文。');
      await importBox(page).press('ControlOrMeta+Enter');
      await expect(copyButton(page)).toHaveAccessibleName('复制正文', { timeout: 15000 });
      await expect(moreCopyButton(page), `[${bp.name}] 无发稿权限不再显示多余下拉箭头`).toHaveCount(0);
      const primary = await copyButton(page).boundingBox();
      expect(primary.x + primary.width, `[${bp.name}] 复制按钮不出屏`).toBeLessThanOrEqual(bp.width);
      if (bp.name === 'mobile-390') {
        expect(primary.height, '手机端拇指底栏主按钮为 40px 触控大号').toBeGreaterThanOrEqual(38);
        expect(primary.y + primary.height, '手机端复制正文主按钮落在底部拇指区').toBeGreaterThanOrEqual(bp.height - 20);
      } else {
        desktopHeights.push(primary.height);
      }

      await context.close();
    }
    expect(new Set(desktopHeights).size, `桌面与平板同一个高度：${desktopHeights.join(' / ')}`).toBe(1);
  });

  // ---- Scenario 15: FoodTalks 规则没取回时复制正文按钮锁住 ----
  test('15-网站规则加载期间锁定复制正文按钮', async ({ browser }) => {
    const context = await newEditorContext(browser, { width: 768, height: 1024, clipboard: true });
    const page = await context.newPage();
    const TEXT = '规则还没取回来时粘进网站编辑页的一段正文。';
    const hold = await holdRuleRequest(page);

    await page.goto(BASE + '/ft/ft-default', { waitUntil: 'domcontentloaded' });
    await hold.seen;
    const ruleResponse = page.waitForResponse(response => response.url().includes('/api/rules/active'));
    try {
      await pasteIntoImportBox(page, TEXT);
      await expect(previewBody(page)).toContainText(TEXT, { timeout: 15000 });
      await expect(copyButton(page), '规则没确认前复制键不能点').toBeDisabled();
      await expect(moreCopyButton(page)).toHaveCount(0);
    } finally {
      hold.release();
    }
    await ruleResponse;

    await expect(copyButton(page), '规则取回后复制键能点').toBeEnabled({ timeout: 15000 });
    await page.evaluate(() => navigator.clipboard.writeText('复制前的剪贴板'));
    await copyButton(page).click();
    await expect.poll(async () => (await readClipboard(page)).text, { message: '规则取回后能复制正文', timeout: 15000 }).toContain(TEXT);

    await context.close();
  });

  // ---- Scenario 16: 公众号 URL 导入折行小标题合并、标题样式展示与剪贴板复制 ----
  test('16-公众号URL导入折行小标题合并并以标题样式显示与复制', async ({ browser }) => {
    const EXPECTED_HEADINGS = [
      '从邻居家的配方到美国第二大蛋白棒品牌',
      '巧克力巨头的增长焦虑，藏在蛋白质生意里',
      '蛋白棒是门好生意吗？',
    ];
    const SPLIT_FRAGMENTS = [
      '从邻居家的配方到',
      '美国第二大蛋白棒品牌',
      '巧克力巨头的增长焦虑',
      '藏在蛋白质生意里',
    ];
    const BAD_COMMA_HEADING = '从邻居家的配方到，美国第二大蛋白棒品牌';
    const BODY_SAMPLE = '你敢信吗？一根蛋白棒竟然卖出了约200亿的估值。';

    const context = await newEditorContext(browser, { clipboard: true });
    const page = await context.newPage();
    const consoleErrors = watchConsoleErrors(page);

    // 优先走本机真实 Go API（/api/html-to-blocks + 同名 .html.gz）；默认 CI 未配 RENDER_TOKEN 时
    // 复用标题考卷同名 blocks.json（Go TestHeadingExamBlocks 守卫两者逐字节一致）。
    let articlePayload;
    const renderToken = (process.env.RENDER_TOKEN || '').trim();
    if (renderToken) {
      const rawHtml = gunzipSync(fs.readFileSync(RONGZHONG_HTML_GZ)).toString('utf8');
      const parsedResp = await context.request.post(`${BASE}/api/html-to-blocks`, {
        headers: { Authorization: `Bearer ${renderToken}` },
        data: { html: rawHtml },
      });
      expect(parsedResp.ok(), `本地 /api/html-to-blocks 必须返回 200（实际 ${parsedResp.status()}）`).toBe(true);
      articlePayload = { ...(await parsedResp.json()), source: RONGZHONG_ARTICLE_URL };
    } else {
      articlePayload = { ...JSON.parse(fs.readFileSync(RONGZHONG_BLOCKS, 'utf8')), source: RONGZHONG_ARTICLE_URL };
    }

    await page.route(url => url.pathname === '/api/fetch-article', async route => {
      expect(route.request().postDataJSON()?.url).toBe(RONGZHONG_ARTICLE_URL);
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(articlePayload),
      });
    });
    // 拦截微信图床与图片代理，避免 E2E 触发任何公网图片请求。
    await page.route('https://mmbiz.qpic.cn/**', route => route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: TINY_PNG,
    }));
    await page.route('**/api/image-proxy?**', route => route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: TINY_PNG,
    }));

    await openEditor(page, '/mp/fbif');
    await expect(currentAccount(page, ACCOUNT_NAME)).toBeVisible();
    await pasteIntoImportBox(page, RONGZHONG_ARTICLE_URL);

    await expect(page.getByRole('heading', { name: '一根网红蛋白棒卖了200亿' })).toBeVisible({ timeout: 15000 });
    await expectArticleShown(page);

    const preview = await previewBody(page).evaluate((root, bodySample) => {
      const styleOf = el => {
        const cs = getComputedStyle(el);
        return { fontSize: parseFloat(cs.fontSize), fontWeight: cs.fontWeight };
      };
      const headings = [...root.querySelectorAll('span.wx-th')].map(el => ({
        text: (el.textContent || '').trim(),
        ...styleOf(el),
      }));
      const boldBodyTexts = [...root.querySelectorAll('span.wx-t.wx-bold')].map(el => (el.textContent || '').trim());
      const bodyEl = [...root.querySelectorAll('span.wx-t')].find(el => (el.textContent || '').includes(bodySample));
      const sectionTexts = [...root.querySelectorAll('section')].map(el => (el.textContent || '').trim());
      return {
        headings,
        boldBodyTexts,
        bodyFontSize: bodyEl ? styleOf(bodyEl).fontSize : 0,
        sectionTexts,
        fullText: root.innerText || '',
      };
    }, BODY_SAMPLE);

    expect(preview.bodyFontSize, '正文基准字号必须存在').toBeGreaterThan(0);
    expect(preview.fullText, '「到」后不得误插逗号').not.toContain(BAD_COMMA_HEADING);
    expect(
      preview.headings.map(item => item.text).filter(text => EXPECTED_HEADINGS.includes(text)),
      '预览中三处小标题必须按原顺序出现',
    ).toEqual(EXPECTED_HEADINGS);

    for (const heading of EXPECTED_HEADINGS) {
      const matches = preview.headings.filter(item => item.text === heading);
      expect(matches, `预览必须以 .wx-th 渲染合并后的小标题：${heading}`).toHaveLength(1);
      expect(matches[0].fontSize, `小标题字号必须大于正文（${heading}）`).toBeGreaterThan(preview.bodyFontSize);
      expect(
        matches[0].fontWeight === 'bold' || Number(matches[0].fontWeight) >= 700,
        `小标题必须加粗（${heading}）`,
      ).toBe(true);
      expect(preview.boldBodyTexts, `小标题不得退化成普通加粗正文（${heading}）`).not.toContain(heading);
    }
    for (const fragment of SPLIT_FRAGMENTS) {
      expect(preview.sectionTexts, `折行残片不得仍拆成独立段落：${fragment}`).not.toContain(fragment);
      expect(preview.boldBodyTexts, `折行残片不得作为加粗正文残留：${fragment}`).not.toContain(fragment);
    }

    await page.evaluate(() => navigator.clipboard.writeText('复制前的剪贴板'));
    await copyButton(page).click();
    await expect(copyButton(page), '复制必须成功且不缺图').toHaveText('已复制', { timeout: 15000 });
    const copied = await readClipboard(page);

    expect(copied.text).not.toContain(BAD_COMMA_HEADING);
    expect(copied.html, '复制层必须完成 CSS 内联，不留裸 wx-th class').not.toContain('class="wx-th"');
    expect(copied.html).not.toContain(BAD_COMMA_HEADING);

    const copiedInspect = await page.evaluate(({ html, bodySample }) => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const spans = [...doc.querySelectorAll('span[textstyle]')].map(el => ({
        text: (el.textContent || '').trim(),
        fontSize: parseFloat(el.style.fontSize || '0'),
        fontWeight: el.style.fontWeight || '',
      }));
      const bodySpan = spans.find(s => s.text.includes(bodySample));
      const sectionTexts = [...doc.querySelectorAll('section')].map(el => (el.textContent || '').trim());
      return {
        spans,
        bodyFontSize: bodySpan ? bodySpan.fontSize : 0,
        sectionTexts,
      };
    }, { html: copied.html, bodySample: BODY_SAMPLE });

    expect(copiedInspect.bodyFontSize, '复制 HTML 正文字号必须已内联').toBeGreaterThan(0);
    expect(
      copiedInspect.spans.map(s => s.text).filter(text => EXPECTED_HEADINGS.includes(text)),
      '复制 HTML 中三处小标题必须按原顺序出现',
    ).toEqual(EXPECTED_HEADINGS);
    for (const heading of EXPECTED_HEADINGS) {
      expect(copied.text).toContain(heading);
      const matches = copiedInspect.spans.filter(s => s.text === heading);
      expect(matches, `复制 HTML 必须保留完整小标题节点：${heading}`).toHaveLength(1);
      expect(matches[0].fontSize, `复制 HTML 小标题字号必须大于正文（${heading}）`).toBeGreaterThan(copiedInspect.bodyFontSize);
      expect(
        matches[0].fontWeight === 'bold' || Number(matches[0].fontWeight) >= 700,
        `复制 HTML 小标题必须保留加粗（${heading}）`,
      ).toBe(true);
    }
    for (const fragment of SPLIT_FRAGMENTS) {
      expect(copiedInspect.sectionTexts, `复制 HTML 不得残留折行拆段：${fragment}`).not.toContain(fragment);
    }

    // 同一篇在 FoodTalks 网站编辑页：只保留导读 + 3 处真实小标题，文末 END 后 3 段推广粗体保留在正文且不升 h2。
    const TAIL_PROMOS = ['融中第16届中国资本年会', '暨第5届创新企业峰会', '火热筹备中~~'];
    const SITE_HEADINGS = ['导读', ...EXPECTED_HEADINGS];
    await page.route('https://static.foodtalks.cn/**', route => route.fulfill({
      status: 200,
      contentType: 'image/png',
      body: TINY_PNG,
    }));
    await page.route(url => url.pathname === '/api/oss-upload', async route => {
      const body = route.request().postDataJSON() || {};
      const results = {};
      (body.urls || []).forEach((u, idx) => { results[u] = `https://static.foodtalks.cn/e2e/rongzhong-u${idx}.png`; });
      Object.keys(body.base64_images || {}).forEach((k, idx) => { results[k] = `https://static.foodtalks.cn/e2e/rongzhong-b${idx}.png`; });
      await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ results }) });
    });

    await openEditor(page, '/ft/ft-default');
    await expect(currentAccount(page, SITE_ACCOUNT_NAME)).toBeVisible();
    await pasteIntoImportBox(page, RONGZHONG_ARTICLE_URL);
    await expect(page.getByRole('heading', { name: '一根网红蛋白棒卖了200亿' })).toBeVisible({ timeout: 15000 });
    await expectArticleShown(page);

    const inspectSiteDom = root => ({
      headings: [...root.querySelectorAll('h2, h3')].map(el => (el.textContent || '').trim()),
      boldParagraphs: [...root.querySelectorAll('p strong')].map(el => (el.textContent || '').trim()),
      paragraphs: [...root.querySelectorAll('p')].map(el => (el.textContent || '').trim()),
    });
    const sitePreview = await previewBody(page).evaluate(inspectSiteDom);
    expect(sitePreview.headings, 'FoodTalks 预览只应有导读与三处真实小标题').toEqual(SITE_HEADINGS);
    expect(sitePreview.paragraphs, 'FoodTalks 预览须保留正文结束标志 END').toContain('END');
    for (const promo of TAIL_PROMOS) {
      expect(sitePreview.headings, `FoodTalks 预览不得把 END 后推广升为标题：${promo}`).not.toContain(promo);
      expect(sitePreview.boldParagraphs, `FoodTalks 预览须保留推广在加粗正文：${promo}`).toContain(promo);
    }

    await page.evaluate(() => navigator.clipboard.writeText('复制前的剪贴板'));
    await copyButton(page).click();
    await expect(copyButton(page), 'FoodTalks 复制正文必须成功').toHaveText('已复制正文', { timeout: 15000 });
    const { html: siteCopiedHtml } = await readClipboard(page);
    const siteCopied = await page.evaluate(html => {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      return {
        headings: [...doc.querySelectorAll('h2, h3')].map(el => (el.textContent || '').trim()),
        boldParagraphs: [...doc.querySelectorAll('p strong')].map(el => (el.textContent || '').trim()),
      };
    }, siteCopiedHtml);
    expect(siteCopied.headings, 'FoodTalks 复制 HTML 只应有导读与三处真实小标题').toEqual(SITE_HEADINGS);
    for (const promo of TAIL_PROMOS) {
      expect(siteCopied.headings, `FoodTalks 复制 HTML 不得把 END 后推广升为标题：${promo}`).not.toContain(promo);
      expect(siteCopied.boldParagraphs, `FoodTalks 复制 HTML 须保留推广在加粗正文：${promo}`).toContain(promo);
    }

    expect(consoleErrors, '全流程不得出现浏览器控制台错误').toEqual([]);

    await context.close();
  });

  // ---- Scenario 17: 账号选择器（含图标与文字）和右侧箭头在选中框与下拉项中严格垂直居中（<=1px） ----
  test('17-账号选择器图标、文字与箭头严格垂直居中', async ({ browser }) => {
    const context = await newEditorContext(browser, { width: 1440, height: 900 });
    const page = await context.newPage();

    for (const route of ['/mp/fbif', '/ft/ft-default']) {
      await openEditor(page, route);
      const selector = page.locator('.ed-account-select .lark-select__selector');
      await expect(selector).toBeVisible();

      const triggerMetrics = await selector.evaluate(sel => {
        const sr = sel.getBoundingClientRect();
        const sMid = (sr.top + sr.bottom) / 2;
        const avatar = sel.querySelector('.lark-avatar');
        const arrow = sel.querySelector('.lark-select__selector__arrow .lark-icon');
        const nameEl = sel.querySelector('.ed-account-name');
        const delta = el => {
          const r = el.getBoundingClientRect();
          return +(((r.top + r.bottom) / 2) - sMid).toFixed(2);
        };
        const range = document.createRange();
        range.selectNodeContents(nameEl.firstChild);
        const tr = range.getBoundingClientRect();
        return {
          avatarDelta: delta(avatar),
          arrowDelta: delta(arrow),
          textDelta: +(((tr.top + tr.bottom) / 2) - sMid).toFixed(2),
        };
      });

      expect(Math.abs(triggerMetrics.avatarDelta), `${route} 选中框图标垂直偏差 ${triggerMetrics.avatarDelta}px`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(triggerMetrics.textDelta), `${route} 选中框文字垂直偏差 ${triggerMetrics.textDelta}px`).toBeLessThanOrEqual(1);
      expect(Math.abs(triggerMetrics.arrowDelta), `${route} 选中框箭头垂直偏差 ${triggerMetrics.arrowDelta}px`).toBeLessThanOrEqual(0.5);

      // 打开下拉菜单，校验每一项里的图标和文字也严格居中
      await selector.click();
      const firstItem = page.locator('.lark-select__list__item').first();
      await expect(firstItem).toBeVisible();
      const listMetrics = await page.locator('.lark-select__list__item').evaluateAll(items =>
        items.map(item => {
          const ir = item.getBoundingClientRect();
          const iMid = (ir.top + ir.bottom) / 2;
          const avatar = item.querySelector('.lark-avatar');
          const nameEl = item.querySelector('.ed-account-name');
          const ar = avatar.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(nameEl.firstChild);
          const tr = range.getBoundingClientRect();
          return {
            name: (nameEl.textContent || '').trim(),
            avatarDelta: +(((ar.top + ar.bottom) / 2) - iMid).toFixed(2),
            textDelta: +(((tr.top + tr.bottom) / 2) - iMid).toFixed(2),
          };
        }),
      );
      expect(listMetrics.length).toBeGreaterThan(0);
      for (const row of listMetrics) {
        expect(Math.abs(row.avatarDelta), `${route} 下拉项「${row.name}」图标垂直偏差 ${row.avatarDelta}px`).toBeLessThanOrEqual(1);
        expect(Math.abs(row.textDelta), `${route} 下拉项「${row.name}」文字垂直偏差 ${row.textDelta}px`).toBeLessThanOrEqual(1);
      }
      await page.keyboard.press('Escape');
    }

    await context.close();
  });

  // ---- Scenario 18: 手机端方案 3 拇指单手底栏、底部抽屉与换一篇闭环 ----
  test('18-手机端拇指底栏、底部抽屉与换一篇全流程闭环', async ({ browser }) => {
    const context = await newEditorContext(browser, { width: 390, height: 844 });
    const page = await context.newPage();
    const consoleErrors = watchConsoleErrors(page);

    await openEditor(page, '/ft/ft-default');
    await expect(mobileEmptyPrompt(page)).toBeVisible();
    await expect(copyButton(page)).toHaveCount(0);

    // 底部输入框提交正文，立刻进入全屏审阅 + 拇指底栏
    await importBox(page).fill('这是一段用于手机端方案 3 全流程闭环验收的文章正文。');
    await importBox(page).press('ControlOrMeta+Enter');
    await expect(previewBody(page)).toBeVisible({ timeout: 15000 });
    await expect(copyButton(page)).toHaveAccessibleName('复制正文', { timeout: 15000 });
    await expect(mobileSettingsButton(page)).toBeVisible();

    // 打开底部「信息与设置」抽屉，核对文章顶部信息与反馈入口并收起
    await mobileSettingsButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('region', { name: '文章顶部信息' })).toBeVisible();
    await expect(page.getByRole('button', { name: '问题与建议反馈' })).toBeVisible();
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // 点顶栏「换一篇」回到干净空态底部导入区
    await page.getByRole('button', { name: '换一篇' }).click();
    await expect(mobileEmptyPrompt(page)).toBeVisible();
    await expect(copyButton(page)).toHaveCount(0);
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0);
    expect(consoleErrors).toEqual([]);

    await context.close();
  });
});

test.afterEach(async ({}, testInfo) => {
  const items = TEST_RESULTS.get(testInfo.testId);
  TEST_RESULTS.delete(testInfo.testId);
  if (!items || items.length === 0) return;
  await testInfo.attach(REGRESSION_ATTACHMENT_NAME, {
    body: Buffer.from(JSON.stringify(items), 'utf8'),
    contentType: 'application/json',
  });
});
