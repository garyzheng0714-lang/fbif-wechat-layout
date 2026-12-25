// Playwright 全局初始化：所有 worker 启动前只跑一次，把规则管理员角色原子写入空库，
// 避免并发 worker 同时修改 auth-users.json。
import { ensureRuleAdminInitialized } from './e2e-login.mjs';

export default async function globalSetup() {
  await ensureRuleAdminInitialized();
}
