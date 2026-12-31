// 刷新和重新打开编辑页时，上次没排完的草稿放不放得回来。规则还在取的那一小段最容易出错：
// 这时旧草稿还没放回来，用户已经能贴新稿、传文件，也可能又点了一次刷新。
import { test, expect } from '@playwright/test';
import {
  buildImageDocx, chooseAccount, copyButton, DOCX_MIME, emptyState, holdRuleRequest, holdWordUnzip, importBox, importPanel, moreCopyButton,
  newEditorContext, openAdminSection, openEditor, previewBody, readClipboard, TINY_PNG, uploadFile,
} from './e2e-editor.mjs';
import { loginAsRuleAdmin } from './e2e-login.mjs';

test.describe.configure({ mode: 'parallel' });

const OLD = '甲稿讲今年新茶饮门店增长放缓，品牌开始重视单店盈利。';
const NEW = '乙稿讲下沉市场的消费者更看重价格，也愿意尝试其他口味。';
const EDITED = '编辑手工补的一句。';
const TITLE = '编辑起的标题';
const SUMMARY = '编辑写的摘要。';
const MP = { name: 'FBIF食品饮料创新', path: '/mp/fbif' };
const FT = { name: 'FoodTalks', path: '/ft/ft-default' };
const NOTICE = '不代表FoodTalks立场';
const failure = page => page.getByText(/^排版失败/);

async function importText(page, text) {
  await importBox(page).fill(text);
  await importBox(page).press('ControlOrMeta+Enter');
}

const uploadWord = (page, buffer) => uploadFile(page, { name: '新稿.docx', mimeType: DOCX_MIME, buffer });
const newWord = () => buildImageDocx({ text: NEW, imageCount: 0 });
const badWord = Buffer.from('不是 Word');

async function expectArticle(page, text) {
  await expect(previewBody(page)).toContainText(text, { timeout: 15000 });
  await expect(copyButton(page).or(moreCopyButton(page))).toBeEnabled({ timeout: 15000 });
}

async function openWithArticle(browser, path, text = OLD, login = async () => {}) {
  const context = await newEditorContext(browser);
  const page = await context.newPage();
  await login(page);
  await openEditor(page, path);
  await importText(page, text);
  await expectArticle(page, OLD);
  return { context, page };
}

/** 刷新页面，停在规则还没取到的那一刻。 */
async function reloadWaitingForRules(page) {
  const rules = await holdRuleRequest(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await rules.seen;
  await expect(importBox(page)).toBeVisible({ timeout: 15000 });
  await expect(emptyState(page)).toBeVisible();
  return rules;
}

async function changeChannel(page, { name, path }) {
  await chooseAccount(page, name);
  await expect(page).toHaveURL(new RegExp(path + '$'));
}

for (const [name, here, other] of [['公众号', MP, FT], ['FoodTalks', FT, MP]]) {
  test(name + '：规则没取到就又刷新一次，草稿还在', async ({ browser }) => {
    const { context, page } = await openWithArticle(browser, here.path);
    const rules = await reloadWaitingForRules(page);
    await page.reload({ waitUntil: 'commit' });
    rules.release();
    await expectArticle(page, OLD);
    await context.close();
  });

  for (const [how, bring] of [
    ['贴', page => importText(page, NEW)],
    ['传', async page => uploadWord(page, await newWord())],
  ]) {
    test(name + '：等规则时' + how + '了新稿，旧草稿不盖上来', async ({ browser }) => {
      const { context, page } = await openWithArticle(browser, here.path);
      const rules = await reloadWaitingForRules(page);
      await bring(page);
      rules.release();
      await expectArticle(page, NEW);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expectArticle(page, NEW);
      await context.close();
    });
  }

  test(name + '：等规则时传的文件打不开，说清原因，旧草稿放回来', async ({ browser }) => {
    const { context, page } = await openWithArticle(browser, here.path);
    const rules = await reloadWaitingForRules(page);
    await uploadWord(page, badWord);
    rules.release();
    await expect(importPanel(page).locator(failure(page))).toBeVisible({ timeout: 15000 });
    await expectArticle(page, OLD);
    await context.close();
  });

  test(name + '：等规则时传的文件打不开，没等出结果就去了规则后台，回来换渠道，旧草稿都在', async ({ browser }) => {
    const { context, page } = await openWithArticle(browser, here.path, OLD, page => loginAsRuleAdmin(page.context()));
    const rules = await reloadWaitingForRules(page);
    const unzip = await holdWordUnzip(page);
    await uploadWord(page, badWord);
    rules.release();
    await unzip.seen;
    await openAdminSection(page, '账号');
    unzip.release();
    await expect(failure(page)).toBeAttached({ timeout: 15000 });
    await page.getByRole('button', { name: '回到排版' }).click();
    await expectArticle(page, OLD);
    await changeChannel(page, other);
    await expectArticle(page, OLD);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectArticle(page, OLD);
    await context.close();
  });
}

/** 有发稿权限的编辑能在 FoodTalks 的预览里直接改正文。 */
async function grantPublish(page) {
  await page.route('**/api/auth/me', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.user.capabilities.foodtalks_publish = true;
    await route.fulfill({ response, json });
  });
}

const info = page => page.getByRole('region', { name: '文章顶部信息' });
const titleBox = page => info(page).getByRole('textbox').first();
const summaryBox = page => info(page).getByPlaceholder('请输入文章摘要');
const inlineEditing = page => previewBody(page).locator('.ed-inline-editing');

const ARTICLE = ['第一段讲原料成本在涨，门店开始算细账。', OLD, '第三段讲供应链还在投入，冷链和基地一起建。'].join('\n\n');

/** 在旧稿第二段后面接着打字，光标还停在里面。 */
async function typeIntoArticle(page) {
  await previewBody(page).locator('p', { hasText: OLD }).first().click();
  await expect(inlineEditing(page)).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.insertText(EDITED);
}

for (const [how, leave] of [
  ['又刷新了一次', page => page.reload({ waitUntil: 'domcontentloaded' })],
  ['换到公众号，又换回来', async (page, unzip) => {
    await changeChannel(page, MP);
    await expectArticle(page, EDITED);
    unzip.release();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expectArticle(page, EDITED);
    await changeChannel(page, FT);
  }],
]) {
  test('FoodTalks：手改过正文、填过标题和摘要，等规则时又传了 Word，没解开就' + how + '，都还在', async ({ browser }) => {
    const { context, page } = await openWithArticle(browser, FT.path, ARTICLE, grantPublish);
    await typeIntoArticle(page);
    await titleBox(page).fill(TITLE);
    await summaryBox(page).fill(SUMMARY);
    await expect(inlineEditing(page)).toHaveCount(0);

    const rules = await reloadWaitingForRules(page);
    const unzip = await holdWordUnzip(page);
    await uploadWord(page, await newWord());
    rules.release();
    await unzip.seen;
    await leave(page, unzip);
    await expectArticle(page, EDITED);
    await expect(titleBox(page)).toHaveValue(TITLE);
    await expect(summaryBox(page)).toHaveValue(SUMMARY);
    await context.close();
  });
}

test('FoodTalks：等规则时传的 Word 还没报错，先关了拖尾，又在旧稿里打字，报错后字还在', async ({ browser }) => {
  const { context, page } = await openWithArticle(browser, FT.path, ARTICLE, grantPublish);
  const rules = await reloadWaitingForRules(page);
  const unzip = await holdWordUnzip(page);
  await uploadWord(page, badWord);
  rules.release();
  await unzip.seen;
  await expectArticle(page, OLD);
  await page.getByRole('button', { name: /文章底部拖尾/ }).first().click();
  await page.getByRole('switch', { name: '本文显示', exact: true }).click();
  await typeIntoArticle(page);
  unzip.release();
  await expect(importPanel(page).locator(failure(page))).toBeVisible({ timeout: 15000 });
  // 关拖尾要重排，等到这时才排，正在改的那段会被换掉。
  await expect(inlineEditing(page)).toHaveCount(0);
  await expectArticle(page, EDITED);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectArticle(page, EDITED);
  await context.close();
});

// 动拖尾要重排，复制用的那份也没了删掉的那段。撤销只放回预览的话，复制出来还是少一段，拖尾也和开关对不上。
test('FoodTalks：删了一段、关了提示声明再撤销，那段回来，提示声明不回来，复制的也一样', async ({ browser }) => {
  const context = await newEditorContext(browser, { clipboard: true });
  const page = await context.newPage();
  await grantPublish(page);
  // 测试环境存不了图，拖尾里的图没存好就不让复制。
  await page.route('https://static.foodtalks.cn/**', route => route.fulfill({ contentType: 'image/png', body: TINY_PNG }));
  await page.route(url => url.pathname === '/api/oss-upload', route => {
    const { urls = [], base64_images = {} } = route.request().postDataJSON();
    const results = Object.fromEntries([...urls, ...Object.keys(base64_images)].map((key, i) => [key, `https://static.foodtalks.cn/e2e/undo${i}.png`]));
    return route.fulfill({ json: { results } });
  });
  await openEditor(page, FT.path);
  await uploadFile(page, { name: '稿.md', mimeType: 'text/markdown', buffer: Buffer.from(ARTICLE) });
  await expectArticle(page, OLD);
  await expect(previewBody(page)).toContainText(NOTICE);

  await previewBody(page).locator('p', { hasText: OLD }).hover();
  await page.getByRole('button', { name: '删除此块' }).click();
  await expect(previewBody(page)).not.toContainText(OLD);
  await page.getByRole('button', { name: /文章底部拖尾/ }).first().click();
  await page.getByRole('switch', { name: '提示声明', exact: true }).click();
  await expect(previewBody(page)).not.toContainText(NOTICE);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(previewBody(page)).toContainText(OLD);
  await expect(previewBody(page)).not.toContainText(NOTICE);

  await expect(page.locator('.ed-status')).toHaveCount(0, { timeout: 15000 });
  await page.evaluate(() => navigator.clipboard.writeText('复制前的剪贴板'));
  await moreCopyButton(page).click();
  await page.getByText('复制正文', { exact: true }).last().click();
  await expect.poll(async () => (await readClipboard(page)).html).toContain(OLD);
  expect((await readClipboard(page)).html).not.toContain(NOTICE);
  await context.close();
});
