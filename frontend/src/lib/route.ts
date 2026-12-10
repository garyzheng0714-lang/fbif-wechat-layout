import { useSyncExternalStore } from 'react'
import { BASE } from './kernel'

// 单页应用的地址：<BASE>mp/<账号>、<BASE>ft/<账号> 是编辑器，<BASE>admin/<页> 是管理后台。
// 公众号、FoodTalks 两个编辑器的账号解析仍归内核 rule-packs/url.js，这里只分是哪一页。

export type Route =
  | { page: 'editor'; channel: 'mp' | 'ft' }
  | { page: 'admin'; section: string }

export function parseRoute(pathname: string): Route {
  const rest = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname.replace(/^\/+/, '')
  const [first = '', second = ''] = rest.split('/').filter(Boolean)
  if (first === 'admin') return { page: 'admin', section: decodeURIComponent(second) }
  if (first === 'ft' || first === 'site.html') return { page: 'editor', channel: 'ft' }
  return { page: 'editor', channel: 'mp' }
}

const listeners = new Set<() => void>()
let current = parseRoute(location.pathname)

function sync() {
  const next = parseRoute(location.pathname)
  if (JSON.stringify(next) === JSON.stringify(current)) return
  current = next
  listeners.forEach(fn => fn())
}

window.addEventListener('popstate', sync)

// 离开拦截：页面有没存的改动时登记一个，站内跳转先问它；它回 false 就先不走，问完用户再调 proceed 接着走。
type LeaveGuard = (proceed: () => void) => boolean
let leaveGuard: LeaveGuard | null = null

export function setLeaveGuard(guard: LeaveGuard): () => void {
  leaveGuard = guard
  return () => {
    if (leaveGuard === guard) leaveGuard = null
  }
}

/** 站内跳转：path 不以 / 开头（admin/rules）。 */
export function navigate(path: string, { replace = false, force = false } = {}) {
  if (!force && leaveGuard && !leaveGuard(() => navigate(path, { replace, force: true }))) return
  const url = BASE + path.replace(/^\/+/, '')
  if (replace) history.replaceState(null, '', url)
  else history.pushState(null, '', url)
  sync()
}

// 编辑器和后台来回切时带着手上的账号：编辑器地址第二段就是当前账号（控制器让地址跟着账号走），
// 后台各页记在 ?account=。进后台带上它，回编辑器回到离开时那个账号。
let lastEditorPath = 'mp'

/** 换页：editor 回编辑器（后台页头的回到排版），admin/<页> 进后台（头像菜单的规则后台、后台的页签）。 */
export function openSection(key: string) {
  if (key !== 'editor' && !key.startsWith('admin/')) return
  const rest = location.pathname.startsWith(BASE) ? location.pathname.slice(BASE.length) : location.pathname.replace(/^\/+/, '')
  let account = new URLSearchParams(location.search).get('account') || ''
  if (parseRoute(location.pathname).page === 'editor') {
    lastEditorPath = rest || 'mp'
    account = decodeURIComponent(rest.split('/').filter(Boolean)[1] || '')
  }
  if (key === 'editor') navigate(lastEditorPath)
  else navigate(account ? `${key}?account=${encodeURIComponent(account)}` : key)
}

export function useRoute(): Route {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    () => current,
  )
}
