// 网站编辑器的 AI 校对，走真浏览器。配图加载、光标和失焦都由浏览器自己触发，
// 模拟环境里这些事件不会发生，曾经出现过单测全过、线上点「改正」没反应的情况。
import path from 'path';
import { test, expect } from '@playwright/test';
import {
  DOCX_MIME, TINY_PNG, buildImageDocx, importBox, importProgress, newEditorContext, openEditor, previewBody, uploadFile,
} from './e2e-editor.mjs';

const DOCX = path.resolve('tests/fixtures/tea-pyramid.docx');

const plain = html => html
  .replace(/<br[^>]*>|<\/(p|h\d|li|td|section|div|figcaption)>/gi, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&nbsp;/g, ' ')
  .replace(/&amp;/g, '&');

// 从正文挑三段，各取一个全文只出现一次的两字词当错字。
function pickFixes(html) {
  const text = plain(html);
  const fixes = [];
  for (const line of text.split('\n').map(s => s.trim())) {
    if (fixes.length === 3) break;
    if (!/^[一-龥，。、：；“”0-9A-Za-z %（）-]{18,}$/.test(line)) continue;
    for (let i = 4; i < Math.min(line.length - 6, 24); i++) {
      const wrong = line.slice(i, i + 2);
      const evidence = line.slice(i - 4, i + 8);
      if (!/^[一-龥]{2}$/.test(wrong) || text.split(wrong).length !== 2 || text.split(evidence).length !== 2) continue;
      fixes.push({ wrong, correct: `${wrong[0]}〇${fixes.length}`, evidence });
      break;
    }
  }
  return fixes;
}

// 网站编辑器：账号给足发稿权限（没有就不能在预览里直接改字），图床和上传打桩。image 控制每张图什么时候返回。
async function openSite(browser, { image = async () => {} } = {}) {
  const context = await newEditorContext(browser);
  const page = await context.newPage();
  await page.route('**/api/auth/me', async route => {
    const res = await route.fetch();
    const body = await res.json();
    Object.assign(body.user, { auth_mode: 'feishu', feishu: 'ok' });
    Object.assign(body.user.capabilities, { foodtalks_publish: true, feishu_documents: true });
    await route.fulfill({ response: res, body: JSON.stringify(body) });
  });
  await page.route('https://static.foodtalks.cn/**', async route => {
    await image();
    await route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG });
  });
  await page.route(url => url.pathname === '/api/oss-upload', async route => {
    const { urls = [], base64_images: local = {} } = route.request().postDataJSON() || {};
    const results = Object.fromEntries([...urls, ...Object.keys(local)].map((key, i) => [key, `https://static.foodtalks.cn/e2e/${i}.png`]));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results }) });
  });
  const text = () => previewBody(page).evaluate(el => el.innerText.replace(/\s+/g, ' ').trim());
  return { context, page, text };
}

async function openChecked(browser, importArticle = page => uploadFile(page, DOCX)) {
  const { context, page, text } = await openSite(browser);
  const check = { fixes: [] };
  await page.route(url => url.pathname === '/api/article-check', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: '{"enabled":true}' });
    const req = route.request().postDataJSON();
    if (!check.fixes.length) check.fixes = pickFixes(req.site_html || req.text || '');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'done', fixes: check.fixes, issues: [], notes: [] }) });
  });
  await openEditor(page, '/ft/ft-default');
  await importArticle(page);
  await expect(importProgress(page)).toBeHidden({ timeout: 30000 });
  const card = page.getByRole('region', { name: 'AI 校对' });
  const button = name => card.getByRole('button', { name, exact: true });
  await expect(button('改正')).toHaveCount(3, { timeout: 30000 });
  // 等到配图都加载完再点，和编辑实际操作时的状态一致。
  await expect.poll(() => previewBody(page).evaluate(el => Array.from(el.querySelectorAll('img')).filter(img => !img.complete || img.classList.contains('wx-img-loading')).length), { timeout: 30000 }).toBe(0);
  return { context, page, card, button, text, fixes: check.fixes };
}

const apply = (text, fixes) => fixes.reduce((out, fix) => out.replace(fix.wrong, fix.correct), text);

// 点进这一段，在段尾打字，再点别处退出编辑。
async function typeInto(page, card, evidence) {
  await previewBody(page).locator('p', { hasText: evidence }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type('手工补字');
  await card.getByText('AI 校对', { exact: true }).first().click();
  await expect(previewBody(page).locator('.ed-inline-editing')).toHaveCount(0);
}

test('网站校对：配图加载完后，改正、撤销和全部改正都生效', async ({ browser }) => {
  const { context, page, button, text, fixes } = await openChecked(browser);
  const before = await text();
  expect(await previewBody(page).locator('img').count()).toBeGreaterThan(0);

  await button('改正').first().click();
  await expect(button('撤销')).toHaveCount(1);
  expect(await text()).toBe(apply(before, fixes.slice(0, 1)));

  await button('撤销').click();
  await expect(button('改正')).toHaveCount(3);
  expect(await text()).toBe(before);

  await button('全部改正').click();
  await expect(button('撤销')).toHaveCount(3);
  expect(await text()).toBe(apply(before, fixes));
  await context.close();
});

test('网站校对：手改过正文后再改正另一处，手改的字还在，逐步撤销能回到原稿', async ({ browser }) => {
  const { context, page, card, button, text, fixes } = await openChecked(browser);
  const before = await text();
  await button('改正').first().click();
  await expect(button('撤销')).toHaveCount(1);

  await typeInto(page, card, fixes[2].evidence);
  const edited = await text();
  expect(edited).toContain('手工补字');
  expect(edited).toContain(fixes[0].correct);

  await button('改正').first().click();
  await expect(button('撤销')).toHaveCount(2);
  expect(await text()).toBe(apply(edited, [fixes[1]]));

  for (const label of [1, 0]) {
    await button('撤销').nth(label).click();
    await expect(button('撤销')).toHaveCount(label);
  }
  const manual = await text();
  expect(manual).toContain('手工补字');
  expect(manual.replace('手工补字', '')).toBe(before);

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(text).toBe(before);
  await context.close();
});

const PARAGRAPHS = [
  '第一段说明今年新茶饮门店增长放缓，品牌开始重视单店盈利。',
  '第二段介绍下沉市场的消费者更看重价格，也愿意尝试其他口味。',
  '第三段提到供应链投入仍在加大，冷链和原料基地同步扩建之中。',
];

const wordFile = imageCount => buildImageDocx({ text: PARAGRAPHS, imageCount, imageUrl: i => `/api/doc-cache/site-proof/image${i}.png` });
const serveCachedImages = page => page.route('**/api/doc-cache/site-proof/**', route => route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG }));

// 飞书上游由服务端调用，本地没有凭据，这里打桩本工具自己的导出作业接口。
async function importFromFeishu(page, imageCount) {
  const body = await wordFile(imageCount);
  const job = '/api/feishu/docs/export/jobs/job_proof';
  const state = { job_id: 'job_proof', phase: 'image_map', done: 1, total: 1, status_url: job, result_url: `${job}/result` };
  await serveCachedImages(page);
  await page.route('**/api/feishu/docs/search**', route => route.fulfill({ json: { documents: [{ token: 'dox_proof', type: 'docx', title: '飞书测试文档' }] } }));
  await page.route('**/api/feishu/docs/export/jobs', route => route.fulfill({ status: 202, json: { ...state, state: 'running', version: 1 } }));
  await page.route(`**${job}?**`, route => route.fulfill({ json: { ...state, state: 'completed', version: 2 } }));
  await page.route(`**${job}/result`, route => route.fulfill({ status: 200, contentType: DOCX_MIME, headers: { 'content-disposition': 'attachment; filename="feishu.docx"' }, body }));
  await importBox(page).fill('@飞书测试文档');
  await page.getByRole('listbox', { name: '飞书云文档' }).getByRole('option', { name: '飞书测试文档' }).click({ timeout: 10000 });
}

// 这几种来稿，预览里的图会从站内地址换成图片数据，重排出来的又是另一种写法。
for (const [name, imageCount, importArticle] of [
  ['飞书纯文字稿（页尾有站内图）', 0, page => importFromFeishu(page, 0)],
  ['飞书稿带服务器缓存图', 2, page => importFromFeishu(page, 2)],
  ['旧版 Word 转来的稿带服务器缓存图', 2, async page => {
    await serveCachedImages(page);
    await uploadFile(page, { name: '旧稿.docx', mimeType: DOCX_MIME, buffer: await wordFile(2) });
  }],
]) {
  test(`网站校对：${name}，手改一段后改正另一段，撤回手改仍能撤销改正`, async ({ browser }) => {
    const { context, page, card, button, text, fixes } = await openChecked(browser, importArticle);
    const before = await text();
    expect(await previewBody(page).locator('img[src^="data:"]').count(), '配图和页尾图已换成图片数据').toBeGreaterThan(imageCount ? 1 : 0);

    await typeInto(page, card, fixes[1].evidence);
    const edited = await text();
    expect(edited).toContain('手工补字');

    await button('改正').first().click();
    await expect(button('撤销')).toHaveCount(1);
    expect(await text()).toBe(apply(edited, fixes.slice(0, 1)));

    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(text).toBe(apply(before, fixes.slice(0, 1)));

    await button('撤销').click();
    await expect(button('改正')).toHaveCount(3);
    expect(await text()).toBe(before);
    await context.close();
  });
}

// 手改时点进一段，在段尾补字；不点别处，直接去做下一步，和编辑的习惯一样。
async function typeAtEnd(page, paragraph, words) {
  await previewBody(page).locator('p', { hasText: paragraph }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
}

// 排好版以后「排版设置」是折起来的，先展开再选。
async function switchLayout(page, name) {
  await page.getByRole('button', { name: /排版设置/ }).click();
  await page.getByRole('region', { name: '排版设置' }).getByRole('radio', { name, exact: true }).locator('xpath=ancestor::label[1]').click();
}

// 重排要等配图解码。让每一轮等待里都正好有一张没加载完的图加载完（同一张图第几次解码，就是第几轮）。
// 图加载完只去掉它身上的临时标记，当成又改了正文，就会重排两轮都不提交，版式切不过去。
test('网站排版：配图还在加载时手改再切版式，一次切过去，手改的字还在，撤销只撤手改', async ({ browser }) => {
  const loading = [];
  const { context, page } = await openSite(browser, { image: () => new Promise(resolve => loading.push(resolve)) });
  const paragraph = () => previewBody(page).locator('p', { hasText: '有很多文章写过它' }).first().innerText();
  await page.exposeFunction('finishOneImage', () => loading.shift()?.());
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    const rounds = new WeakMap();
    const finished = [];
    const left = () => document.querySelectorAll('#contentArea .wx-img-loading').length;
    HTMLImageElement.prototype.decode = async function () {
      if (window.finishWhileDecoding) {
        const round = rounds.get(this) || 0;
        rounds.set(this, round + 1);
        await (finished[round] ??= (async () => {
          const before = left();
          await window.finishOneImage();
          for (let i = 0; i < 100 && left() === before; i++) await new Promise(resolve => setTimeout(resolve, 10));
          window.imagesFinished = (window.imagesFinished || 0) + (left() < before ? 1 : 0);
        })());
      }
      return decode.call(this);
    };
  });
  await openEditor(page, '/ft/ft-default');
  await uploadFile(page, DOCX);
  await expect(importProgress(page)).toBeHidden({ timeout: 30000 });
  const before = await paragraph();
  await typeAtEnd(page, '有很多文章写过它', '手工补字');
  await expect.poll(paragraph).toBe(`${before}手工补字`);
  expect(await previewBody(page).locator('.wx-img-loading').count(), '切版式时还有图没加载完').toBeGreaterThan(1);

  await page.evaluate(() => { window.finishWhileDecoding = true; });
  await switchLayout(page, '什么是系列');
  await expect(page).toHaveURL(/\/ft\/ft-series/);
  expect(await page.evaluate(() => window.imagesFinished), '等待期间确实有图加载完').toBeGreaterThan(0);
  expect(await paragraph()).toBe(`${before}手工补字`);

  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(paragraph).toBe(before);
  await expect(page).toHaveURL(/\/ft\/ft-series/);
  await context.close();
});
