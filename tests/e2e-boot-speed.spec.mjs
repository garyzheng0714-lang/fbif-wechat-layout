// 2026-12-10 线上打开编辑器左栏要转好一会儿圈：排版内核的文件一层取完才知道下一层要什么，
// 线上每一趟都要过登录入口（约 0.15 秒一个来回），二十来层排队叠出好几秒，本机测不出来。
// 这里把每个请求都拖慢到线上那样：开机时内核和预览样式一次全取上（frontend/src/lib/kernel.ts preloadKernel）就过，
// 退回一层层排队就挂。
import { test, expect } from '@playwright/test';
import { BASE, importBox, newEditorContext } from './e2e-editor.mjs';

const GATEWAY_MS = 150;
const READY_WITHIN_MS = 2000;

test('线上那样每个请求慢 0.15 秒，打开编辑器不转圈、很快能用', async ({ browser }) => {
  const context = await newEditorContext(browser);
  const page = await context.newPage();
  await page.route(/./, async route => {
    await new Promise(resolve => setTimeout(resolve, GATEWAY_MS));
    await route.continue();
  });
  // 在页面里记：导入框哪一刻出来的（从开始打开算）、左栏有没有出过转圈。
  await page.addInitScript(() => {
    const seen = { importBoxAt: 0, spinner: false };
    window.__bootSeen = seen;
    new MutationObserver(() => {
      if (document.querySelector('.ed-aside-status')) seen.spinner = true;
      if (!seen.importBoxAt && document.querySelector('[aria-label="导入内容"]')) seen.importBoxAt = Math.round(performance.now());
    }).observe(document, { childList: true, subtree: true });
  });

  await page.goto(`${BASE}/mp/fbif`, { waitUntil: 'commit' });
  await expect(importBox(page)).toBeVisible({ timeout: 20000 });
  const seen = await page.evaluate(() => window.__bootSeen);
  console.log(`编辑器 ${seen.importBoxAt} 毫秒能用`);
  expect(seen.spinner, '打开时左栏不该转圈').toBe(false);
  expect(seen.importBoxAt, `编辑器 ${seen.importBoxAt} 毫秒才能用，内核又在一层层排队`).toBeLessThan(READY_WITHIN_MS);
  await context.close();
});
