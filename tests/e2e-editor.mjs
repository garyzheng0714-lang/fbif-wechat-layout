// 端到端测试点新编辑器（frontend/src/editor）用的几件事：开页面、找导入框、上传文件、找复制键、看预览。
// 一律按用户看得到的角色和名字找；唯一的例外是预览正文：它是排版内核写进去的 #contentArea
// （frontend/src/editor/Preview.tsx 交给 editor-session.js 的 host.contentArea），页面没给它角色和名字。
import { expect } from '@playwright/test';
import JSZip from 'jszip';
import { BASE } from './e2e-env.mjs';
import { loginAs } from './e2e-login.mjs';

export { BASE };
export const E2E_USER = { username: 'e2e', name: 'E2E 测试账号' };

// 复制键的字跟着复制结果变（editor-session.js setCopyFeedback）：按这些字认同一个键。
const COPY_LABELS = /^(复制全文|复制正文|已复制.*|复制失败|规则未就绪|请重新导入|图片准备中|图片需重试)$/;

export async function newEditorContext(browser, {
  width = 1440,
  height = 900,
  clipboard = false,
  reducedMotion,
  user = E2E_USER,
} = {}) {
  const context = await browser.newContext({
    viewport: { width, height },
    ...(clipboard ? { permissions: ['clipboard-read', 'clipboard-write'] } : {}),
    ...(reducedMotion ? { reducedMotion: 'reduce' } : {}),
  });
  try {
    await loginAs(context, user);
  } catch (error) {
    await context.close();
    throw error;
  }
  return context;
}

/** 打开编辑器，等导入框出来、当前账号的规则取回来（规则没确认时内核不放行复制，红线 26）。 */
export async function openEditor(page, path = '/mp/fbif') {
  const rules = page.waitForResponse(response => response.url().includes('/api/rules/active'), { timeout: 20000 });
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  await rules;
  await expect(importBox(page)).toBeVisible({ timeout: 20000 });
}

export const importBox = page => page.getByRole('textbox', { name: '导入内容' });
export const copyButton = page => page.getByRole('button', { name: COPY_LABELS });
/** FoodTalks 有发稿权限编辑顶栏组合按钮旁边的下拉键，点开是「复制正文」。 */
export const moreCopyButton = page => page.getByRole('button', { name: '更多复制方式' });
/** 编辑器左栏（账号、导入框、进度和提示都在这里）。 */
export const importPanel = page => page.getByRole('main').getByRole('complementary');
/** 左栏第一行显示的当前账号名：下拉框自己读不出当前值（框里只有一个空的输入框），看它上面显示的字。 */
export const currentAccount = (page, accountName) => importPanel(page).getByText(accountName, { exact: true }).first();
/** 链接在抓原文时左栏那句「正在提取原文」。转圈组件没给角色，只能按字找。 */
export const urlBusy = page => importPanel(page).getByText('正在提取原文', { exact: true });
export const emptyState = page => page.getByText('暂无内容', { exact: true });
/** 手机端空态顶部轻引导（方案 3，取代多余的「暂无内容」预览框）。 */
export const mobileEmptyPrompt = page => page.getByText('今天要排哪一篇？', { exact: true });
export const mobileSettingsButton = page => page.getByRole('button', { name: '信息与设置', exact: true });
export const mobileCheckButton = page => page.getByRole('button', { name: 'AI 校对', exact: true });
export const previewBody = page => page.locator('#contentArea');
export const carrierOption = (page, name) => page.getByRole('radio', { name, exact: true });
/** 载体开关上用户点的那块文字按钮（单选框本身被它盖住，点不到）。 */
export const carrierButton = (page, name) => carrierOption(page, name).locator('xpath=ancestor::label[1]');
export const importProgress = page => page.getByRole('progressbar', { name: '导入进度' });

/** 点「上传文件」，在弹出的选文件框里选上。files 同 setFiles（路径或 {name,mimeType,buffer}）。 */
export async function uploadFile(page, files) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '上传文件' }).click();
  await (await chooser).setFiles(files);
}

/**
 * 拦住取规则的请求（/api/rules/active），等放行才发出去：用来造「规则还没经服务端确认」的那段时间。
 * 要在打开页面前装上；seen 在页面发出第一个取规则请求时落定。
 */
export const holdRuleRequest = page => holdRequest(page, url => url.pathname === '/api/rules/active');

/** 拦住解 Word 要用的程序，等放行才取：用来造「Word 开始导了、还没解开」的那段时间。 */
export const holdWordUnzip = page => holdRequest(page, url => url.pathname.includes('/ui-assets/jszip.min-'));

async function holdRequest(page, matches) {
  let release;
  let markSeen;
  const held = new Promise(resolve => { release = resolve; });
  const seen = new Promise(resolve => { markSeen = resolve; });
  await page.route(matches, async route => {
    markSeen();
    await held;
    await route.continue();
  });
  return { seen, release };
}

/** 预览出了一篇文章：空状态没了、复制键能点。 */
export async function expectArticleShown(page, { timeout = 30000 } = {}) {
  await expect(emptyState(page)).toBeHidden({ timeout });
  await expect(copyButton(page)).toBeEnabled({ timeout });
}

/** 真按 Cmd/Ctrl+V 粘进导入框（写剪贴板要 clipboard 权限）。 */
export async function pasteIntoImportBox(page, text) {
  await page.evaluate(value => navigator.clipboard.writeText(value), text);
  await importBox(page).focus();
  await page.keyboard.press('ControlOrMeta+V');
}

/** 读系统剪贴板里刚复制的东西。 */
export async function readClipboard(page) {
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const read = async type => (item.types.includes(type) ? (await item.getType(type)).text() : '');
    return { html: await read('text/html'), text: await read('text/plain') };
  });
}

/** 左栏第一行的账号下拉。它没有名字，只能认「编辑器上第一个下拉框」。 */
export const accountSelect = page => page.getByRole('combobox').first();

/**
 * 打开账号下拉、选一个账号。下拉框被上面显示的账号名盖住，鼠标点不到框本身，
 * 用键盘打开（聚焦后按下方向键）；选项没有 option 角色，只能按账号名的字点。
 */
export async function chooseAccount(page, accountName) {
  await accountSelect(page).focus();
  await page.keyboard.press('ArrowDown');
  await page.getByText(accountName, { exact: true }).last().click();
}

/** 编辑器用户头像按钮（桌面端在左栏左下角、手机端在精简顶栏右侧、后台页在顶栏右上角），点开是头像菜单。 */
export const avatarButton = page =>
  page
    .locator(
      '.ed-page:not([hidden]) .ed-m-header .ed-account-avatar-btn, .ed-page:not([hidden]) .ed-aside-foot .ed-account-avatar-btn, .lark-shell-topnav__account',
    )
    .first();

/**
 * 进规则后台的某一页（账号、排版规则、素材库、发布链路、失败任务）：
 * 顶栏不放导航，不在后台时先点头像、在菜单里点「规则后台」；进了后台点页头那排页签，等这一页的页签选中。
 */
export async function openAdminSection(page, label) {
  if (!/\/admin\//.test(page.url())) {
    await avatarButton(page).click();
    await page.getByRole('menuitem', { name: '规则后台', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\//);
  }
  const tab = page.getByRole('main').getByRole('tab', { name: label, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: '规则后台', level: 1 })).toBeVisible({ timeout: 15000 });
}

/** 页面在当前视口里没有横向溢出。 */
export async function horizontalOverflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xw4AAAAASUVORK5CYII=',
  'base64',
);

/**
 * 造一份「图已经剥到服务器上」的 Word：正文一行作者、一行 text（给数组就一项一段），后面 imageCount 张图，
 * 第 i 张（从 1 数）的地址是 imageUrl(i)，写进 word/_fbif_imageUrls.json（服务端镜像图片后回写的那份映射）。
 */
export async function buildImageDocx({ text, imageCount, imageUrl }) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`);
  const ids = Array.from({ length: imageCount }, (_, index) => index + 1);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      ${ids.map(i => `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${i}.png"/>`).join('')}
    </Relationships>`);
  zip.file('word/_fbif_imageUrls.json', JSON.stringify(Object.fromEntries(ids.map(i => [`image${i}.png`, imageUrl(i)]))));
  const image = i => `
    <w:p><w:r><w:drawing><wp:inline>
      <wp:extent cx="5486400" cy="3086100"/>
      <a:graphic><a:graphicData>
        <pic:pic><pic:blipFill><a:blip r:embed="rId${i}"/></pic:blipFill></pic:pic>
      </a:graphicData></a:graphic>
    </wp:inline></w:drawing></w:r></w:p>`;
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?>
    <w:document
      xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
      xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <w:body>
        <w:p><w:r><w:t>作者：E2E 编辑</w:t></w:r></w:p>
        ${[].concat(text).map(line => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join('')}
        ${ids.map(image).join('')}
        <w:sectPr/>
      </w:body>
    </w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** 预览正文里的图：总数、已解码能显示的、还挂着服务器占位地址（/api/doc-cache/）的。 */
export function previewImages(page, src) {
  return previewBody(page).evaluate((root, expectedSrc) => {
    const imgs = [...root.querySelectorAll('img')].filter(img => !expectedSrc || img.getAttribute('src') === expectedSrc);
    return {
      total: imgs.length,
      ready: imgs.filter(img => img.complete && img.naturalWidth > 0).length,
      placeholders: [...root.querySelectorAll('img')].filter(img => (img.getAttribute('src') || '').includes('/api/doc-cache/')).length,
    };
  }, src || '');
}
