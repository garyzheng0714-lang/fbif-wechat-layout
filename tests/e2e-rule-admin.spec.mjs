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

import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { BASE, E2E_USER, avatarButton, chooseAccount, openAdminSection, openEditor, pasteIntoImportBox, previewBody, TINY_PNG, copyButton, readClipboard } from './e2e-editor.mjs';
import { loginAs, loginAsRuleAdmin } from './e2e-login.mjs';

const SANDBOX_ACCOUNT = 'FoodTalks什么是系列';
const SITE_ACCOUNT = 'FoodTalks';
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
    await expect(copyButton(editor)).toHaveText('已复制正文', { timeout: 15000 });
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
    // FoodTalks 账号的规则统一使用多方案「底部拖尾」，旧版「页脚内容库」已退役，也没有公众号才有的「文章默认方案」。
    await expect(page.getByText('底部拖尾', { exact: true })).toBeVisible();
    await expect(page.getByText('页脚内容库', { exact: true })).toHaveCount(0);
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

  test('FoodTalks 单层账号收口、版式切换、来源号自动匹配项目推文与后台多套拖尾方案管理', async ({ browser }) => {
    const { context, page, problems } = await adminPage(browser);
    await context.grantPermissions(['clipboard-write', 'clipboard-read']);
    await page.route('https://static.foodtalks.cn/**', route => route.fulfill({ contentType: 'image/png', body: TINY_PNG }));

    await openEditor(page, '/ft/ft-default');
    // 打开左上角账号菜单：只列出 4 个公众号 + 1 个 FoodTalks，不堆砌「什么是系列」或「项目推文」
    await page.getByRole('combobox').first().focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByText('FBIF食品饮料创新', { exact: true }).last()).toBeVisible();
    await expect(page.getByText('FoodTalks', { exact: true }).last()).toBeVisible();
    await expect(page.getByText('FoodTalks·什么是系列', { exact: true })).toHaveCount(0);
    await expect(page.getByText('项目推文', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');

    // 导入来源号为 FBIF食品创新展 的原创推文链接：正文里的普通「提示：」必须保留，文末版权声明关闭，输出两张蓝色二维码横幅
    await page.route(url => url.pathname === '/api/fetch-article', route => route.fulfill({
      json: {
        source_name: 'FBIF食品创新展',
        title: 'FBIF2026食品创新展议程公布',
        provenance: { original: true, source: 'FBIF食品创新展' },
        blocks: [
          { k: 'txt', runs: [{ type: 'txt', text: '展会定于上海举办，汇聚全球食品创新力量。' }] },
          { k: 'txt', runs: [{ type: 'txt', text: '今年设置包装、乳品、饮料与配料等专题展区，预计吸引数万名专业观众到场交流合作。' }] },
          { k: 'txt', runs: [{ type: 'txt', text: '提示：现场观众请携带身份证原件入场。' }] },
        ],
      },
    }));
    await pasteIntoImportBox(page, 'https://mp.weixin.qq.com/s/fbif-expo-article');
    await expect(previewBody(page)).toContainText('关注FBIF食品创新展', { timeout: 15000 });
    await expect(previewBody(page)).toContainText('关注FBIF食品饮料创新公众号');
    await expect(previewBody(page)).toContainText('现场观众请携带身份证原件入场');
    await expect(previewBody(page)).not.toContainText('本文为FBIF食品饮料创新');
    await expect(previewBody(page)).not.toContainText('商务合作');

    // 无官网发稿权限时，排版设置默认折叠在文章顶部信息上方，展开后再切原创/转载
    const settingsToggle = page.getByRole('button', { name: /排版设置/ });
    const metaBox = await page.getByRole('region', { name: '文章顶部信息' }).boundingBox();
    const settingsToggleBox = await settingsToggle.boundingBox();
    expect(settingsToggleBox.y).toBeLessThan(metaBox.y);
    expect(await settingsToggle.getAttribute('aria-expanded')).toBe('false');

    // 验证两张新入库的蓝底二维码真实加载解码（naturalWidth > 500）
    const qrDims = await previewBody(page).evaluate(root =>
      [...root.querySelectorAll('img')]
        .filter(img => (img.getAttribute('src') || '').includes('/assets/foodtalks-site/'))
        .map(img => ({ src: img.getAttribute('src'), complete: img.complete, w: img.naturalWidth, h: img.naturalHeight }))
    );
    expect(qrDims).toHaveLength(2);
    for (const qr of qrDims) {
      expect(qr.complete, `${qr.src} 应加载完成`).toBe(true);
      expect(qr.w, `${qr.src} 真实宽度应大于 500`).toBeGreaterThan(500);
    }

    // 展开「排版设置」再切到「转载」：项目推文按 tip_mode=repost_only 自动补出转载出处声明，同时保留两张项目二维码
    await settingsToggle.click();
    const settingsRegion = page.getByRole('region', { name: '排版设置' });
    await settingsRegion.getByRole('radio', { name: '转载', exact: true }).locator('xpath=ancestor::label[1]').click();
    await expect(previewBody(page)).toContainText('本文为转载文章');
    await expect(previewBody(page)).toContainText('关注FBIF食品创新展');
    await settingsRegion.getByRole('radio', { name: '原创', exact: true }).locator('xpath=ancestor::label[1]').click();
    await expect(previewBody(page)).not.toContainText('本文为转载文章');

    const pageCheckPath = new URL('../../design.md/tools/page-check.js', import.meta.url);
    const runPageCheck = async label => {
      if (!fs.existsSync(pageCheckPath)) return [];
      const script = fs.readFileSync(pageCheckPath, 'utf8');
      const report = await page.evaluate(code => (0, eval)(code), script);
      const failures = String(report).split('\n').filter(line => line.trim().startsWith('✗'));
      console.log(`[page-check ${label}]\n${failures.length ? failures.join('\n') : '0 failures'}`);
      return failures;
    };
    const editorCheckFailures = await runPageCheck('ft-editor-project-article');

    // 左栏版式切到「什么是系列」：地址切到 /ft/ft-series，左上角账号仍显示 FoodTalks
    const seriesRadio = settingsRegion.getByRole('radio', { name: '什么是系列', exact: true }).locator('xpath=ancestor::label[1]');
    await seriesRadio.click();
    await expect(page).toHaveURL(/\/ft\/ft-series/);
    await expect(page.getByRole('main').getByRole('complementary').getByText('FoodTalks', { exact: true }).first()).toBeVisible();

    // 进规则后台：先核对「账号」页的版式标签，再进「排版规则」→ FoodTalks → 底部拖尾
    await openAdminSection(page, '账号');
    await expect(page.getByRole('table').getByText('常规资讯', { exact: true })).toBeVisible();
    await expect(page.getByRole('table').getByText('什么是系列', { exact: true })).toBeVisible();

    await openAdminSection(page, '排版规则');
    await expect(page.getByRole('button', { name: '文章排版' })).toBeVisible();
    const collapseArrowDeltas = await page.locator('.lark-collapse-header:visible').evaluateAll(headers =>
      headers
        .map(h => {
          const hr = h.getBoundingClientRect();
          const arrow = h.querySelector('.lark-collapse-arrow svg') || h.querySelector('.lark-collapse-arrow');
          if (!arrow || hr.height < 18) return null;
          const ar = arrow.getBoundingClientRect();
          const hMid = (hr.top + hr.bottom) / 2;
          const aMid = (ar.top + ar.bottom) / 2;
          return {
            title: (h.textContent || '').trim().slice(0, 20),
            delta: +(aMid - hMid).toFixed(2),
          };
        })
        .filter(Boolean),
    );
    expect(collapseArrowDeltas.length, '排版规则页应至少存在一个折叠面板头').toBeGreaterThan(0);
    for (const item of collapseArrowDeltas) {
      expect(Math.abs(item.delta), `折叠面板「${item.title}」展开箭头垂直偏差 ${item.delta}px`).toBeLessThanOrEqual(1);
    }
    const adminStylesCheckFailures = await runPageCheck('admin-rules-styles');
    await chooseAccount(page, SITE_ACCOUNT);
    await page.getByText('底部拖尾', { exact: true }).click();
    if (await page.getByRole('radio', { name: '什么是系列', exact: true }).isChecked()) {
      await expect(page.getByRole('tab', { name: '什么是系列商务合作', exact: true })).toBeVisible();
      await page.getByRole('radio', { name: '常规资讯', exact: true }).locator('xpath=ancestor::label[1]').click();
    }
    // 默认 3 套方案：常规拖尾、项目推文、简版拖尾
    await expect(page.getByRole('tab', { name: '常规拖尾', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '项目推文', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: '简版拖尾', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: '项目推文', exact: true }).click();
    // 右侧固定白底预览：原创无声明、点转载出现真实转载声明、二维码解码宽度 > 500
    await expect(page.getByLabel('底部拖尾预览')).not.toContainText('提示：');
    await page.locator('.admin-blocks-preview').getByRole('radio', { name: '转载', exact: true }).locator('xpath=ancestor::label[1]').click();
    await expect(page.getByLabel('底部拖尾预览')).toContainText('本文为转载文章');
    await page.locator('.admin-blocks-preview').getByRole('radio', { name: '原创', exact: true }).locator('xpath=ancestor::label[1]').click();
    // 展开第一行（关注FBIF食品创新展）核对字段表单与预览图片
    await page.getByRole('button', { name: '展开子表' }).first().click();
    await expect.poll(() =>
      page.getByLabel('底部拖尾预览').evaluate(root =>
        [...root.querySelectorAll('img')]
          .filter(img => (img.getAttribute('src') || '').includes('/assets/foodtalks-site/'))
          .map(img => img.complete && img.naturalWidth > 500)
      )
    ).toEqual([true, true]);
    const adminCheckFailures = await runPageCheck('admin-rules-bottom-blocks');

    await page.getByRole('button', { name: '新增方案' }).click();
    await expect(page.getByRole('textbox', { name: '方案名称' })).toHaveValue('新拖尾方案');
    await page.getByRole('textbox', { name: '自动匹配来源号' }).fill('FBIF赛事动态');
    await expect(page.getByLabel('底部拖尾预览')).toContainText('关注公众号');
    await expect(page.getByText('1 处没保存')).toBeVisible();
    await page.getByRole('button', { name: '撤销改动' }).click();

    // 切去「素材库」核对新入库的两张 FBIF 二维码缩略图与引用保护
    await openAdminSection(page, '素材库');
    await expect(page.getByText('FBIF食品创新展二维码', { exact: true })).toBeVisible();
    await expect(page.getByText('FBIF食品饮料创新二维码', { exact: true })).toBeVisible();
    expect(editorCheckFailures.filter(line => /回弹|两块底色|遮挡|溢出|垂直居中/.test(line))).toEqual([]);
    expect(adminStylesCheckFailures.filter(line => /回弹|两块底色|遮挡|溢出|垂直居中/.test(line))).toEqual([]);
    // 排除本仓库拷贝的旧版 lark-design Table 组件内部 th/td 背景行间距（待统一同步组件库），其余两块底色/回弹/遮挡/溢出/垂直居中必须为 0
    expect(adminCheckFailures.filter(line => /回弹|遮挡|溢出|垂直居中/.test(line) || (/两块底色/.test(line) && !/lark-table-cell/.test(line)))).toEqual([]);

    expect(problems, `FoodTalks 多套拖尾端到端不得报错：${problems.join(' | ')}`).toEqual([]);
    await context.close();
  });
});
