// 页面刚打开、规则还没回来就导新稿：真控制层接真引擎。传的文件、链接、飞书文档要等规则，排在旧草稿后面导，
// 和加载完再导一样；贴的字马上出来，旧草稿就不放了。草稿模块自己的走法见 tests/session-restore-importing.test.mjs。
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { CurrentUser } from '../src/lib/auth'
import { clearChannelHandoff, takeChannelHandoff } from '../src/editor/channel-handoff'
import { createEditorController, type EditorController } from '../src/editor/controller'
import { loadEditorKernel, type EditorKernel, type EngineApi, type EngineHost, type Template } from '../src/editor/kernel'
import { useSitePublish, type SitePublishController } from '../src/editor/site-publish'
import { useStore } from '../src/lib/store'
import { kernelFromPublic } from './admin-harness'

const OLD = '旧稿'
const NEW = '新稿'
const LINK = 'https://example.com/a'
const FEISHU_LINK = 'https://demo.feishu.cn/docx/example1234'
const FEISHU_JOB = '/api/feishu/docs/export/jobs'
const WAITING = '正在加载排版规则...'
const withPicture = NEW + '\n\n![](https://example.com/a.png)'
const badWord = () => new File(['不是 Word'], '新稿.docx')
const markdown = (text: () => Promise<string>) => Object.assign(new File([NEW], '新稿.md'), { text: vi.fn(text) })
const newArticle = () => markdown(async () => NEW)
const user = { auth_mode: 'feishu', capabilities: { feishu_documents: true } } as CurrentUser
const heldRules = new Map<string, Promise<void>>()
let ruleConfig = {}
let ctl: EditorController
let engine: EngineApi
let body: HTMLElement
let opening: Promise<void>
/** 每次开始导新稿时，预览里是什么。 */
let startedOver: string[]
let requests: string[] = []
let inputStarted: string

vi.mock('../src/lib/kernel', async original => ({
  ...(await original<object>()),
  kernelStyle: async () => {},
  buildInfo: async () => ({ info: {}, rawBuildId: 'now', buildId: 'now', isDev: false }),
  loadVersionInfo: async () => ({ build: 'next' }),
  kernel: async (path: string) => {
    if (path.startsWith('templates/')) {
      const id = path.slice('templates/'.length, -3)
      return { default: {
        id, formats: ['.docx', '.md'], bodyOnly: true, copyTarget: id === 'foodtalks-site' ? 'foodtalks-cms' : '',
        processBlocks: ({ blocks }: { blocks: { runs: { text: string }[] }[] }) => ({
          lines: blocks.map(b => `<p>${b.runs.map(run => run.text).join('')}</p>`), imgN: 0, headingN: 0,
        }),
        processMd: (text: string) => ({ lines: [`<p>${text}</p>`], imgN: 0, headingN: 0 }),
      } }
    }
    const mod = await kernelFromPublic<EditorKernel>(path)
    if (path === 'editor-session.js') return { ...mod, initApp: (t: Template, h: EngineHost) => (engine = mod.initApp(t, h)) }
    if (path === 'rule-presets.js') return { ...mod,
      loadActiveRulePreset: async (id: string) => {
        await heldRules.get(id)
        return { source: 'server', preset: { id, rule_account_id: id, version: 1, config: ruleConfig } }
      },
    }
    return mod
  },
}))

const chrome = () => ctl.store.get().chrome!

function hold() {
  let release!: () => void
  const wait = new Promise<void>(done => { release = done })
  return { wait, release }
}

/** 打开编辑页，停在取规则那一步（没扣住就接着加载完）。前一次开着的先离开，没排完的稿存成草稿。 */
async function open(path: string) {
  cleanup()
  ctl?.dispose()
  history.replaceState(null, '', path)
  ctl = createEditorController({ channel: path.startsWith('/ft/') ? 'ft' : 'mp', user, toast: vi.fn() })
  const previewScroll = document.createElement('div')
  body = previewScroll.appendChild(document.createElement('div'))
  opening = ctl.start({ contentArea: body, previewScroll })
  await waitFor(() => expect(ctl.store.get().rule.state).not.toBe('unresolved'))
  startedOver = []
  requests = []
}

async function openLoaded(path: string) {
  await open(path)
  await opening
}

async function switchTo(account: string) {
  ctl.switchAccount(account)
  await waitFor(() => expect(location.pathname).toBe('/mp/' + account))
}

/** 扣住这个账号的规则再打开，返回的 rulesArrive 放行并等页面加载完。 */
async function openWaitingForRules(path: string) {
  const account = path.split('/').pop()!
  const rules = hold()
  heldRules.set(account, rules.wait)
  await open(path)
  return async () => {
    heldRules.delete(account)
    rules.release()
    await opening
  }
}

function pasteText(text: string) {
  ctl.input(text)
  ctl.submit()
}

async function leaveOldDraft(path: string) {
  await openLoaded(path)
  pasteText(OLD)
  await waitFor(() => expect(body.textContent).toBe(OLD))
}

/** 有一份旧草稿，页面重新打开了，还在等规则。 */
async function reopenWaiting(path = '/mp/fbif') {
  await leaveOldDraft(path)
  return openWaitingForRules(path)
}

const noteStart = () => startedOver.push(body.textContent!)

async function serve(url: string) {
  // 复制要用的样式表，内核一加载就开始读。
  if (url.includes('wx-theme.css')) return new Response(['wx-leaf', 'wx-t', 'wx-bold', 'wx-a'].map(name => `.${name}{margin:0}`).join(''))
  requests.push(url)
  if (url.endsWith('/api/fetch-article')) return Response.json({ title: '', blocks: ['导语', NEW].map(text => ({ k: 'txt', runs: [{ type: 'txt', text }] })) })
  if (url.endsWith(FEISHU_JOB)) return Response.json({ job_id: 'job', state: 'completed', version: 1 })
  if (url.endsWith('/result')) return new Response('不是 Word')
  return Response.json({ error: '没有这个接口' }, { status: 404 })
}

beforeAll(async () => {
  vi.stubGlobal('fetch', serve)
  inputStarted = (await loadEditorKernel()).EDITOR_EVENTS.inputStarted
  window.addEventListener(inputStarted, noteStart)
}, 30000)
beforeEach(() => {
  // jsdom 的 File 没有 text()。
  vi.stubGlobal('File', class extends File {
    text() {
      const reader = new FileReader()
      reader.readAsText(this)
      return new Promise<string>(done => { reader.onload = () => done(reader.result as string) })
    }
  })
  vi.stubGlobal('fetch', serve)
})
afterEach(() => {
  ctl.dispose()
  heldRules.clear()
  ruleConfig = {}
  clearChannelHandoff()
  sessionStorage.clear()
  localStorage.clear()
  history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

for (const [name, path] of [['公众号', '/mp/fbif'], ['FoodTalks', '/ft/ft-default']]) {
  for (const [what, bring] of [
    ['传的文件', () => ctl.uploadFiles([newArticle()])],
    ['贴的链接', () => pasteText(LINK)],
    ['贴的带图文字', () => pasteText(withPicture)],
  ] as const) {
    it(name + '：等规则时' + what + '，说在等，旧草稿放好了再导，再打开是新稿', async () => {
      const rulesArrive = await reopenWaiting(path)
      bring()
      expect(chrome()).toMatchObject({ view: 'empty', progress: { visible: true, text: WAITING } })
      expect(startedOver).toEqual([])
      expect(requests).toEqual([])
      await rulesArrive()
      await waitFor(() => expect(body.textContent).toContain(NEW))
      expect(startedOver).toEqual([OLD])
      expect(chrome()).toMatchObject({ error: '', progress: { visible: false } })
      if (what === '贴的链接') expect(chrome().input.text).toBe(LINK)
      await openLoaded(path)
      expect(body.textContent).toContain(NEW)
    })
  }

  it(name + '：等规则时贴的字马上出来，旧草稿不盖上去，再打开还是新稿', async () => {
    const rulesArrive = await reopenWaiting(path)
    pasteText(NEW)
    await waitFor(() => expect(body.textContent).toBe(NEW))
    await rulesArrive()
    expect(body.textContent).toBe(NEW)
    await openLoaded(path)
    expect(body.textContent).toBe(NEW)
  })

  it(name + '：等规则时传的 Word 打不开，旧草稿还在，看得到原因和文件名', async () => {
    const rulesArrive = await reopenWaiting(path)
    ctl.uploadFiles([badWord()])
    await rulesArrive()
    await waitFor(() => expect(chrome().error).toContain('排版失败'))
    expect(body.textContent).toBe(OLD)
    expect(chrome().file).toMatchObject({ name: '新稿.docx' })
    await openLoaded(path)
    expect(body.textContent).toBe(OLD)
  })
}

it('等规则时传的文件，页面画完旧草稿才开始导：哪些字是手改的记在页面里，早了就记不上', async () => {
  const rulesArrive = await reopenWaiting('/ft/ft-default')
  const Page = () => <>{useStore(ctl.store, s => s.phase)}</>
  const { container } = render(<Page />)
  const drawn = vi.fn(() => container.textContent)
  window.addEventListener(inputStarted, drawn, { once: true })
  ctl.uploadFiles([newArticle()])
  await rulesArrive()
  expect(drawn).toHaveReturnedWith('ready')
})

it('等规则时选了飞书文档，Word 先取回来，旧草稿放好了才交给引擎；中间取消了就不交', async () => {
  for (const cancel of [false, true]) {
    const rulesArrive = await reopenWaiting()
    const handleFile = vi.spyOn(engine, 'handleFile').mockImplementation(async () => { noteStart(); return true })
    pasteText(FEISHU_LINK)
    await waitFor(() => expect(ctl.store.get().feishu.selection?.status).toBe('Word 已生成，正在排版…'))
    if (cancel) ctl.feishuCancel()
    expect(handleFile).not.toHaveBeenCalled()
    await rulesArrive()
    await waitFor(() => expect(ctl.store.get().feishu.selection).toBeNull())
    expect(startedOver).toEqual(cancel ? [] : [OLD])
  }
})

for (const [what, act, shown] of [
  ['贴了别的字', () => pasteText('另一篇'), '另一篇'],
  ['又传了一份', () => ctl.uploadFiles([markdown(async () => '另一份')]), '另一份'],
  ['清了稿', () => ctl.clear(), ''],
  ['换了账号', () => switchTo('wowfood'), ''],
  ['选了飞书文档，没导成', () => pasteText(FEISHU_LINK), OLD],
] as const) {
  it('等规则时传了文件，' + what + '，先传的那份不导', async () => {
    const rulesArrive = await reopenWaiting()
    const dropped = newArticle()
    ctl.uploadFiles([dropped])
    await act()
    await rulesArrive()
    await waitFor(() => expect(ctl.store.get().feishu.selection).toBeNull())
    await waitFor(() => expect(body.textContent).toBe(shown))
    expect(chrome().progress.visible).toBe(false)
    expect(dropped.text).not.toHaveBeenCalled()
  })
}

for (const first of ['换到的', '原来的']) {
  it('等规则时正在换账号又传了文件，' + first + '账号规则先到：换好了马上导，不耽误换', async () => {
    const rulesArrive = await reopenWaiting()
    const target = hold()
    heldRules.set('wowfood', target.wait)
    ctl.switchAccount('wowfood')
    ctl.uploadFiles([newArticle()])
    if (first === '原来的') await rulesArrive()
    expect(startedOver).toEqual([])
    target.release()
    await waitFor(() => expect(body.textContent).toBe(NEW))
    expect(location.pathname).toBe('/mp/wowfood')
  })
}

it('等规则时正在换账号，传了文件又离开编辑页：规则到了也不再导', async () => {
  await reopenWaiting()
  const target = hold()
  heldRules.set('wowfood', target.wait)
  ctl.switchAccount('wowfood')
  ctl.uploadFiles([newArticle()])
  ctl.dispose()
  target.release()
  await new Promise(done => setTimeout(done))
  expect(startedOver).toEqual([])
})

it('等规则时账号没换成，又传了文件：说清要重试，不一直显示在等', async () => {
  await reopenWaiting()
  heldRules.set('wowfood', Promise.reject(new Error('没换成')))
  ctl.switchAccount('wowfood')
  ctl.uploadFiles([newArticle()])
  await waitFor(() => expect(chrome().error).toContain('重试加载'))
  expect(chrome().progress.visible).toBe(false)
})

it('等规则时飞书文档还没取回来又传了文件，飞书那篇当场作废，导的是文件', async () => {
  const rulesArrive = await reopenWaiting()
  pasteText(FEISHU_LINK)
  ctl.uploadFiles([newArticle()])
  expect(ctl.store.get().feishu.selection).toBeNull()
  expect(chrome().progress).toMatchObject({ visible: true, text: WAITING })
  await rulesArrive()
  await waitFor(() => expect(body.textContent).toBe(NEW))
  expect(startedOver).toEqual([OLD])
})

it('等规则时拖了格式不对的，当场说清，不顶掉已经传的那份', async () => {
  const rulesArrive = await reopenWaiting()
  const dropPicture = () => ctl.uploadFiles([new File([''], '图.png')])
  dropPicture()
  ctl.uploadFiles([newArticle()])
  expect(chrome().error).toBe('')
  dropPicture()
  expect(chrome().error).toContain('请上传')
  await rulesArrive()
  await waitFor(() => expect(body.textContent).toBe(NEW))
})

it('没有旧草稿，等规则时贴的链接抓不到，说清原因，不再显示在等', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ error: '抓不到' }, { status: 502 }))
  const rulesArrive = await openWaitingForRules('/mp/fbif')
  pasteText(LINK)
  expect(chrome().progress).toMatchObject({ visible: true, text: WAITING })
  await rulesArrive()
  await waitFor(() => expect(chrome().error).toContain('抓不到'))
  expect(chrome().progress.visible).toBe(false)
})

it('等规则时传了文件，正好发了新版本：先问要不要刷新，不自己刷掉', async () => {
  await reopenWaiting()
  ctl.uploadFiles([newArticle()])
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => expect(ctl.store.get().update).toBeTypeOf('function'))
})

it('等规则时在导入框里打了字：旧草稿放回来，刚打的字还在', async () => {
  const rulesArrive = await reopenWaiting()
  ctl.input('刚打的字')
  await rulesArrive()
  expect(body.textContent).toBe(OLD)
  expect(chrome().input.text).toBe('刚打的字')
})

for (const [what, act] of [
  ['换成贴图', async () => {
    await ctl.mp()!.selectCarrier('sticker')
    expect(body.textContent).toBe(OLD)
    expect(ctl.articleSession().templateId).toBe('sticker')
  }],
  ['换到 FoodTalks', async () => {
    ctl.switchAccount('ft-default')
    expect(takeChannelHandoff('ft', 'ft-default')).toMatchObject({ kind: 'article', input: { payload: { blocks: [{ runs: [{ text: OLD }] }] } } })
  }],
] as const) {
  it('等规则时传的文件开始导了还没读完，' + what + '，用的是旧草稿', async () => {
    const rulesArrive = await reopenWaiting()
    const reading = hold()
    const file = markdown(async () => { await reading.wait; return NEW })
    ctl.uploadFiles([file])
    await rulesArrive()
    await waitFor(() => expect(file.text).toHaveBeenCalled())
    await act()
    reading.release()
  })
}

// 新稿从开始导到排出来之前，预览里还是旧稿：手填的标题、摘要和手改过的记号都得跟着旧稿。
const FILLED = { meta: { title: '手填标题', summary: '手填摘要' }, bodyEdited: true }
const expectFilled = () => {
  expect(body.textContent).toBe(OLD)
  expect(ctl.store.get().site).toMatchObject(FILLED)
}

function fill() {
  ctl.site()!.setTitle(FILLED.meta.title)
  ctl.site()!.setSummary(FILLED.meta.summary)
  ctl.site()!.setBodyEdited(true)
}

/** 开始传一份新稿，一直没读完。 */
async function uploadUnfinished(text = () => new Promise<string>(() => {})) {
  const file = markdown(text)
  ctl.uploadFiles([file])
  await waitFor(() => expect(file.text).toHaveBeenCalled())
}

/** 填过信息的旧稿，重新打开，等规则时传了新稿，规则到了还没读完。 */
async function importOverFilled() {
  await leaveOldDraft('/ft/ft-default')
  fill()
  const rulesArrive = await openWaitingForRules('/ft/ft-default')
  const importing = uploadUnfinished()
  await rulesArrive()
  await importing
}

/** 选了飞书文档，Word 交给引擎了，还没解开。 */
async function feishuUnfinished(onPicked = expectFilled) {
  const unzip = hold()
  const loadAsync = vi.fn(async () => { await unzip.wait; throw new Error('不是 Word') })
  vi.stubGlobal('JSZip', { loadAsync })
  pasteText(FEISHU_LINK)
  onPicked()
  await waitFor(() => expect(loadAsync).toHaveBeenCalled())
  return unzip.release
}

for (const [what, doing, done] of [
  ['就刷新', () => {}, false],
  ['又贴了带图的文字，也没导完', () => pasteText(withPicture), false],
  ['又贴了链接，还没抓回来', () => pasteText(LINK), true],
  ['又传了打不开的 Word', async () => {
    ctl.uploadFiles([badWord()])
    await waitFor(() => expect(chrome().error).toContain('排版失败'))
  }, true],
  ['又选了飞书文档，Word 还没解开就取消', async () => {
    await feishuUnfinished()
    ctl.feishuCancel()
  }, true],
  ['换了版式', async () => {
    ctl.switchAccount('ft-series')
    await waitFor(() => expect(location.pathname).toBe('/ft/ft-series'))
  }, true],
  ['换版式又没换成', async () => {
    heldRules.set('ft-series', Promise.reject(new Error('没换成')))
    ctl.switchAccount('ft-series')
    ctl.uploadFiles([newArticle()])
    await waitFor(() => expect(ctl.store.get().switching).toBe(false))
  }, true],
] as const) {
  it('FoodTalks：旧稿填过标题和摘要，新稿没导完，' + what + '，填的都在', async () => {
    await importOverFilled()
    await doing()
    if (done) expectFilled()
    await openLoaded(location.pathname)
    expectFilled()
  })
}

it('FoodTalks：旧稿填过标题和摘要，贴的带图文字没导完就换到公众号，再换回来，填的都在', async () => {
  await leaveOldDraft('/ft/ft-default')
  fill()
  pasteText(withPicture)
  for (const [account, path] of [['fbif', '/mp/fbif'], ['ft-default', '/ft/ft-default']]) {
    ctl.switchAccount(account)
    await openLoaded(path)
    await waitFor(() => expect(body.textContent).toBe(OLD))
  }
  expect(ctl.store.get().site).toMatchObject({ meta: FILLED.meta })
})

it('FoodTalks：新稿导到一半又改了旧稿的字，新稿出来不算手改过，没导成的话旧稿算', async () => {
  for (const fails of [false, true]) {
    await leaveOldDraft('/ft/ft-default')
    const reading = hold()
    const file = markdown(async () => { await reading.wait; if (fails) throw new Error('读不了'); return NEW })
    ctl.uploadFiles([file])
    ctl.site()!.setBodyEdited(true)
    reading.release()
    await waitFor(() => fails ? expect(chrome().error).toContain('读不了') : expect(body.textContent).toBe(NEW))
    expect(ctl.store.get().site!.bodyEdited).toBe(fails)
    ctl.clear()
  }
})

it('FoodTalks：新稿没导完时关了拖尾、改成转载、旧稿的预填也回来了；没导成的话，旧稿只多了预填', async () => {
  ruleConfig = { modules: { bottom_blocks: (await loadEditorKernel()).SITE_BOTTOM_BLOCKS_DEFAULT } }
  await openLoaded('/ft/ft-default')
  ctl.uploadFiles([markdown(async () => OLD)])
  await waitFor(() => expect(body.textContent).toContain(OLD))
  body.querySelector('p')!.textContent = '手改的字'
  // 测试用的模板只排正文；预填只给整篇稿改原创、转载。
  ctl.articleSession().bodyOnly = false
  const site = ctl.site()!
  site.setBodyEdited(true)
  const reading = hold()
  await uploadUnfinished(async () => { await reading.wait; throw new Error('读不了') })
  site.applyPrefill({ summary: '旧稿的预填', tags: ['饮料'], strategy: 'repost' })
  site.setFooterEnabled(false)
  site.setStrategy('repost')
  expect(ctl.store.get().site).toMatchObject({ meta: { summary: '', tags: [] }, footer: { enabled: false } })
  reading.release()
  await waitFor(() => expect(chrome().error).toContain('读不了'))
  await new Promise(done => setTimeout(done))
  expect(body.textContent).toContain('手改的字')
  expect(ctl.store.get().site).toMatchObject({ strategy: 'original', meta: { summary: '旧稿的预填', tags: ['饮料'] }, footer: { enabled: true } })
  expect(ctl.articleSession().input.isRepost).toBe(false)
})

// 动拖尾要重排预览。新稿没导完时重排得等着。
const whileImporting = [
  ['没在导新稿', async () => () => {}],
  ['新稿没导完，后来没导成', async () => {
    const reading = hold()
    await uploadUnfinished(async () => { await reading.wait; throw new Error('读不了') })
    return reading.release
  }],
  ['飞书文档没解开就取消了', async () => {
    const unzipped = await feishuUnfinished(() => {})
    ctl.feishuCancel()
    return unzipped
  }],
] as const

async function openWithFooter() {
  ruleConfig = { modules: { bottom_blocks: (await loadEditorKernel()).SITE_BOTTOM_BLOCKS_DEFAULT } }
  await openLoaded('/ft/ft-default')
  ctl.uploadFiles([markdown(async () => OLD)])
  await waitFor(() => expect(body.textContent).toContain(OLD))
}

// 等的工夫又改了字，换上去的不能是改之前的。
for (const [when, start] of whileImporting) {
  it('FoodTalks：关了拖尾，还没重排又改了字，' + when + '，改的字还在', async () => {
    await openWithFooter()
    const importEnds = await start()
    ctl.site()!.setFooterEnabled(false)
    const edited = body.querySelector('p')!
    edited.textContent = '手改的字'
    ctl.site()!.setBodyEdited(true)
    importEnds()
    await waitFor(() => expect(body.contains(edited)).toBe(false))
    expect(body.textContent).toContain('手改的字')
  })
}

it('FoodTalks：旧稿改过字，新稿没导完时换了拖尾方案，新稿导好了不算改过，AI 校对照样能改正', async () => {
  await openWithFooter()
  body.querySelector('p')!.textContent = '手改的字'
  ctl.site()!.setBodyEdited(true)
  const reading = hold()
  await uploadUnfinished(async () => { await reading.wait; return NEW })
  const { presets, presetId } = ctl.store.get().site!.footer!
  ctl.site()!.setPreset(presets.find(preset => preset.id !== presetId)!.id)
  reading.release()
  await waitFor(() => expect(body.textContent).toContain(NEW))
  await new Promise(done => setTimeout(done, 20))
  expect(body.textContent).not.toContain('手改的字')
  expect(ctl.articleSession().hasEditedBody).toBeFalsy()
})

/** 改字、撤销、复制都走页面上真的那一套。 */
function editingPage() {
  const contentRef = { current: body as HTMLDivElement }
  const scrollRef = { current: body.parentElement as HTMLDivElement }
  let publish!: SitePublishController
  let strategy = ''
  const Page = () => {
    const state = useStore(ctl.store, s => s)
    publish = useSitePublish({ channel: 'ft', user, ctl, state, contentRef, scrollRef, toast: vi.fn() })
    strategy = state.site!.strategy
    return null
  }
  render(<Page />)
  return {
    strategy: () => strategy,
    edit(text: string) {
      const before = body.innerHTML
      body.querySelector('p')!.textContent = text
      act(() => publish.recordInlineEdit(before, 'text'))
    },
    undo: () => act(() => { publish.undoInlineEdit() }),
    async copy() {
      let copied: Blob | undefined
      vi.stubGlobal('ClipboardItem', class { constructor(parts: Record<string, Blob>) { copied = parts['text/html'] } })
      vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { write: async () => {} } } }))
      void publish.copyCurrentRich()
      await waitFor(() => expect(copied).toBeTruthy())
      const pasted = document.createElement('div')
      pasted.innerHTML = await new File([copied!], '').text()
      return pasted.textContent!.trim()
    },
  }
}

// 改过字再动拖尾，引擎里那份也并进了改的字。撤销只把正文放回去，拖尾留现在的，之后不再换掉预览：人可能已经接着打字了。
for (const [when, start] of whileImporting) {
  it('FoodTalks：改了两次字、关了拖尾再撤销，' + when + '，复制的和预览一样，刷新后也是', async () => {
    await openWithFooter()
    const page = editingPage()
    page.edit('手改的字')
    page.edit('又改的字')
    const merged = body.querySelector('p')!
    ctl.site()!.setFooterEnabled(false)
    await waitFor(() => expect(body.contains(merged)).toBe(false))
    const importEnds = await start()
    for (const left of ['手改的字', OLD]) {
      page.undo()
      expect(body.textContent!.trim()).toBe(left)
      expect(await page.copy()).toBe(left)
    }
    const undone = body.querySelector('p')!
    importEnds()
    await new Promise(done => setTimeout(done, 20))
    expect(body.contains(undone)).toBe(true)
    await openLoaded('/ft/ft-default')
    expect(body.textContent!.trim()).toBe(OLD)
    expect(await editingPage().copy()).toBe(OLD)
  })
}

it('FoodTalks：正文删空、关了拖尾再撤销，刷新后不说草稿不完整，照样能复制', async () => {
  await openWithFooter()
  const page = editingPage()
  page.edit('')
  ctl.site()!.setFooterEnabled(false)
  await waitFor(() => expect(body.textContent!.trim()).toBe(''))
  page.undo()
  await openLoaded('/ft/ft-default')
  expect(chrome().error).toBe('')
  expect(await editingPage().copy()).toBe(OLD)
})

it('FoodTalks：刚关了拖尾就移除文件卡，手改的都在；再撤销一步，前一处手改还在', async () => {
  await openWithFooter()
  const page = editingPage()
  page.edit('手改的字')
  page.edit('又改的字')
  const merged = body.querySelector('p')!
  ctl.site()!.setFooterEnabled(false)
  ctl.removeFile()
  await waitFor(() => expect(body.contains(merged)).toBe(false))
  expect(body.textContent!.trim()).toBe('又改的字')
  page.undo()
  await new Promise(done => setTimeout(done, 20))
  expect(body.textContent!.trim()).toBe('手改的字')
  expect(await page.copy()).toBe('手改的字')
})

it('FoodTalks：改过字、关过拖尾，正在换版式就撤销，版式照样换过去', async () => {
  await openWithFooter()
  const page = editingPage()
  page.edit('手改的字')
  const merged = body.querySelector('p')!
  ctl.site()!.setFooterEnabled(false)
  await waitFor(() => expect(body.contains(merged)).toBe(false))
  // 新版式开始重排、还没换上去时撤销。
  const rerender = engine.rerenderWithStatus
  engine.rerenderWithStatus = options => {
    engine.rerenderWithStatus = rerender
    const done = rerender(options)
    page.undo()
    return done
  }
  ctl.switchAccount('ft-series')
  await waitFor(() => expect(ctl.store.get().switching).toBe(false))
  expect(location.pathname).toBe('/ft/ft-series')
  expect(body.textContent!.trim()).toBe(OLD)
  expect(await page.copy()).toBe(OLD)
})

it('FoodTalks：取消飞书文档，旧稿的信息马上回来；这时再改摘要，Word 解完了也不会盖掉', async () => {
  await leaveOldDraft('/ft/ft-default')
  fill()
  const unzipped = await feishuUnfinished()
  ctl.feishuCancel()
  expectFilled()
  ctl.site()!.setSummary('又改了一句')
  unzipped()
  await new Promise(done => setTimeout(done))
  expect(ctl.store.get().site!.meta.summary).toBe('又改了一句')
})

it('FoodTalks：飞书文档没解开，又在页面别处贴了新稿，新稿不带旧稿填的信息', async () => {
  await leaveOldDraft('/ft/ft-default')
  fill()
  await feishuUnfinished()
  ctl.pasteAnywhere({ getData: (type: string) => (type === 'text/plain' ? NEW : '') } as DataTransfer)
  await waitFor(() => expect(body.textContent).toBe(NEW))
  expect(ctl.store.get().site).toMatchObject({ meta: { title: '', summary: '' }, bodyEdited: false })
})

it('FoodTalks：手改过的转载稿，新稿没导完就换到公众号，带过去的还是转载稿和填的摘要', async () => {
  await openLoaded('/ft/ft-default')
  const page = editingPage()
  pasteText(LINK)
  await waitFor(() => expect(page.strategy()).toBe('repost'))
  await waitFor(() => expect(body.textContent).toContain(NEW))
  page.edit('手改的字')
  act(() => ctl.site()!.setSummary(FILLED.meta.summary))
  await uploadUnfinished()
  await waitFor(() => expect(page.strategy()).toBe('original'))
  ctl.switchAccount('fbif')
  expect(takeChannelHandoff('mp', 'fbif')).toMatchObject({
    input: { isRepost: true, payload: { digest: FILLED.meta.summary, provenance: { original: false } } },
    siteMeta: { summary: FILLED.meta.summary },
  })
})

// 稿跟着换到另一个账号后清掉了：没等那边加载完就换回来，存着的旧稿不该再冒出来。
for (const [name, dropBadWord] of [['', false], ['，中间还拖过打不开的 Word', true]] as const) {
  it('在另一个账号清了稿，没加载完就换回来再刷新，旧稿不回来' + name, async () => {
    await leaveOldDraft('/mp/fbif')
    await openLoaded('/mp/fbif')
    expect(body.textContent).toBe(OLD)
    await switchTo('wowfood')
    ctl.clear()
    const rulesArrive = await openWaitingForRules('/mp/wowfood')
    if (dropBadWord) {
      ctl.uploadFiles([badWord()])
      await rulesArrive()
      await waitFor(() => expect(chrome().error).toContain('排版失败'))
    }
    await switchTo('fbif')
    await openLoaded('/mp/fbif')
    expect(chrome().view).toBe('empty')
  })
}

it('清了稿，又从 FoodTalks 带着新稿换回来，没排好就刷新，清掉的旧稿不回来', async () => {
  await leaveOldDraft('/mp/fbif')
  await openLoaded('/mp/fbif')
  await switchTo('wowfood')
  ctl.clear()
  ctl.switchAccount('ft-default')
  await openLoaded('/ft/ft-default')
  ctl.uploadFiles([newArticle()])
  await waitFor(() => expect(body.textContent).toBe(NEW))
  ctl.switchAccount('fbif')
  await openWaitingForRules('/mp/fbif')
  expect(chrome().view).toBe('empty')
  heldRules.clear()
  await openLoaded('/mp/fbif')
  expect(chrome().view).toBe('empty')
})
