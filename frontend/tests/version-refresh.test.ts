// 编辑器开着时发了新版本（editor/version-refresh.ts）：空着就刷新，有稿子先问；只在切回来时问一次版本号，不定时轮询。
import { describe, expect, it } from 'vitest'
import { createVersionRefreshController, decideVersionRefresh, stripBuildVersionFromLocation } from '../src/editor/version-refresh'
import { kernelFromPublic } from './admin-harness'

const listen = { addEventListener() {}, removeEventListener() {} }

describe('版本刷新', () => {
  it('收藏的地址去掉构建号', async () => {
    const { stripBuildVersionSearch } = await kernelFromPublic<{ stripBuildVersionSearch: (s: string) => { changed: boolean; search: string } }>('site-base.js')
    const calls: string[] = []
    const locationRef = { pathname: '/mp/fbif', search: '?v=bff485e863bfd353b13359b04e17e77db0cd5ed3', hash: '' }
    const historyRef = { replaceState: (_s: unknown, _t: string, url?: string | URL | null) => void calls.push(String(url)) }
    expect(stripBuildVersionFromLocation(stripBuildVersionSearch, { locationRef, historyRef })).toBe(true)
    expect(calls).toEqual(['/mp/fbif'])
    locationRef.search = ''
    expect(stripBuildVersionFromLocation(stripBuildVersionSearch, { locationRef, historyRef })).toBe(false)
    expect(calls).toEqual(['/mp/fbif'])
  })

  it('只有空着的编辑器自动刷新', () => {
    expect(decideVersionRefresh({ currentBuildId: 'a', latestBuildId: 'a', isDevBuild: false, hasUnsavedWork: true })).toBe('none')
    expect(decideVersionRefresh({ currentBuildId: 'a', latestBuildId: 'b', isDevBuild: false, hasUnsavedWork: false })).toBe('reload')
    expect(decideVersionRefresh({ currentBuildId: 'a', latestBuildId: 'b', isDevBuild: false, hasUnsavedWork: true })).toBe('prompt')
    expect(decideVersionRefresh({ currentBuildId: 'a', latestBuildId: 'b', isDevBuild: true, hasUnsavedWork: false })).toBe('none')
  })

  it('有稿子：提示让人点，点了先存草稿再刷新', async () => {
    const events: string[] = []
    let refreshAction = () => {}
    const controller = createVersionRefreshController({
      currentBuildId: 'old',
      isDevBuild: false,
      loadVersionInfo: async () => ({ build: 'new' }),
      hasUnsavedWork: () => true,
      onUpdate(action) {
        events.push('prompt')
        refreshAction = action
      },
      persistDraft: () => void events.push('persist'),
      reload: () => void events.push('reload'),
      win: listen,
      doc: listen,
    })
    expect(await controller.checkNow()).toBe('prompt')
    expect(events).toEqual(['prompt'])
    refreshAction()
    expect(events).toEqual(['prompt', 'persist', 'reload'])
  })

  it('空着的编辑器直接刷新、不出提示', async () => {
    const events: string[] = []
    const controller = createVersionRefreshController({
      currentBuildId: 'old',
      isDevBuild: false,
      loadVersionInfo: async () => ({ build: 'new' }),
      hasUnsavedWork: () => false,
      onUpdate: () => void events.push('prompt'),
      persistDraft: () => void events.push('persist'),
      reload: () => void events.push('reload'),
      win: listen,
      doc: listen,
    })
    expect(await controller.checkNow()).toBe('reload')
    expect(events).toEqual(['persist', 'reload'])
  })

  it('先发的那次问版本号晚回来，不盖过后发的', async () => {
    const resolvers: ((info: { build: string }) => void)[] = []
    const events: string[] = []
    const controller = createVersionRefreshController({
      currentBuildId: 'old',
      isDevBuild: false,
      loadVersionInfo: () => new Promise(resolve => resolvers.push(resolve)),
      hasUnsavedWork: () => false,
      onUpdate: () => void events.push('prompt'),
      persistDraft: () => void events.push('persist'),
      reload: () => void events.push('reload'),
      win: listen,
      doc: listen,
    })
    const first = controller.checkNow()
    const second = controller.checkNow()
    resolvers[1]({ build: 'old' })
    expect(await second).toBe('none')
    resolvers[0]({ build: 'new' })
    expect(await first).toBe('stale')
    expect(events).toEqual([])
  })

  it('只在切回标签页、拿到焦点、从往返缓存回来时问版本号，不定时轮询', () => {
    const listeners: string[] = []
    const target = { addEventListener: (name: string) => void listeners.push(name), removeEventListener() {}, setInterval: () => void listeners.push('interval') }
    createVersionRefreshController({
      currentBuildId: 'a',
      isDevBuild: false,
      loadVersionInfo: async () => ({ build: 'a' }),
      hasUnsavedWork: () => false,
      onUpdate() {},
      win: target,
      doc: target,
    }).start()
    expect(listeners.sort()).toEqual(['focus', 'pageshow', 'visibilitychange'])
  })
})
