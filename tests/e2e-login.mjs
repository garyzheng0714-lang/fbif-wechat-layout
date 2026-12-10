// 端到端测试的「登录」：生产里入口（nginx 问 FBIF 登录中心）把这是谁写进 X-FBIF-User 交给 Go；
// 测试直接起 Go、不经入口，所以给浏览器上下文的每个请求都带上这个头，当成 account:<username> 的账号密码登录。
// 角色照旧住在用户库（第一次带头的请求建记录）。
import fs from 'fs';
import path from 'path';

const BASE = `http://127.0.0.1:${Number(process.env.E2E_PORT || 19090)}`;
// playwright.config.mjs 的 webServer 每次从空库起，用户库落在这里。
const AUTH_USERS_PATH = path.resolve('test-results/e2e-data/auth-users.json');

export const RULE_ADMIN = { username: 'e2e-admin', name: 'E2E 管理员' };

export function fbifUserHeader({ username, name = username }) {
  const user = { id: `account:${username}`, name, company_code: 'account', apps: ['layout'] };
  return Buffer.from(JSON.stringify(user)).toString('base64url');
}

export async function loginAs(context, { username, name } = {}) {
  await context.setExtraHTTPHeaders({ 'X-FBIF-User': fbifUserHeader({ username, name }) });
  const response = await context.request.get(`${BASE}/api/auth/me`);
  if (!response.ok()) throw new Error(`E2E 登录失败（${response.status()}）：${await response.text()}`);
}

// 规则管理员：登录只带身份，角色住在用户库 JSON 里。首次登录写入记录后把它改成 admin，用户库每次
// 请求都读盘，改完下一个请求就拿到 rule_admin。生产的超级管理员仍然只能来自
// RULE_SUPER_ADMIN_OPEN_IDS，这里提到的 admin 拿不到 rule_super_admin（后台没有「权限管理」页）。
export async function loginAsRuleAdmin(context) {
  await loginAs(context, RULE_ADMIN);
  for (let attempt = 0; attempt < 40 && !fs.existsSync(AUTH_USERS_PATH); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const doc = JSON.parse(fs.readFileSync(AUTH_USERS_PATH, 'utf8'));
  const target = doc.users.find(user => user.id === `account:${RULE_ADMIN.username}`);
  if (!target) throw new Error(`用户库里没有 ${RULE_ADMIN.username}：${JSON.stringify(doc.users.map(u => u.id))}`);
  if (target.role !== 'admin') {
    target.role = 'admin';
    fs.writeFileSync(AUTH_USERS_PATH, JSON.stringify(doc, null, 2));
  }
  await loginAs(context, RULE_ADMIN);
  const me = await (await context.request.get(`${BASE}/api/auth/me`)).json();
  if (me.user?.capabilities?.rule_admin !== true) throw new Error('提权后没拿到 rule_admin');
}
