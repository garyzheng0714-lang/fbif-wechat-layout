import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CurrentUser } from '../src/lib/auth'
import { useStore } from '../src/lib/store'
import { createEditorController, type EditorController } from '../src/editor/controller'
import type { EditorKernel, EngineApi, EngineHost, Template } from '../src/editor/kernel'
import { useSitePublish } from '../src/editor/site-publish'
import { SiteBodyEditor } from '../src/editor/SiteBodyEditor'
import { SitePanels } from '../src/editor/SitePanel'
import { MobileDrawers } from '../src/editor/MobileChrome'
import { kernelFromPublic } from './admin-harness'

const user = { capabilities: { foodtalks_publish: true } } as CurrentUser
const toast = vi.fn()
let ctl: EditorController
let engine: EngineApi
const typo = { wrong: '错字', correct: '正字', evidence: '甲稿错字' }
let fixes = [typo]

vi.mock('../src/lib/auth', () => ({ authFetch: async () => Response.json({}) }))
vi.mock('../src/lib/kernel', async original => ({
  ...(await original<object>()),
  kernelStyle: async () => {},
  buildInfo: async () => ({ info: {}, rawBuildId: 'dev', buildId: 'dev', isDev: true }),
  kernel: async (path: string) => {
    if (path.startsWith('templates/')) return { default: {
      id: 'foodtalks-site', formats: ['.md'], copyTarget: 'foodtalks-cms',
      processBlocks: ({ blocks }: { blocks: { text: string }[] }) => ({
        lines: blocks.map(b => '<p>' + b.text + '</p>'), imgN: 0, headingN: 0,
      }),
    } }
    const mod = await kernelFromPublic<EditorKernel>(path)
    if (path === 'editor-session.js') return { ...mod,
      initApp: (t: Template, h: EngineHost) => (engine = mod.initApp(t, h)),
    }
    if (path === 'article-check.js') return { ...mod,
      createArticleCheck: (args: object) => mod.createArticleCheck({
        ...args, timing: { start: 0 },
        fetchImpl: async () => Response.json({ enabled: true, status: 'done', fixes, issues: [], notes: [] }),
      }),
    }
    if (path === 'rule-presets.js') return { ...mod,
      loadActiveRulePreset: async (id: string) => ({
        source: 'server', preset: { id, rule_account_id: id, version: 1, config: {} },
      }),
    }
    return mod
  },
}))

function Draft({ mobile }: { mobile: boolean }) {
  const contentRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const state = useStore(ctl.store, s => s)
  const publish = useSitePublish({ channel: 'ft', user, ctl, state, contentRef, scrollRef, toast })
  return <>
    <div ref={scrollRef}><div data-testid="body" ref={contentRef} /></div>
    <SiteBodyEditor enabled={publish.canInlineEdit} contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={publish.recordInlineEdit} />
    {state.site && (mobile
      ? <MobileDrawers channel="ft" openDrawer="check" onClose={() => {}} onOpenFeedback={() => {}} {...{ ctl, state, publish }} />
      : <SitePanels view={state.site} {...{ ctl, state, publish }} />)}
  </>
}

afterEach(() => {
  cleanup()
  ctl.dispose()
  toast.mockClear()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
})

async function load(text: string) {
  await act(async () => {
    expect(await engine.handleBlocks({ blocks: [{ text }] }, { bodyOnly: true })).toBe(true)
  })
  await waitFor(() => expect(ctl.store.get().ftCheck?.status).toBe('done'))
}

async function open(text: string, suggestions = [typo], mobile = false) {
  history.replaceState(null, '', '/ft/ft-default')
  fixes = suggestions
  ctl = createEditorController({ channel: 'ft', user, toast })
  const body = render(<Draft mobile={mobile} />).getByTestId('body')
  await act(async () => { await ctl.start({ contentArea: body, previewScroll: body.parentElement! }) })
  await load(text)
  return body
}

async function click(name: string) {
  const button = (await screen.findAllByRole('button', { name }))[0]
  expect(button.hasAttribute('disabled')).toBe(false)
  await act(async () => { fireEvent.click(button) })
  await waitFor(() => expect(ctl.store.get().ftCheck?.busy).toBe(false))
}

function edit(p: Element, text: string) {
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  p.textContent = text
  fireEvent.focusOut(p)
  expect(ctl.store.get().site?.bodyEdited).toBe(true)
}

for (const mobile of [false, true]) {
  it((mobile ? '手机' : '桌面') + '单撤保留后补，再改仍保留，换稿后正常撤销', async () => {
    const body = await open('甲稿错字', [typo], mobile)
    const first = ctl.store.get().articleId
    const oldActions = ctl.ftCheckActions()!
    await click('改正')
    expect(body.textContent).toBe('甲稿正字')
    edit(body.firstElementChild!, '甲稿正字后补')
    await click('撤销')
    expect(body.textContent).toBe('甲稿错字后补')
    expect(ctl.articleSession()!.input.textFixes).toEqual([])
    expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
    await click('改正')
    expect(body.textContent).toBe('甲稿正字后补')
    expect(ctl.articleSession()!.result.appliedTextFixes).toEqual([typo])
    act(() => ctl.input(''))
    await load('乙稿错字')
    expect(ctl.store.get().articleId).toBeGreaterThan(first)
    expect(ctl.store.get().site?.bodyEdited).toBe(false)
    await act(async () => { oldActions.fix(0) })
    expect(body.textContent).toBe('乙稿错字')
    await click('改正')
    await click('撤销')
    expect(body.textContent).toBe('乙稿错字')
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
  })
}

it('全部改正保留手改、链接和另一处同词，只撤原句', async () => {
  const body = await open('<a href="#a">乙错字</a>甲稿<strong>错字</strong>，旧词',
    [typo, { wrong: '旧词', correct: '新词', evidence: '，旧词' }])
  const p = body.firstElementChild!
  const link = p.querySelector('a')!
  fireEvent.click(p)
  p.append('补充')
  fireEvent.focusOut(p)
  await click('全部改正')
  expect(body.textContent).toBe('乙错字甲稿正字，新词补充')
  expect(body.querySelector('a')).toBe(link)
  await click('撤销')
  expect(body.querySelector('strong')!.textContent).toBe('错字')
  expect(body.textContent).toBe('乙错字甲稿错字，新词补充')
  expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([false, true])
})

it('改写目标后不把新写的同词当成原处，明确提示且手改仍能整页撤销', async () => {
  const body = await open('甲稿错字')
  await click('改正')
  edit(body.firstElementChild!, '手工改写，另有正字')
  await click('撤销')
  expect(body.textContent).toBe('手工改写，另有正字')
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(true)
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
  expect(body.textContent).toBe('甲稿正字')
})

it('单撤之后按 Ctrl+Z 逐次撤手改，不带回旧校对，最终复制缓存也一致', async () => {
  const body = await open('甲稿错字')
  await click('改正')
  edit(body.firstElementChild!, '甲稿正字后补')
  edit(body.firstElementChild!, '甲稿正字后补再补')
  await click('撤销')
  expect(body.textContent).toBe('甲稿错字后补再补')
  for (const text of ['甲稿错字后补', '甲稿错字']) {
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
    expect(body.textContent).toBe(text)
    expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
  }
  expect(engine.captureSnapshot().closure_state.article_copy).toBe('<p>甲稿错字</p>')
  expect(ctl.store.get().site?.bodyEdited).toBe(false)
})

it('重排未提交时继续写字，保留输入且不先提交完成表', async () => {
  const body = await open('甲稿错字')
  await act(async () => {
    ctl.ftCheckActions()!.fix(0)
    body.firstElementChild!.textContent += '后补'
  })
  expect(body.textContent).toBe('甲稿错字后补')
  expect(ctl.articleSession()!.input.textFixes ?? []).toEqual([])
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
})
