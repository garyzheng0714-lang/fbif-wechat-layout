// 没加载完就导入新稿：真控制层接真引擎，看旧草稿该让着的时候让着，新稿没成就放回来。
// 草稿模块自己的各种走法见 tests/session-restore-importing.test.mjs，这里管接线。
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { waitFor } from '@testing-library/react'
import type { CurrentUser } from '../src/lib/auth'
import { clearChannelHandoff, takeChannelHandoff } from '../src/editor/channel-handoff'
import { createEditorController, type EditorController } from '../src/editor/controller'
import { loadEditorKernel, type EditorKernel, type EngineApi, type EngineHost, type Template } from '../src/editor/kernel'
import { kernelFromPublic } from './admin-harness'

const OLD = '旧稿'
const NEW = '新稿'
const badWord = () => new File(['不是 Word'], '新稿.docx')
// jsdom 的 File 没有 text()。
const markdown = (text: () => Promise<string>) => Object.assign(new File([NEW], '新稿.md'), { text: vi.fn(text) })
const user = { capabilities: {} } as CurrentUser
const heldRules = new Map<string, Promise<void>>()
let ctl: EditorController
let engine: EngineApi
let body: HTMLElement
let opening: Promise<void>

vi.mock('../src/lib/kernel', async original => ({
  ...(await original<object>()),
  kernelStyle: async () => {},
  buildInfo: async () => ({ info: {}, rawBuildId: 'dev', buildId: 'dev', isDev: true }),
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

/** 旧草稿在，规则也回来了，拖进来的新稿还在读。 */
async function openReadingNewArticle() {
  await leaveOldDraft('/mp/fbif')
  const rulesArrive = await openWaitingForRules('/mp/fbif')
  const reading = hold()
  const file = markdown(async () => { await reading.wait; return NEW })
  const feishu = new AbortController()
  void engine.handleFile(file, { signal: feishu.signal })
  await rulesArrive()
  await waitFor(() => expect(file.text).toHaveBeenCalled())
  expect(chrome().view).toBe('empty')
  return { finishReading: reading.release, cancelFeishu: () => feishu.abort() }
}

beforeAll(async () => { await loadEditorKernel() }, 30000)
beforeEach(() => {
  vi.stubGlobal('fetch', async () => Response.json({ error: '抓不到' }, { status: 502 }))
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
  it(name + '：等规则时拖的 Word 打不开，旧草稿放回来，原因和文件条留着', async () => {
    await leaveOldDraft(path)
    const rulesArrive = await openWaitingForRules(path)
    ctl.uploadFiles([badWord()])
    await rulesArrive()
    await waitFor(() => expect(body.textContent).toBe(OLD))
    expect(chrome()).toMatchObject({ view: 'article', error: expect.stringContaining('排版失败'), file: { name: '新稿.docx' } })
  })

  for (const [how, bring] of [
    ['拖的', () => ctl.uploadFiles([markdown(async () => NEW)])],
    ['贴的', () => pasteText(NEW)],
  ] as const) {
    it(name + '：等规则时' + how + '新稿排好了，旧草稿不盖上来，再打开还是新稿', async () => {
      await leaveOldDraft(path)
      const rulesArrive = await openWaitingForRules(path)
      bring()
      await rulesArrive()
      await waitFor(() => expect(body.textContent).toBe(NEW))
      await openLoaded(path)
      expect(body.textContent).toBe(NEW)
    })
  }
}

it('等规则时在导入框里打了字：旧草稿放回来，刚打的字还在', async () => {
  await leaveOldDraft('/mp/fbif')
  const rulesArrive = await openWaitingForRules('/mp/fbif')
  ctl.input('刚打的字')
  await rulesArrive()
  expect(body.textContent).toBe(OLD)
  expect(chrome().input.text).toBe('刚打的字')
})

it('新稿还在读就取消飞书导入，旧草稿放回来', async () => {
  const { cancelFeishu, finishReading } = await openReadingNewArticle()
  cancelFeishu()
  finishReading()
  await waitFor(() => expect(body.textContent).toBe(OLD))
})

it('新稿还在读就贴了另一篇，排的是刚贴的，旧草稿不插进来', async () => {
  const { finishReading } = await openReadingNewArticle()
  finishReading()
  pasteText('另一篇')
  await waitFor(() => expect(body.textContent).toBe('另一篇'))
  expect(chrome().file).toBeNull()
})

it('新稿还在读就换成贴图，旧草稿放回来', async () => {
  await openReadingNewArticle()
  await ctl.mp()!.selectCarrier('sticker')
  expect(body.textContent).toBe(OLD)
  expect(ctl.articleSession().templateId).toBe('sticker')
})

it('新稿还在读就改贴链接，旧草稿放回来，链接留在导入框里', async () => {
  await openReadingNewArticle()
  pasteText('https://example.com/a')
  await waitFor(() => expect(chrome().error).toContain('抓不到'))
  expect(body.textContent).toBe(OLD)
  expect(chrome().input.text).toBe('https://example.com/a')
})

it('新稿还在读就换到 FoodTalks，带过去的是旧草稿', async () => {
  await openReadingNewArticle()
  ctl.switchAccount('ft-default')
  expect(takeChannelHandoff('ft', 'ft-default')).toMatchObject({ kind: 'article', input: { payload: { blocks: [{ runs: [{ text: OLD }] }] } } })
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
  ctl.uploadFiles([markdown(async () => NEW)])
  await waitFor(() => expect(body.textContent).toBe(NEW))
  ctl.switchAccount('fbif')
  await openWaitingForRules('/mp/fbif')
  expect(chrome().view).toBe('empty')
  heldRules.clear()
  await openLoaded('/mp/fbif')
  expect(chrome().view).toBe('empty')
})
