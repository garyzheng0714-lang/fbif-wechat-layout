// 页面刚打开、规则还没回来就导新稿：真控制层接真引擎。传的文件、链接、飞书文档要等规则，排在旧草稿后面导，
// 和加载完再导一样；贴的字马上出来，旧草稿就不放了。草稿模块自己的走法见 tests/session-restore-importing.test.mjs。
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import type { CurrentUser } from '../src/lib/auth'
import { clearChannelHandoff, takeChannelHandoff } from '../src/editor/channel-handoff'
import { createEditorController, type EditorController } from '../src/editor/controller'
import { loadEditorKernel, type EditorKernel, type EngineApi, type EngineHost, type Template } from '../src/editor/kernel'
import { useStore } from '../src/lib/store'
import { kernelFromPublic } from './admin-harness'

const OLD = '旧稿'
const NEW = '新稿'
const LINK = 'https://example.com/a'
const FEISHU_LINK = 'https://demo.feishu.cn/docx/example1234'
const FEISHU_JOB = '/api/feishu/docs/export/jobs'
const WAITING = '正在加载排版规则...'
const badWord = () => new File(['不是 Word'], '新稿.docx')
const markdown = (text: () => Promise<string>) => Object.assign(new File([NEW], '新稿.md'), { text: vi.fn(text) })
const newArticle = () => markdown(async () => NEW)
const user = { auth_mode: 'feishu', capabilities: { feishu_documents: true } } as CurrentUser
const heldRules = new Map<string, Promise<void>>()
let ctl: EditorController
let engine: EngineApi
let body: HTMLElement
let opening: Promise<void>
/** 每次开始导新稿时，预览里是什么。 */
let startedOver: string[]
let requests: string[]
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
        return { source: 'server', preset: { id, rule_account_id: id, version: 1, config: {} } }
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

beforeAll(async () => {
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
  vi.stubGlobal('fetch', async (url: string) => {
    requests.push(url)
    if (url.endsWith('/api/fetch-article')) return Response.json({ title: '', blocks: ['导语', NEW].map(text => ({ k: 'txt', runs: [{ type: 'txt', text }] })) })
    if (url.endsWith(FEISHU_JOB)) return Response.json({ job_id: 'job', state: 'completed', version: 1 })
    if (url.endsWith('/result')) return new Response('不是 Word')
    return Response.json({ error: '没有这个接口' }, { status: 404 })
  })
})
afterEach(() => {
  ctl.dispose()
  heldRules.clear()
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
    ['贴的带图文字', () => pasteText(NEW + '\n\n![](https://example.com/a.png)')],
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
