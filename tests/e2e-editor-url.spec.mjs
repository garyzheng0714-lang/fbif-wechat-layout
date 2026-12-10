import { test, expect } from '@playwright/test';
import { BASE, importBox, newEditorContext, openEditor } from './e2e-editor.mjs';

test('公众号和网站入口地址栏不带构建号，旧收藏打开后也会清掉', async ({ browser }) => {
  const context = await newEditorContext(browser);
  const page = await context.newPage();

  await openEditor(page, '/mp/fbif');
  expect(page.url()).toBe(`${BASE}/mp/fbif`);
  expect(new URL(page.url()).searchParams.has('v')).toBe(false);

  await openEditor(page, '/mp/fbif?v=bff485e863bfd353b13359b04e17e77db0cd5ed3');
  await expect(page).toHaveURL(`${BASE}/mp/fbif`);
  await expect(importBox(page)).toBeVisible();

  await openEditor(page, '/ft/ft-default?v=oldbuild');
  await expect(page).toHaveURL(`${BASE}/ft/ft-default`);
  await expect(importBox(page)).toBeVisible();
  await context.close();
});

// FoodTalks 编辑页认得出来：左栏有「文章顶部信息」（旧页面是那张卡里的标题框 #siteArticleTitleInput）。
test('公众号入口打开网站账号，跳到网站排版页', async ({ browser }) => {
  const context = await newEditorContext(browser);
  const page = await context.newPage();
  const siteMeta = page.getByRole('region', { name: '文章顶部信息' });

  await openEditor(page, '/mp/ft-default');
  await expect(page).toHaveURL(`${BASE}/ft/ft-default`);
  await expect(siteMeta).toBeVisible();

  await openEditor(page, '/mp?account=ft-series');
  await expect(page).toHaveURL(`${BASE}/ft/ft-series`);
  await expect(siteMeta).toBeVisible();
  await context.close();
});
