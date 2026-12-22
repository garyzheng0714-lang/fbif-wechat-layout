import { test, expect } from '@playwright/test';
import { BASE, copyButton, currentAccount, importBox, newEditorContext, openEditor } from './e2e-editor.mjs';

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

// FoodTalks 空态编辑页只留账号选择与导入框，不展示文章侧栏和顶栏发送/复制按钮。
test('公众号入口打开网站账号，跳到网站排版页', async ({ browser }) => {
  const context = await newEditorContext(browser);
  const page = await context.newPage();

  await openEditor(page, '/mp/ft-default');
  await expect(page).toHaveURL(`${BASE}/ft/ft-default`);
  await expect(currentAccount(page, 'FoodTalks')).toBeVisible();
  await expect(copyButton(page)).toHaveCount(0);
  await expect(page.getByRole('region', { name: '文章顶部信息' })).toHaveCount(0);

  await openEditor(page, '/mp?account=ft-series');
  await expect(page).toHaveURL(`${BASE}/ft/ft-series`);
  await expect(currentAccount(page, 'FoodTalks')).toBeVisible();
  await expect(copyButton(page)).toHaveCount(0);
  await expect(page.getByRole('region', { name: '文章顶部信息' })).toHaveCount(0);
  await context.close();
});
