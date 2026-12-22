import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App } from '../src/app/App'
import { UserContext } from '../src/app/user'
import { createEditorController, type EditorController } from '../src/editor/controller'
import { loadEditorKernel, type ChromeState, type EngineHost, type Template } from '../src/editor/kernel'
import { emitRulesChanged } from '../src/lib/rule-events'
import { openSection } from '../src/lib/route'
import { chooseOption, kernelFromPublic } from './admin-harness'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

const template = (id: string): Template => ({ id, formats: ['.md'] })
const serverRule = (account: string, version = 1) => ({
  source: 'server', preset: { id: account, rule_account_id: account, version, config: { font_size: '16' } },
})
const loadRule = vi.fn(async (id: string) => serverRule(id))
const getTemplate = vi.fn(async (id: string) => ({ default: template(id) }))
const engine = {
  updateFooter: vi.fn(), updateThemePreview: vi.fn(), updateMoreArticles: vi.fn(async () => true),
  switchTemplate: vi.fn(async (_template: Template) => true),
  rerenderWithStatus: vi.fn(async () => ({ status: 'committed' })),
  captureSnapshot: () => null, getArticleSession: () => null, invalidatePendingWork: vi.fn(),
  destroy: vi.fn(), uploadFiles: vi.fn(), handleText: vi.fn(), copyContent: vi.fn(),
}
let activeHost: EngineHost

vi.mock('../src/lib/kernel', async original => ({
  ...(await original<object>()),
  kernelStyle: async () => {},
  buildInfo: async () => ({ info: {}, rawBuildId: 'dev', buildId: 'dev-test', isDev: true }),
  kernel: async (path: string) => {
    if (path.startsWith('templates/')) return getTemplate(path.slice('templates/'.length, -3))
    if (path === 'editor-session.js') return {
      initialChromeState: (): ChromeState => ({
        view: 'empty', bodyOnly: false, title: '', date: '', status: '', error: '', processing: false,
        progress: { visible: false, percent: 0, text: '', complete: false }, file: null,
        retry: { visible: false, busy: false }, copy: { tone: 'idle', label: '复制全文', missing: 0, at: 0 },
        copying: false, input: { text: '', links: [] }, footerEnabled: true, formats: ['.md'], templateId: '',
      }),
      initApp: (_template: Template, host: EngineHost) => { activeHost = host; return engine },
    }
    const original = await kernelFromPublic<object>(path)
    if (path === 'rule-presets.js') return { ...original, loadActiveRulePreset: loadRule }
    return original
  },
}))

const toast = vi.fn()
let ctl: EditorController
const user = { id: 'test', name: '测试编辑', auth_mode: 'password', role: 'editor',
  capabilities: { feishu_documents: false, rule_admin: false, rule_super_admin: false, agent: false } }
const state = () => ctl.store.get()
const runtime = window as unknown as {
  _activeConfig: { preset: { id: string; version: number } }
  _activeRuleReadyPromise: Promise<unknown>
  JSZip: typeof import('jszip')
}

async function open(path = '/mp/fbif?account=wowfood', channel: 'mp' | 'ft' = 'mp') {
  history.replaceState(null, '', path)
  ctl = createEditorController({ channel, user, toast })
  await ctl.start({ contentArea: document.createElement('div'), previewScroll: document.createElement('div') })
  expect(state().bootError).toBe('')
  expect(state().phase).toBe('ready')
}

beforeAll(async () => { await loadEditorKernel() }, 30000)
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  loadRule.mockReset().mockImplementation(async id => serverRule(id))
  getTemplate.mockReset().mockImplementation(async id => ({ default: template(id) }))
  engine.rerenderWithStatus.mockReset().mockResolvedValue({ status: 'committed' })
  engine.switchTemplate.mockReset().mockResolvedValue(true)
})
afterEach(() => { ctl?.dispose() })

it('打开账号以路径为准，规则还在路上就能上传，Word 解包和规则就绪信号交给引擎', async () => {
  const pending = deferred<ReturnType<typeof serverRule>>()
  loadRule.mockReturnValueOnce(pending.promise)
  const startup = open()
  await waitFor(() => expect(loadRule).toHaveBeenCalledWith('fbif'))
  expect(state().account?.id).toBe('fbif')
  expect(location.search).toBe('')
  expect(state().rule.state).toBe('loading')
  const file = new File(['正文'], '文章.md')
  ctl.uploadFiles([file])
  expect(engine.uploadFiles).toHaveBeenCalledWith([file])
  expect(typeof runtime.JSZip.loadAsync).toBe('function')
  // 首次调用 JSZip.loadAsync 按需动态加载真 JSZip，且可正常解包 zip 字节
  const { default: RealJSZip } = await import('jszip')
  const sampleZip = new RealJSZip()
  sampleZip.file('hello.txt', 'ok')
  const buf = await sampleZip.generateAsync({ type: 'uint8array' })
  const parsed = await runtime.JSZip.loadAsync(buf)
  expect(await parsed.file('hello.txt')?.async('string')).toBe('ok')
  const ready = vi.fn()
  window.addEventListener('fbif:rules-ready', ready, { once: true })
  pending.resolve(serverRule('fbif'))
  await startup
  await runtime._activeRuleReadyPromise
  expect(ready).toHaveBeenCalledOnce()
  expect(state().rule.state).toBe('resolved')
})

it('FoodTalks 收到后台规则变更后用新颜色和自定义行为重排，也能从本机读回这套规则', async () => {
  await open('/ft/ft-default', 'ft')
  await runtime._activeRuleReadyPromise
  const { SITE_BOTTOM_BLOCKS_DEFAULT } = await loadEditorKernel()
  const behavior = { author_regex: '^署名[：:]', lists: { wechat_trailer_markers: ['自定义尾标'] } }
  const preset = {
    ...serverRule('ft-default', 2).preset,
    id: 'website-custom', baseline_id: 'ft-default-v1', rule_family: 'foodtalks-site',
    config: { font_size: '16', tip_title_color: '#123456', modules: { bottom_blocks: SITE_BOTTOM_BLOCKS_DEFAULT } }, behavior,
  }
  loadRule.mockResolvedValueOnce({ source: 'server', preset })
  engine.rerenderWithStatus.mockClear()
  emitRulesChanged({ accountID: 'ft-default' })
  await runtime._activeRuleReadyPromise

  expect(activeHost.engineConfig()).toMatchObject({
    tip_title_color: '#123456', modules: { bottom_blocks: expect.any(Object) },
  })
  expect(activeHost.engineConfig().modules).not.toHaveProperty('fbif_footer')
  expect(activeHost.engineConfig().behavior).toEqual(behavior)
  expect(engine.rerenderWithStatus).toHaveBeenCalledOnce()
  const cached = (await loadEditorKernel()).ruleModule.loadLocalRulePreset('ft-default')
  expect(cached).toMatchObject({ id: preset.id, config: { tip_title_color: '#123456' } })
  expect(cached.behavior).toEqual(behavior)
})

it('先切系列再切另一个账号，只提交最新的菜单、地址和规则，晚到的模板不进引擎', async () => {
  await open()
  await runtime._activeRuleReadyPromise
  const late = deferred<{ default: Template }>()
  getTemplate.mockReturnValueOnce(late.promise)
  ctl.switchAccount('foodtalks-series')
  expect(state().account?.id).toBe('fbif')
  expect(location.pathname).toBe('/mp/fbif')
  ctl.switchAccount('wowfood')
  await runtime._activeRuleReadyPromise
  late.resolve({ default: template('foodtalks-series') })
  await late.promise
  expect(state().account?.id).toBe('wowfood')
  expect(location.pathname).toBe('/mp/wowfood')
  expect(runtime._activeConfig.preset.id).toBe('wowfood')
  expect(engine.switchTemplate).not.toHaveBeenCalled()
})

it('系列模板已经装上、规则还没有返回时再换账号失败，回滚到最后成功的账号', async () => {
  await open()
  await runtime._activeRuleReadyPromise
  const series = deferred<ReturnType<typeof serverRule>>()
  loadRule.mockReturnValueOnce(series.promise)
  ctl.switchAccount('foodtalks-series')
  const seriesReady = runtime._activeRuleReadyPromise
  await waitFor(() => expect(loadRule).toHaveBeenCalledWith('foodtalks-series'))
  expect(engine.switchTemplate.mock.calls.at(-1)?.[0].id).toBe('foodtalks-series')
  loadRule.mockRejectedValueOnce(new Error('新账号的规则暂时读不到'))
  ctl.switchAccount('wowfood')
  await waitFor(() => expect(toast).toHaveBeenCalled())
  series.resolve(serverRule('foodtalks-series'))
  await seriesReady
  expect(engine.switchTemplate.mock.calls.at(-1)?.[0].id).toBe('fbif')
  expect(state().account?.id).toBe('fbif')
  expect(runtime._activeConfig.preset.id).toBe('fbif')
  expect(location.pathname).toBe('/mp/fbif')
})

it.each(['article-previewed', 'article-restored'])('空首页不读取推荐卡片，收到 %s 时才恢复本篇卡片', async event => {
  await open()
  const cards = ctl.mp()!.moreArticles()!
  expect(cards.view()).toHaveLength(0)
  window.dispatchEvent(new Event('fbif:more-articles-reset'))
  expect(cards.view()).toHaveLength(0)
  window.dispatchEvent(new Event('fbif:' + event))
  expect(cards.view().length).toBeGreaterThan(0)
})

it.each(['article-restored', 'article-text-ready'])('FoodTalks 手填的文章信息随草稿存，草稿放回来（%s）原样在', async event => {
  await open('/ft/ft-default', 'ft')
  await runtime._activeRuleReadyPromise
  window.dispatchEvent(new CustomEvent('fbif:article-input-started', { detail: { source: 'file', file: '稿.docx' } }))
  const meta = { title: '手填标题', author: '手填作者', summary: '手填摘要', tags: ['一个很长很长的标签'] }
  ctl.site()!.setTitle(meta.title)
  ctl.site()!.setAuthor(meta.author)
  ctl.site()!.setSummary(meta.summary)
  ctl.site()!.setTags(meta.tags)
  const captureSnapshot = vi.spyOn(engine, 'captureSnapshot').mockReturnValue({ schema_version: 1, closure_state: {}, dom: { preview_visible: true } } as never)
  ctl.dispose()
  captureSnapshot.mockRestore()
  const key = Object.keys(sessionStorage).find(name => name.startsWith('fbif_draft:ft:'))!
  const saved = JSON.parse(sessionStorage.getItem(key)!).editor_snapshot
  sessionStorage.clear()

  await open('/ft/ft-default', 'ft')
  expect(state().site?.meta.author).not.toBe(meta.author)
  window.dispatchEvent(new CustomEvent('fbif:' + event, { detail: { snapshot: saved } }))
  expect(state().site?.meta).toEqual(meta)
  // 正常排完一篇只有正文的稿也发 text-ready，不带快照，不能把手填的冲掉
  window.dispatchEvent(new CustomEvent('fbif:article-text-ready', { detail: { title: '', stats: '' } }))
  expect(state().site?.meta).toEqual(meta)
})

it.each(['模板读取失败', '模板已写入后失败', '预览未提交'])('%s 回滚到刚保存的规则、模板和账号，修复后能重试', async failure => {
  await open()
  await runtime._activeRuleReadyPromise
  loadRule.mockResolvedValueOnce(serverRule('fbif', 2))
  await ctl.retryRules()
  await runtime._activeRuleReadyPromise
  if (failure === '模板读取失败') getTemplate.mockRejectedValueOnce(new Error(failure))
  if (failure === '模板已写入后失败') engine.switchTemplate.mockRejectedValueOnce(new Error(failure))
  if (failure === '预览未提交') engine.rerenderWithStatus.mockResolvedValueOnce({ status: 'failed' })
  ctl.switchAccount('foodtalks-series')
  await waitFor(() => expect(toast).toHaveBeenCalled())
  expect(state().account?.id).toBe('fbif')
  expect(location.pathname).toBe('/mp/fbif')
  expect(runtime._activeConfig.preset).toMatchObject({ id: 'fbif', version: 2 })
  expect(engine.switchTemplate.mock.calls.at(-1)?.[0].id).toBe('fbif')
  ctl.switchAccount('foodtalks-series')
  await waitFor(() => expect(state().account?.id).toBe('foodtalks-series'))
  expect(location.pathname).toBe('/mp/foodtalks-series')
})

it('导入区先选账号和载体，粘贴追加文字直接排，复制只在顶栏，成功后才给后台链接', async () => {
  history.replaceState(null, '', '/mp/fbif')
  render(<UserContext.Provider value={user}><App /></UserContext.Provider>)
  const input = await screen.findByRole('textbox', { name: '导入内容' })
  const selector = screen.getByRole('combobox')
  const sticker = screen.getByRole('radio', { name: '贴图' })
  expect(selector.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(sticker.closest('.ed-account-row')?.contains(selector)).toBe(true)
  // 没有侧边栏、左栏也不能收起：头像放在左栏左下角，顶栏右上角只在有正文时放操作按钮（空态无按钮、无头像）
  expect(screen.queryByRole('complementary', { name: '侧边栏' })).toBeNull()
  expect(screen.queryByRole('button', { name: /收起|展开/ })).toBeNull()
  expect(within(screen.getByRole('banner')).queryByRole('button', { name: '测试编辑' })).toBeNull()
  expect(within(screen.getByRole('banner')).queryByRole('button', { name: /复制/ })).toBeNull()
  expect(within(screen.getByRole('complementary')).getByRole('button', { name: '测试编辑' })).toBeTruthy()
  fireEvent.change(input, { target: { value: '原稿' } })
  fireEvent.paste(input, { clipboardData: { files: [], getData: (type: string) => type === 'text/plain' ? '补充' : '' } })
  expect(engine.handleText).toHaveBeenCalledWith('原稿补充', expect.objectContaining({ source: 'clipboard' }))
  expect(screen.queryByRole('button', { name: '导入排版' })).toBeNull()
  act(() => activeHost.set({ view: 'article', progress: { visible: true, percent: 37, text: '正在导入', complete: false } }))
  const progress = screen.getByRole('progressbar', { name: '导入进度' })
  expect(progress.getAttribute('aria-valuenow')).toBe('37')
  const copy = screen.getByRole('button', { name: '复制全文' })
  expect(screen.getByRole('banner').contains(copy)).toBe(true)
  const openWindow = vi.spyOn(window, 'open').mockImplementation(() => null)
  try {
    expect(screen.queryByRole('link', { name: /公众号后台/ })).toBeNull()
    fireEvent.click(copy)
    expect(engine.copyContent).toHaveBeenCalledOnce()
    expect(openWindow).not.toHaveBeenCalled()
    act(() => activeHost.set({ copy: { tone: 'success', label: '已复制', missing: 0, at: 1 } }))
    expect(screen.getByRole('link', { name: /公众号后台/ }).getAttribute('href')).toMatch(/^https:\/\/mp\.weixin\.qq\.com/)
  } finally {
    openWindow.mockRestore()
  }
})

// 真用检查 2026-12-10：去后台改规则再回来，稿子没了。编辑页只藏不拆，回来稿子还在、后台改的规则照样套上。
it('排好的稿子去后台改规则再回来，稿子还在，复制回到顶栏，按新规则重排', async () => {
  history.replaceState(null, '', '/mp/fbif')
  const admin = { ...user, capabilities: { ...user.capabilities, rule_admin: true } }
  const request = vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise<Response>(() => {}))
  try {
    render(<UserContext.Provider value={admin}><App /></UserContext.Provider>)
    const input = await screen.findByRole('textbox', { name: '导入内容' })
    await runtime._activeRuleReadyPromise
    fireEvent.change(input, { target: { value: '手上这篇' } })
    act(() => activeHost.set({ view: 'article', title: '排好的稿子' }))
    const banner = screen.getByRole('banner')
    expect(within(banner).getByRole('button', { name: '复制全文' })).toBeTruthy()

    act(() => openSection('admin/rules'))
    expect(location.pathname).toBe('/admin/rules')
    expect(within(banner).queryByRole('button', { name: '复制全文' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: '导入内容' })).toBeNull()
    act(() => emitRulesChanged({ accountID: 'fbif' }))
    await runtime._activeRuleReadyPromise

    act(() => openSection('editor'))
    expect(location.pathname).toBe('/mp/fbif')
    expect(engine.destroy).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: '导入内容' })).toBe(input)
    expect((input as HTMLTextAreaElement).value).toBe('手上这篇')
    expect(within(banner).getByRole('button', { name: '复制全文' })).toBeTruthy()
    await waitFor(() => expect(engine.rerenderWithStatus).toHaveBeenCalled())
  } finally {
    request.mockRestore()
  }
})

it('粘贴飞书文档后还在等任务创建，先显示当前步骤，分母未知时隐藏百分比', async () => {
  history.replaceState(null, '', '/mp/fbif')
  const editor = { ...user, auth_mode: 'feishu', capabilities: { ...user.capabilities, feishu_documents: true } }
  render(<UserContext.Provider value={editor}><App /></UserContext.Provider>)
  const input = await screen.findByRole('textbox', { name: '导入内容' })
  const job = deferred<Response>()
  const request = vi.spyOn(globalThis, 'fetch').mockReturnValue(job.promise)
  try {
    fireEvent.paste(input, { clipboardData: { files: [], getData: (type: string) =>
      type === 'text/plain' ? 'https://demo.feishu.cn/docx/example1234' : '' } })
    await screen.findByText('正在创建飞书导入任务…')
    expect(request).toHaveBeenCalledWith(expect.stringContaining('/api/feishu/docs/export/jobs'), expect.objectContaining({ method: 'POST' }))
    expect(screen.queryByText(/^\d+%$/)).toBeNull()
    expect(screen.queryByRole('progressbar')?.getAttribute('aria-valuenow')).toBeFalsy()
  } finally {
    await act(async () => { job.resolve(Response.json({ error: '测试结束' }, { status: 400 })); await job.promise })
    request.mockRestore()
  }
})

it('旧切换正在回滚时选新账号，旧模板迟到不覆盖新账号', async () => {
  await open()
  await runtime._activeRuleReadyPromise
  const rollback = deferred<{ default: Template }>()
  getTemplate.mockResolvedValueOnce({ default: template('foodtalks-series') }).mockReturnValueOnce(rollback.promise)
  loadRule.mockRejectedValueOnce(new Error('系列规则读不到'))
  ctl.switchAccount('foodtalks-series')
  await waitFor(() => expect(getTemplate).toHaveBeenCalledTimes(3))
  ctl.switchAccount('wowfood')
  await runtime._activeRuleReadyPromise
  const switches = engine.switchTemplate.mock.calls.length
  rollback.resolve({ default: template('fbif') })
  await waitFor(() => expect(toast).toHaveBeenCalled())
  expect(engine.switchTemplate).toHaveBeenCalledTimes(switches)
  expect(state().account?.id).toBe('wowfood')
  expect(runtime._activeConfig.preset.id).toBe('wowfood')
  expect(location.pathname).toBe('/mp/wowfood')
})

it('目标模板和原模板都读不到时锁住编辑器，不能继续换账号', async () => {
  await open()
  await runtime._activeRuleReadyPromise
  getTemplate.mockRejectedValueOnce(new Error('目标读不到')).mockRejectedValueOnce(new Error('原模板读不到'))
  ctl.switchAccount('foodtalks-series')
  await waitFor(() => expect(state().fatal).toContain('原账号模板回滚失败'))
  const requests = loadRule.mock.calls.length
  ctl.switchAccount('wowfood')
  await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringContaining('不可继续编辑')))
  expect(loadRule).toHaveBeenCalledTimes(requests)
})

it('系列模板加载中切到贴图时只装贴图，切回文章后装新账号的模板', async () => {
  await open()
  await runtime._activeRuleReadyPromise
  const late = deferred<{ default: Template }>()
  getTemplate.mockReturnValueOnce(late.promise)
  ctl.switchAccount('foodtalks-series')
  void ctl.mp()!.selectCarrier('sticker')
  await waitFor(() => expect(engine.switchTemplate.mock.calls.at(-1)?.[0].id).toBe('sticker'))
  late.resolve({ default: template('foodtalks-series') })
  await waitFor(() => expect(state().account?.id).toBe('foodtalks-series'))
  expect(engine.switchTemplate.mock.calls.map(([t]) => t.id)).not.toContain('foodtalks-series')
  void ctl.mp()!.selectCarrier('article')
  await waitFor(() => expect(engine.switchTemplate.mock.calls.at(-1)?.[0].id).toBe('foodtalks-series'))
})

it('FoodTalks 账号菜单只列 4 个公众号 + FoodTalks，处于 ft-series 时菜单仍选中 FoodTalks，版式在排版设置卡中切换且排在文章顶部信息之前', async () => {
  const { SITE_BOTTOM_BLOCKS_DEFAULT } = await loadEditorKernel()
  loadRule.mockImplementation(async id => ({
    source: 'server',
    preset: {
      id,
      rule_account_id: id,
      version: 1,
      config: { font_size: '16', modules: { bottom_blocks: SITE_BOTTOM_BLOCKS_DEFAULT } },
    },
  }))
  history.replaceState(null, '', '/ft/ft-series')
  render(<UserContext.Provider value={user}><App /></UserContext.Provider>)
  await screen.findByRole('textbox', { name: '导入内容' })
  await runtime._activeRuleReadyPromise

  // 还没排版文章时左栏干净：不出文章顶部信息、排版设置与底部拖尾
  expect(screen.queryByRole('region', { name: '文章顶部信息' })).toBeNull()
  expect(screen.queryByRole('button', { name: /排版设置/ })).toBeNull()

  // 左上角账号下拉只展示 5 个顶层账号，当前显示 FoodTalks
  const accountSelect = document.querySelector<HTMLElement>('.ed-account-select')!
  expect(accountSelect.textContent).toContain('FoodTalks')
  const selector = accountSelect.querySelector<HTMLElement>('.lark-select__selector')!
  fireEvent.mouseDown(selector)
  const items = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('.lark-select__list__item')]
    expect(found.length).toBeGreaterThan(0)
    return found
  })
  expect(items.map(o => o.textContent)).toEqual([
    'FBIF食品饮料创新',
    'FoodTalks什么是系列',
    'WowFood爆品超市',
    'FoodTalks食品资讯',
    'FoodTalks',
  ])
  expect(items.some(o => o.textContent?.includes('项目推文'))).toBe(false)
  fireEvent.mouseDown(selector)

  // 排好文章后出现排版设置（默认折叠在文章顶部信息上方）与文章顶部信息；展开即可切换版式
  act(() => activeHost.set({ view: 'article', title: '什么是益生菌' }))
  const settingsToggle = await screen.findByRole('button', { name: /排版设置/ })
  const meta = await screen.findByRole('region', { name: '文章顶部信息' })
  expect(settingsToggle.compareDocumentPosition(meta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  fireEvent.click(settingsToggle)
  const settings = await screen.findByRole('region', { name: '排版设置' })

  // 版式单选在「排版设置」卡里，不在首行账号栏，也不被关拖尾藏住
  const seriesRadio = within(settings).getByRole('radio', { name: '什么是系列' }) as HTMLInputElement
  const regularRadio = within(settings).getByRole('radio', { name: '常规资讯' }) as HTMLInputElement
  expect(seriesRadio.checked).toBe(true)
  expect(regularRadio.closest('.ed-account-row')).toBeNull()

  fireEvent.click(regularRadio)
  await waitFor(() => expect(location.pathname).toBe('/ft/ft-default'))
  expect(regularRadio.checked).toBe(true)

  fireEvent.click(seriesRadio)
  await waitFor(() => expect(location.pathname).toBe('/ft/ft-series'))
  expect(seriesRadio.checked).toBe(true)
})

it('FoodTalks 导入来源号为 FBIF食品创新展 自动命中项目推文，且可通过排版设置里的拖尾方案切到常规拖尾与简版拖尾', async () => {
  const { SITE_BOTTOM_BLOCKS_DEFAULT } = await loadEditorKernel()
  loadRule.mockImplementation(async id => ({
    source: 'server',
    preset: {
      id,
      rule_account_id: id,
      version: 1,
      config: { font_size: '16', modules: { bottom_blocks: SITE_BOTTOM_BLOCKS_DEFAULT } },
    },
  }))
  history.replaceState(null, '', '/ft/ft-default')
  render(<UserContext.Provider value={user}><App /></UserContext.Provider>)
  await screen.findByRole('textbox', { name: '导入内容' })
  await runtime._activeRuleReadyPromise

  act(() => {
    window.dispatchEvent(new CustomEvent('fbif:article-input-started', {
      detail: { source: 'blocks', origin: 'url-import', title: 'FBIF2026', sourceName: 'FBIF食品创新展', provenance: { original: true }, isRepost: true },
    }))
    activeHost.set({ view: 'article', title: 'FBIF2026' })
  })
  fireEvent.click(await screen.findByRole('button', { name: /排版设置/ }))
  fireEvent.click(await screen.findByRole('button', { name: /文章底部拖尾/ }))
  const settings = await screen.findByRole('region', { name: '排版设置' })
  const trailer = await screen.findByRole('region', { name: '文章底部拖尾' })

  expect(within(settings).getByText('自动（项目推文）')).toBeTruthy()
  expect(within(trailer).getByRole('switch', { name: '提示声明' }).getAttribute('aria-checked')).toBe('false')
  expect(within(trailer).getByRole('switch', { name: '关注FBIF食品创新展' }).getAttribute('aria-checked')).toBe('true')
  expect(within(trailer).getByRole('switch', { name: '关注FBIF食品饮料创新公众号' }).getAttribute('aria-checked')).toBe('true')

  const presetCombo = within(settings).getByRole('combobox', { name: '拖尾方案' })
  await chooseOption(presetCombo, '常规拖尾')
  await waitFor(() => expect(within(trailer).getByRole('switch', { name: '提示声明' }).getAttribute('aria-checked')).toBe('true'))
  expect(within(trailer).getByRole('switch', { name: '商务合作' })).toBeTruthy()

  await chooseOption(presetCombo, '简版拖尾')
  await waitFor(() => expect(within(trailer).getByRole('switch', { name: '加入微信群' }).getAttribute('aria-checked')).toBe('false'))
  expect(engine.rerenderWithStatus).toHaveBeenCalled()
})

it('左下角账号入口展示姓名而不止头像，点击向上弹出完整身份信息与操作菜单', async () => {
  history.replaceState(null, '', '/ft/ft-default')
  const adminUser = {
    ...user,
    name: '郑测试',
    email: 'zheng@fbif.com',
    role: 'super_admin',
    capabilities: { ...user.capabilities, rule_admin: true, rule_super_admin: true },
  }
  render(<UserContext.Provider value={adminUser}><App /></UserContext.Provider>)
  await screen.findByRole('textbox', { name: '导入内容' })

  const trigger = screen.getByRole('button', { name: '郑测试' })
  expect(trigger.textContent).toContain('郑测试')
  expect(trigger.textContent).toContain('超级管理员')
  expect(trigger.querySelector('svg')).toBeNull()
  expect(trigger.getAttribute('aria-expanded')).toBe('false')

  fireEvent.click(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  expect(await screen.findByText('zheng@fbif.com')).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: '规则后台' })).toBeTruthy()
  expect(screen.getByRole('menuitem', { name: '退出登录' })).toBeTruthy()
})
