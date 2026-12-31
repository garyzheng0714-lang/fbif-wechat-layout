// 刷新和重新打开编辑页时，上次没排完的草稿放不放得回来。规则还在取的那一小段最容易出错：
// 这时旧草稿还没放回来，用户已经能贴新稿、传文件，也可能又点了一次刷新。
import { test, expect } from '@playwright/test';
import { buildImageDocx, copyButton, DOCX_MIME, emptyState, holdRuleRequest, importBox, importPanel, newEditorContext, openEditor, previewBody, uploadFile } from './e2e-editor.mjs';

test.describe.configure({ mode: 'parallel' });

const OLD = '甲稿讲今年新茶饮门店增长放缓，品牌开始重视单店盈利。';
const NEW = '乙稿讲下沉市场的消费者更看重价格，也愿意尝试其他口味。';

async function importText(page, text) {
  await importBox(page).fill(text);
  await importBox(page).press('ControlOrMeta+Enter');
}

const uploadWord = (page, buffer) => uploadFile(page, { name: '新稿.docx', mimeType: DOCX_MIME, buffer });

async function expectArticle(page, text) {
  await expect(previewBody(page)).toContainText(text, { timeout: 15000 });
  await expect(copyButton(page)).toBeEnabled({ timeout: 15000 });
}

// 排好一篇，再刷新页面，停在规则还没取到的那一刻。
async function reopenWaitingForRules(browser, path) {
  const context = await newEditorContext(browser);
  const page = await context.newPage();
  await openEditor(page, path);
  await importText(page, OLD);
  await expectArticle(page, OLD);
  const rules = await holdRuleRequest(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await rules.seen;
  await expect(importBox(page)).toBeVisible({ timeout: 15000 });
  await expect(emptyState(page)).toBeVisible();
  return { context, page, rules };
}

for (const [name, path] of [['公众号', '/mp/fbif'], ['FoodTalks', '/ft/ft-default']]) {
  test(name + '：规则没取到就又刷新一次，草稿还在', async ({ browser }) => {
    const { context, page, rules } = await reopenWaitingForRules(browser, path);
    await page.reload({ waitUntil: 'commit' });
    rules.release();
    await expectArticle(page, OLD);
    await context.close();
  });

  for (const [how, bring] of [
    ['贴', page => importText(page, NEW)],
    ['传', async page => uploadWord(page, await buildImageDocx({ text: NEW, imageCount: 0 }))],
  ]) {
    test(name + '：等规则时' + how + '了新稿，旧草稿不盖上来', async ({ browser }) => {
      const { context, page, rules } = await reopenWaitingForRules(browser, path);
      await bring(page);
      rules.release();
      await expectArticle(page, NEW);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expectArticle(page, NEW);
      await context.close();
    });
  }

  test(name + '：等规则时传的文件打不开，说清原因，旧草稿放回来', async ({ browser }) => {
    const { context, page, rules } = await reopenWaitingForRules(browser, path);
    await uploadWord(page, Buffer.from('不是 Word'));
    rules.release();
    await expectArticle(page, OLD);
    await expect(importPanel(page).getByText(/^排版失败/)).toBeVisible();
    await context.close();
  });
}
