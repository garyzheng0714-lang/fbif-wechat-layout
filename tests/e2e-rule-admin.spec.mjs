/**
 * 规则后台端到端覆盖
 *
 * 背景（2026-08-05）：e2e-regression 的「7-规则后台视图」用的是无 rule_admin 角色的
 * 账号，入口不可见时整段直接跳过——后台从未被端到端验证过，规则改动可以在测试全绿的
 * 情况下把后台改坏。这个文件补上真正的覆盖：提权到管理员、打开后台、走完保存链路，
 * 并检查权限门对普通账号仍然关着。
 *
 * 2026-12-10 改成点新后台（frontend/src/admin）：头像菜单里点「规则后台」进去，页头一排页签切各页（/admin/<页>），
 * 不再是编辑器里弹出的对话框。会改规则的几条都换到「FoodTalks什么是系列」上改，
 * 不碰公众号回归截图用的 FBIF食品饮料创新，两边并行跑时截图不受影响。
 *
 * Run: npx playwright test tests/e2e-rule-admin.spec.mjs --reporter=list
 */

import { test, expect } from '@playwright/test';
import { BASE, E2E_USER, avatarButton, chooseAccount, openAdminSection, openEditor, pasteIntoImportBox, previewBody, TINY_PNG, copyButton, readClipboard } from './e2e-editor.mjs';
import { loginAs, loginAsRuleAdmin } from './e2e-login.mjs';

const SANDBOX_ACCOUNT = 'FoodTalks什么是系列';
const SITE_ACCOUNT = '网站默认';
// 管理员不是超级管理员：权限管理那页看不到。测试服务每次从空库起，失败任务那页是空状态。
const ADMIN_SECTIONS = ['账号', '排版规则', '素材库', '发布链路'];
const EMPTY_SECTIONS = [{ label: '失败任务', empty: '没有失败的任务' }];

function collectPageProblems(page, sink) {
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    // 与下方 response 豁免对齐：/api/feishu/chats 对非飞书登录的账号 403 是既定降级路径，
    // 浏览器仍会为它记一条 Failed to load resource 的 console error，不算问题。
    const sourceUrl = (msg.location() && msg.location().url) || '';
    if (sourceUrl.includes('/api/feishu/chats')) return;
    sink.push(`[console] ${msg.text().slice(0, 200)}`);
  });
  page.on('pageerror', error => sink.push(`[pageerror] ${String(error).slice(0, 200)}`));
  page.on('response', response => {
    // 飞书群列表对非飞书登录的账号返回 403 是既定降级路径，界面会提示改用飞书登录。
    if (response.status() >= 400 && !response.url().includes('/api/feishu/chats')) {
      sink.push(`[HTTP ${response.status()}] ${response.request().method()} ${response.url().replace(BASE, '').slice(0, 100)}`);
    }
  });
}

async function adminPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await loginAsRuleAdmin(context);
  const page = await context.newPage();
  const problems = [];
  collectPageProblems(page, problems);
  return { context, page, problems };
}

/** 从编辑器头像菜单进「排版规则」，切到试验用的账号。 */
async function openSandboxRules(page) {
  await openEditor(page);
  await openAdminSection(page, '排版规则');
  await chooseAccount(page, SANDBOX_ACCOUNT);
  await expect(page).toHaveURL(/foodtalks-series/);
}

/** 刷新后台页，等「排版规则」页签选中、规则名称出来。 */
async function reloadRules(page) {
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('tab', { name: '排版规则', exact: true })).toHaveAttribute('aria-selected', 'true', { timeout: 15000 });
  await expect(page.getByRole('textbox', { name: '规则名称' })).toBeVisible();
}

const bodyFontSize = page => page.getByRole('spinbutton', { name: '正文字号' });
const saveAndApply = page => page.getByRole('button', { name: '保存并应用' });
// 样张第一段是正文：字号跟着「正文字号」走。
const sampleFontSize = page => page.getByLabel('排版样张').locator('p').first().evaluate(p => getComputedStyle(p).fontSize);

async function bumpBodyFontSize(page, key) {
  const before = Number(await bodyFontSize(page).inputValue());
  await bodyFontSize(page).focus();
  await page.keyboard.press(key);
  await expect(bodyFontSize(page)).toHaveValue(String(before + (key === 'ArrowUp' ? 1 : -1)));
  return bodyFontSize(page).inputValue();
}

async function saveRules(page) {
  await saveAndApply(page).click();
  await expect(page.getByText(`已保存并应用到「${SANDBOX_ACCOUNT}」`)).toBeVisible({ timeout: 15000 });
  await expect(saveAndApply(page), '存完没有没保存的改动').toBeDisabled();
}

test.describe('规则后台 — 端到端覆盖', () => {
  test('普通账号看不到规则后台入口，后台接口也拒绝', async ({ browser }) => {
    const context = await browser.newContext();
    await loginAs(context, E2E_USER);
    const me = await (await context.request.get(`${BASE}/api/auth/me`)).json();
    expect(me.user?.capabilities?.rule_admin, '普通账号不得有 rule_admin').toBeFalsy();

    const forbidden = await context.request.get(`${BASE}/api/rules/admin/presets`);
    expect(forbidden.status(), '普通账号读后台规则必须被拒').toBeGreaterThanOrEqual(400);

    const page = await context.newPage();
    await openEditor(page);
    // 顶栏不放导航；头像菜单里没有规则后台
    await expect(page.getByRole('navigation', { name: '主导航' })).toHaveCount(0);
    await avatarButton(page).click();
    await expect(page.getByRole('menuitem', { name: '退出登录' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: '规则后台' })).toHaveCount(0);
    await context.close();
  });

  test('管理员打开后台：各页都渲染，无脚本错误', async ({ browser }) => {
    const { context, page, problems } = await adminPage(browser);

    await openEditor(page);
    for (const section of ADMIN_SECTIONS) {
      await openAdminSection(page, section);
      await expect.poll(
        async () => (await page.getByRole('main').innerText()).replace(/\s+/g, '').length,
        { message: `「${section}」页不得是空白` },
      ).toBeGreaterThan(40);
    }
    for (const { label, empty } of EMPTY_SECTIONS) {
      await openAdminSection(page, label);
      await expect(page.getByRole('main').getByText(empty, { exact: true }), `「${label}」页要说清楚是空的`).toBeVisible();
    }
    await expect(page.getByRole('main').getByRole('tab', { name: '账号', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '权限管理' }), '不是超级管理员看不到权限管理').toHaveCount(0);
    // 页头左上角回到排版：编辑页原样还在
    await page.getByRole('button', { name: '回到排版' }).click();
    await expect(page).not.toHaveURL(/\/admin\//);
    await expect(page.getByRole('heading', { name: '规则后台' })).toHaveCount(0);
    expect(problems, `后台不得有脚本错误或失败请求：${problems.join(' | ')}`).toEqual([]);
    await context.close();
  });

  test('保存链路：改参数 → 样张更新 → 保存并应用 → 刷新仍是新值', async ({ browser }) => {
    const { context, page, problems } = await adminPage(browser);
    await openSandboxRules(page);

    const sampleBefore = await sampleFontSize(page);
    const after = await bumpBodyFontSize(page, 'ArrowUp');
    await expect.poll(() => sampleFontSize(page), { message: '样张必须跟着参数即时更新' }).toBe(`${after}px`);
    expect(`${after}px`).not.toBe(sampleBefore);
    await expect(page.getByText('1 处没保存')).toBeVisible();

    await saveRules(page);

    await reloadRules(page);
    await expect(bodyFontSize(page), '保存后的值必须持久化').toHaveValue(after);

    // 复原，避免给后续用例留下改过的基线。
    await bumpBodyFontSize(page, 'ArrowDown');
    await saveRules(page);
    expect(problems, `保存链路不得有脚本错误或失败请求：${problems.join(' | ')}`).toEqual([]);
    await context.close();
  });

  test('复制为新规则：生成可区分的新规则并持久化', async ({ browser }) => {
    const { context, page } = await adminPage(browser);
    await openSandboxRules(page);
    const listPresets = async () => (await (await context.request.get(`${BASE}/api/rules/admin/presets`)).json()).presets;

    const original = await page.getByRole('textbox', { name: '规则名称' }).inputValue();
    const before = await listPresets();
    await page.getByRole('button', { name: '复制为新规则' }).click();
    await expect(page.getByText(`已复制为新规则，并应用到「${SANDBOX_ACCOUNT}」`)).toBeVisible({ timeout: 15000 });

    const copied = await page.getByRole('textbox', { name: '规则名称' }).inputValue();
    // 名称必须能和原规则区分开：下拉里两条一模一样的名字，用户无从判断在编辑哪条。
    expect(copied, '复制出的规则不得与原规则同名').not.toBe(original);
    const after = await listPresets();
    expect(after.length, '复制必须新增一条规则').toBe(before.length + 1);
    expect(after.filter(preset => preset.name === copied), `复制出的规则名「${copied}」只能有一条`).toHaveLength(1);

    await reloadRules(page);
    await expect(page.getByRole('textbox', { name: '规则名称' }), '复制结果必须持久化并应用在这个账号上').toHaveValue(copied);
    await context.close();
  });

  // 旧后台是 FoodTalks 编辑页里弹出的对话框，打开就落在当前网站账号上；新后台是独立的几页，
  // 进去默认是账号列表第一个（不认得从哪个编辑页来），这里改测：从 FoodTalks 编辑页进得去、切到网站账号看到的是网站规则。
  test('转载识别从试排、保存、刷新到手动导入使用同一份规则，提醒不进文章', async ({ browser }) => {
    const { context, page, problems } = await adminPage(browser);
    await openEditor(page, '/ft/ft-default');
    await openAdminSection(page, '排版规则');
    await chooseAccount(page, SITE_ACCOUNT);
    const tab = page.getByText('转载识别', { exact: true });
    await tab.click();
    const field = page.getByRole('textbox', { name: '关注或加入的对象' });
    const before = await field.inputValue();
    await expect(page.getByText('暂无排版提醒')).toBeVisible();
    const input = ['开头。', '正文。', '欢迎加入品鉴小组！', '原文作者：小林'];
    await page.getByRole('textbox', { name: '转载试排原文' }).fill(input.join('\n'));
    const sample = page.getByLabel('识别后保留的文字');
    await expect(sample).toContainText('欢迎加入品鉴小组');
    await field.fill(before + '\n品鉴小组');
    await expect(sample).not.toContainText('欢迎加入品鉴小组');
    await expect(sample).toContainText('作者：小林');
    await saveAndApply(page).click();
    await expect(saveAndApply(page)).toBeDisabled();
    await reloadRules(page);
    await tab.click();
    await expect(field).toHaveValue(before + '\n品鉴小组');

    await context.grantPermissions(['clipboard-write', 'clipboard-read']);
    const editor = await context.newPage();
    await editor.route('**/api/image-proxy?**', route => route.fulfill({ contentType: 'image/png', body: TINY_PNG }));
    await editor.route('https://static.foodtalks.cn/**', route => route.fulfill({ contentType: 'image/png', body: TINY_PNG }));
    await editor.route(url => url.pathname === '/api/oss-upload', route => {
      const { urls = [], base64_images = {} } = route.request().postDataJSON();
      const results = Object.fromEntries([...urls, ...Object.keys(base64_images)].map((key, i) => [key, 'https://static.foodtalks.cn/e2e/image' + i + '.png']));
      return route.fulfill({ json: { results } });
    });
    await editor.route(url => url.pathname === '/api/fetch-article', route => route.fulfill({ json: {
      source_name: '示例媒体', title: '转载试排', provenance: { original: false, source: '示例媒体' },
      blocks: [{ k: 'h', text: '“' }, ...input.map(text => ({ k: 'txt', runs: [{ type: 'txt', text }] }))],
    } }));
    await openEditor(editor, '/ft/ft-default');
    await pasteIntoImportBox(editor, 'https://mp.weixin.qq.com/s/repost-example');
    await expect(previewBody(editor)).toContainText('作者：小林', { timeout: 15000 });
    await expect(previewBody(editor)).not.toContainText('欢迎加入品鉴小组');
    await expect(editor.getByText('请核对排版', { exact: true })).toBeVisible();
    await expect(editor.getByText(/引号单独成行/)).toBeVisible();
    await expect(previewBody(editor)).not.toContainText('请核对排版');
    await copyButton(editor).click();
    await expect(copyButton(editor)).toHaveText('已复制', { timeout: 15000 });
    const copied = await readClipboard(editor);
    expect(copied.html).toContain('作者：小林');
    expect(copied.html + copied.text).not.toMatch(/引号单独成行|核对排版|品鉴小组/);
    await editor.close();

    await field.fill(before);
    await saveAndApply(page).click();
    await expect(saveAndApply(page)).toBeDisabled();
    await chooseAccount(page, SANDBOX_ACCOUNT);
    await expect(tab).toHaveCount(0);
    expect(problems).toEqual([]);
    await context.close();
  });

  test('网站渠道后台可打开，切到网站账号看到网站规则', async ({ browser }) => {
    const { context, page, problems } = await adminPage(browser);

    await openEditor(page, '/ft/ft-default');
    await openAdminSection(page, '排版规则');
    await chooseAccount(page, SITE_ACCOUNT);
    await expect(page).toHaveURL(/account=ft-default/);
    // 去后台时编辑页藏着不拆，它左栏也有账号名，只认后台页面上看得见的那个
    await expect(page.getByText(SITE_ACCOUNT, { exact: true }).filter({ visible: true }).first()).toBeVisible();
    // 网站账号的规则有「页脚内容库」，没有公众号才有的「文章默认方案」。页签没有 tab 角色，按字找。
    await expect(page.getByText('页脚内容库', { exact: true })).toBeVisible();
    await expect(page.getByText('文章默认方案', { exact: true })).toHaveCount(0);

    expect(problems, `网站渠道后台不得报错：${problems.join(' | ')}`).toEqual([]);
    await context.close();
  });

  test('页脚默认结构：区块能列出来并能上下调序', async ({ browser }) => {
    const { context, page, problems } = await adminPage(browser);
    await openEditor(page);
    await openAdminSection(page, '排版规则');
    // 页签没有 tab 角色（报告里记为界面问题），按字点。
    await page.getByText('页脚默认结构', { exact: true }).click();

    const moveUp = page.getByRole('button', { name: /^上移/ });
    await expect.poll(() => moveUp.count(), { message: '页脚默认结构不得为空' }).toBeGreaterThan(1);
    const labelOf = async index => (await moveUp.nth(index).getAttribute('aria-label')).replace(/^上移/, '');
    const firstBefore = await labelOf(0);
    const secondBefore = await labelOf(1);
    await expect(moveUp.nth(0), '第一块不能再上移').toBeDisabled();

    await moveUp.nth(1).click();
    await expect.poll(() => labelOf(0)).toBe(secondBefore);
    expect(await labelOf(1), '被换下去的区块必须落到第二位').toBe(firstBefore);
    await expect(page.getByText('1 处没保存')).toBeVisible();

    expect(problems, `页脚默认结构编辑不得报错：${problems.join(' | ')}`).toEqual([]);
    await context.close();
  });
});
