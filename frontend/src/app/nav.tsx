import type { CurrentUser } from '../lib/auth'

// 管理后台各页：地址 admin/<key>。权限管理只给超级管理员。
export const ADMIN_SECTIONS = [
  { key: 'assignments', label: '账号' },
  { key: 'rules', label: '排版规则' },
  { key: 'assets', label: '素材库' },
  { key: 'delivery', label: '发布链路' },
  { key: 'failed-jobs', label: '失败任务' },
  { key: 'access', label: '权限管理', superAdmin: true },
] as const

export type AdminSection = (typeof ADMIN_SECTIONS)[number]['key']

export function adminSectionsFor(user: CurrentUser) {
  if (!user.capabilities.rule_admin) return []
  return ADMIN_SECTIONS.filter(s => !('superAdmin' in s) || user.capabilities.rule_super_admin)
}
