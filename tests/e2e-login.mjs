// 端到端测试的「登录」：生产里入口（nginx 问 FBIF 登录中心）把这是谁写进 X-FBIF-User 交给 Go；
// 测试直接起 Go、不经入口，所以给浏览器上下文的每个请求都带上这个头，当成 account:<username> 的账号密码登录。
// 角色照旧住在用户库（第一次带头的请求建记录）。
import fs from 'fs';
import path from 'path';

import { BASE, E2E_DATA_DIR } from './e2e-env.mjs';

// playwright.config.mjs 的 webServer 每次从空库起，用户库落在这里。
const AUTH_USERS_PATH = path.resolve(E2E_DATA_DIR, 'auth-users.json');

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

function atomicWriteJson(filePath, doc) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(doc, null, 2));
  fs.renameSync(tmpPath, filePath);
}

async function withAdminInitLock(authUsersPath, fn) {
  const lockPath = `${authUsersPath}.init.lock`;
  fs.mkdirSync(path.dirname(authUsersPath), { recursive: true });
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        return await fn();
      } finally {
        fs.closeSync(fd);
        try { fs.unlinkSync(lockPath); } catch {}
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  throw new Error(`等待管理员初始化锁超时：${lockPath}`);
}

// 启动并发测试 worker 前由 globalSetup 统一初始化规则管理员，测试期间 worker 只读不写 auth-users.json。
export async function ensureRuleAdminInitialized({ baseURL = BASE, authUsersPath = AUTH_USERS_PATH } = {}) {
  const headers = { 'X-FBIF-User': fbifUserHeader(RULE_ADMIN) };
  const initial = await fetch(`${baseURL}/api/auth/me`, { headers });
  if (!initial.ok) throw new Error(`E2E 管理员初始化登录失败（${initial.status}）：${await initial.text()}`);
  const initialMe = await initial.json();
  if (initialMe.user?.capabilities?.rule_admin === true) return;

  await withAdminInitLock(authUsersPath, async () => {
    for (let attempt = 0; attempt < 40 && !fs.existsSync(authUsersPath); attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const doc = JSON.parse(fs.readFileSync(authUsersPath, 'utf8'));
    const target = doc.users.find(user => user.id === `account:${RULE_ADMIN.username}`);
    if (!target) throw new Error(`用户库里没有 ${RULE_ADMIN.username}：${JSON.stringify(doc.users.map(u => u.id))}`);
    if (target.role !== 'admin') {
      target.role = 'admin';
      atomicWriteJson(authUsersPath, doc);
    }
  });

  const verified = await fetch(`${baseURL}/api/auth/me`, { headers });
  if (!verified.ok) throw new Error(`E2E 管理员复核失败（${verified.status}）：${await verified.text()}`);
  const me = await verified.json();
  if (me.user?.capabilities?.rule_admin !== true) throw new Error('提权后没拿到 rule_admin');
}

// 规则管理员：globalSetup 已在所有 worker 启动前完成初始化；若单独在未跑 globalSetup 的环境调用，
// 兜底走带互斥锁与原子改名的 ensureRuleAdminInitialized，避免并发改写损坏 auth-users.json。
export async function loginAsRuleAdmin(context) {
  await loginAs(context, RULE_ADMIN);
  const first = await (await context.request.get(`${BASE}/api/auth/me`)).json();
  if (first.user?.capabilities?.rule_admin === true) return;
  await ensureRuleAdminInitialized();
  await loginAs(context, RULE_ADMIN);
  const me = await (await context.request.get(`${BASE}/api/auth/me`)).json();
  if (me.user?.capabilities?.rule_admin !== true) throw new Error('提权后没拿到 rule_admin');
}
