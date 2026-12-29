import type { VersionInfo } from '../lib/kernel'

// 编辑器开着时发了新版本：编辑器空着就直接刷新；有稿子就提示，人点了先存草稿再刷新。
// 只在切回这个标签页、窗口拿到焦点、从往返缓存回来时问一次版本号，不定时轮询。

export type VersionAction = 'none' | 'reload' | 'prompt'

/** 构建号只用来给内核文件防缓存，不留在页面地址里，免得有人收藏、转发带着旧版本号的地址。 */
export function stripBuildVersionFromLocation(
  stripSearch: (search: string) => { changed: boolean; search: string },
  { locationRef = globalThis.location, historyRef = globalThis.history }: { locationRef?: Pick<Location, 'pathname' | 'search' | 'hash'>; historyRef?: Pick<History, 'replaceState'> } = {},
): boolean {
  if (!locationRef || typeof historyRef?.replaceState !== 'function') return false
  const stripped = stripSearch(locationRef.search || '')
  if (!stripped.changed) return false
  historyRef.replaceState(null, '', `${locationRef.pathname || ''}${stripped.search}${locationRef.hash || ''}`)
  return true
}

export function decideVersionRefresh({
  currentBuildId,
  latestBuildId,
  isDevBuild,
  hasUnsavedWork,
}: {
  currentBuildId: string
  latestBuildId: string
  isDevBuild: boolean
  hasUnsavedWork: boolean
}): VersionAction {
  if (isDevBuild || !latestBuildId || latestBuildId === currentBuildId) return 'none'
  return hasUnsavedWork ? 'prompt' : 'reload'
}

type Listen = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>

export function createVersionRefreshController({
  currentBuildId,
  isDevBuild,
  loadVersionInfo,
  hasUnsavedWork,
  onUpdate,
  persistDraft = () => {},
  onDraftError = () => {},
  reload = () => window.location.reload(),
  win = window,
  doc = document,
}: {
  currentBuildId: string
  isDevBuild: boolean
  loadVersionInfo: () => Promise<VersionInfo>
  hasUnsavedWork: () => boolean
  onUpdate: (refreshNow: () => void) => void
  /** 同步保存。显式返回 false 或抛错表示失败，兼容原来无返回值的回调。 */
  persistDraft?: () => boolean | void
  onDraftError?: () => void
  reload?: () => void
  win?: Listen
  doc?: Listen & { hidden?: boolean }
}) {
  let checkSequence = 0
  let announcedBuild = ''

  const refreshNow = () => {
    let needsDraft = true
    let saved = false
    try {
      needsDraft = hasUnsavedWork()
      saved = persistDraft() !== false
    } catch (error) {
      console.warn('[version-refresh] draft capture failed:', error)
    }
    if (needsDraft && !saved) {
      announcedBuild = ''
      onDraftError()
      return
    }
    reload()
  }

  async function checkNow(): Promise<VersionAction | 'stale' | 'error'> {
    const sequence = ++checkSequence
    try {
      const latest = await loadVersionInfo()
      if (sequence !== checkSequence) return 'stale'
      const latestBuildId = String(latest?.build || latest?.commit || '')
      const action = decideVersionRefresh({ currentBuildId, latestBuildId, isDevBuild, hasUnsavedWork: !!hasUnsavedWork() })
      if (action === 'reload') {
        refreshNow()
      } else if (action === 'prompt' && announcedBuild !== latestBuildId) {
        announcedBuild = latestBuildId
        onUpdate(refreshNow)
      }
      return action
    } catch {
      return 'error'
    }
  }

  const onFocus = () => void checkNow()
  const onVisibility = () => {
    if (!doc.hidden) void checkNow()
  }
  const onPageShow = (event: Event) => {
    if ((event as PageTransitionEvent).persisted) void checkNow()
  }

  const controller = {
    checkNow,
    start() {
      win.addEventListener('focus', onFocus)
      doc.addEventListener('visibilitychange', onVisibility)
      win.addEventListener('pageshow', onPageShow)
      return controller
    },
    stop() {
      win.removeEventListener('focus', onFocus)
      doc.removeEventListener('visibilitychange', onVisibility)
      win.removeEventListener('pageshow', onPageShow)
    },
  }
  return controller
}
