import { assert, it } from 'vitest'
import { createSiteEditor, type SiteDeps } from '../src/editor/site'

function editor() {
  let currentId = 0
  const presets = [{ id: 'base' }, { id: 'alt' }]
  type PanelArgs = { states: Record<string, { enabled: boolean }>; accountId: string; presetId: string }
  const key = (p: PanelArgs) => `ft.footer.bottom_blocks.v2::${p.accountId}::${p.presetId}`
  const site = createSiteEditor({
    k: {
      ruleModulesOf: () => ({ bottom_blocks: {} }),
      isBottomBlocksReady: () => true,
      footerPresetList: () => presets,
      resolveSitePreset: () => presets[0],
      normalizeAssets: () => [],
      findMissingBottomBlockAssets: () => [],
      readArticleFooterState: (p: PanelArgs) => ({
        presetId: p.presetId, preset: { id: p.presetId }, presets, order: [], segments: {}, override: {},
        enabled: p.states[key(p)]?.enabled ?? true,
      }),
      saveArticleFooterState: (p: PanelArgs & { enabled: boolean }) => ({ ...p.states, [key(p)]: { enabled: p.enabled } }),
    } as unknown as SiteDeps['k'],
    pack: () => ({ id: 'ft' }) as ReturnType<SiteDeps['pack']>,
    ruleReady: () => true,
    activeConfig: () => ({}),
    engine: () => ({ getArticleSession: () => currentId ? { articleId: currentId } : null }) as unknown as ReturnType<SiteDeps['engine']>,
    storage: {} as Storage,
    currentUrl: () => '',
    setChromeTitle() {},
    onChange() {},
    sync() {},
  })
  const start = () => site.inputStarted({ source: 'blocks' })
  const activate = (articleId: number, payload = { blocks: [] }) => {
    currentId = articleId
    site.sessionActivated({ articleId, input: { kind: 'blocks', payload } })
  }
  const footer = () => {
    const f = site.view().footer!
    return [f.enabled, f.presetId, f.presetOverride]
  }
  return { site, start, activate, footer }
}

it('手改正文后关闭本文拖尾，重排新建同稿载荷也保持关闭', () => {
  const { site, start, activate, footer } = editor()
  start()
  activate(1)
  site.setBodyEdited(true)
  site.setFooterEnabled(false)
  activate(1)
  assert.deepEqual(footer(), [false, 'base', ''])
})

it('手选方案跟随稿号，复用正文对象的不同稿号也不继承', () => {
  const { site, start, activate, footer } = editor()
  const shared = { blocks: [] }
  start()
  activate(1)
  site.setBodyEdited(true)
  site.setPreset('alt')
  activate(1, shared)
  assert.deepEqual(footer(), [true, 'alt', 'alt'])
  activate(2, shared)
  assert.deepEqual(footer(), [true, 'base', ''])
})

it('从草稿恢复后只从输入取得稿号，换稿失败仍保留原稿方案和开关', () => {
  const first = editor()
  first.start()
  first.activate(7)
  first.site.setPreset('alt')
  first.site.setFooterEnabled(false)
  const { site, start, activate, footer } = editor()
  site.restored({
    host_state: { site: first.site.draftState() },
    closure_state: { last_render_input: { articleId: 7, payload: { blocks: [] } } },
  })
  start()
  site.inputFailed()
  site.sessionActivated({ input: { articleId: 7, payload: { blocks: [] } } })
  assert.deepEqual(footer(), [false, 'alt', 'alt'])
  start()
  activate(8)
  assert.deepEqual(footer(), [true, 'base', ''])
})

it('切版取消在途换稿时恢复原稿拖尾，清空后同号新稿不能继承', () => {
  const { site, start, activate, footer } = editor()
  start()
  activate(1)
  site.setPreset('alt')
  site.setFooterEnabled(false)
  start()
  activate(1)
  assert.deepEqual(footer(), [false, 'alt', 'alt'])
  site.importCleared()
  start()
  activate(1)
  assert.deepEqual(footer(), [true, 'base', ''])
})

it('无稿号时沿用载荷判断，导入前的预调只在第一篇生效', () => {
  const { site, start, activate, footer } = editor()
  const payload = { blocks: [] }
  site.setPreset('alt')
  site.setFooterEnabled(false)
  start()
  activate(0, payload)
  activate(0, payload)
  assert.deepEqual(footer(), [false, 'alt', 'alt'])
  activate(0)
  assert.deepEqual(footer(), [true, 'base', ''])
})
