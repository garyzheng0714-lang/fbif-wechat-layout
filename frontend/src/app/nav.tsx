import { FileText } from 'lucide-react'
import type { ShellNavItem } from 'lark-design'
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

/** 顶栏导航：只有管理员有，排版和规则后台（下拉选哪一页）；别人只用排版这一页，顶栏不放导航。 */
export function navFor(user: CurrentUser): ShellNavItem[] {
  const admin = adminSectionsFor(user)
  if (!admin.length) return []
  return [
    { key: 'editor', label: '排版', icon: <FileText /> },
    { key: 'admin', label: '规则后台', children: admin.map(s => ({ key: `admin/${s.key}`, label: s.label })) },
  ]
}
