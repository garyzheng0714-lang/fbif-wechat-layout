import { FileText, FolderOpen, KeyRound, ListX, Send, SlidersHorizontal, UsersRound } from 'lucide-react'
import type { ShellNavItem } from 'lark-design'
import type { CurrentUser } from '../lib/auth'

// 管理后台各页：地址 admin/<key>。权限管理只给超级管理员。
export const ADMIN_SECTIONS = [
  { key: 'assignments', label: '账号', icon: <UsersRound /> },
  { key: 'rules', label: '排版规则', icon: <SlidersHorizontal /> },
  { key: 'assets', label: '素材库', icon: <FolderOpen /> },
  { key: 'delivery', label: '发布链路', icon: <Send /> },
  { key: 'failed-jobs', label: '失败任务', icon: <ListX /> },
  { key: 'access', label: '权限管理', icon: <KeyRound />, superAdmin: true },
] as const

export type AdminSection = (typeof ADMIN_SECTIONS)[number]['key']

export function adminSectionsFor(user: CurrentUser) {
  if (!user.capabilities.rule_admin) return []
  return ADMIN_SECTIONS.filter(s => !('superAdmin' in s) || user.capabilities.rule_super_admin)
}

export function navFor(user: CurrentUser): ShellNavItem[] {
  const admin = adminSectionsFor(user)
  const nav: ShellNavItem[] = [{ key: 'editor', label: '排版', icon: <FileText /> }]
  if (admin.length) {
    nav.push({
      key: 'admin',
      label: '规则后台',
      children: admin.map(s => ({ key: `admin/${s.key}`, label: s.label, icon: s.icon })),
    })
  }
  return nav
}
