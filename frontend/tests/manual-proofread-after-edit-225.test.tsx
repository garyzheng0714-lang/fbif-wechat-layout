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

async function load(text: string | string[]) {
  const blocks = (Array.isArray(text) ? text : [text]).map(text => ({ text }))
  await act(async () => {
    expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true)
  })
  await waitFor(() => expect(ctl.store.get().ftCheck?.status).toBe('done'))
}

async function open(text: string | string[], suggestions = [typo], mobile = false) {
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

function undoEdit() {
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
}

function paragraphs(body: Element) {
  return Array.from(body.querySelectorAll('p'), p => p.textContent)
}

for (const mobile of [false, true]) {
  it((mobile ? '手机' : '桌面') + '旁段手写后再追加，单撤和逐步撤手改不带回旧校对', async () => {
    const body = await open(['甲稿错字', '乙原文'], [typo], mobile)
    await click('改正')
    edit(body.children[1], '乙手写')
    edit(body.children[0], '甲稿正字后补')
    await click('撤销')
    expect(paragraphs(body)).toEqual(['甲稿错字后补', '乙手写'])
    undoEdit()
    expect(paragraphs(body)).toEqual(['甲稿错字', '乙手写'])
    expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
    await click('改正')
    expect(paragraphs(body)).toEqual(['甲稿正字', '乙手写'])
    undoEdit()
    expect(paragraphs(body)).toEqual(['甲稿正字', '乙原文'])
    expect(ctl.store.get().site?.bodyEdited).toBe(false)
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
  })
}

it('前段删掉、旁段改成同文，撤销只对齐原位置并保留链接和加粗', async () => {
  const body = await open(['前段', '旁<strong>段</strong>', '甲稿<strong>错字</strong>', '<a href="#a">尾段</a>'])
  await click('改正')
  edit(body.children[0], '')
  edit(body.children[0], '甲稿正字')
  edit(body.children[0], '甲稿正字续写')
  await click('撤销')
  undoEdit()
  expect(paragraphs(body)).toEqual(['甲稿正字', '甲稿错字', '尾段'])
  expect(body.children[1].querySelector('strong')!.textContent).toBe('错字')
  expect(body.querySelector('a')!.getAttribute('href')).toBe('#a')
  undoEdit()
  expect(paragraphs(body)).toEqual(['旁段', '甲稿错字', '尾段'])
  undoEdit()
  expect(paragraphs(body)).toEqual(['前段', '旁段', '甲稿错字', '尾段'])
})

it('先改旁段再全改，逐步撤手改和单撤分别对齐两处校对', async () => {
  const body = await open(['金额一百', '乙原文', '甲稿错字'],
    [{ wrong: '一百', correct: '一百元', evidence: '金额一百' }, typo])
  edit(body.children[1], '乙手写')
  edit(body.children[0], '金额一百后补')
  edit(body.children[2], '甲稿错字续写')
  await click('全部改正')
  undoEdit()
  expect(paragraphs(body)).toEqual(['金额一百元后补', '乙手写', '甲稿正字'])
  await click('撤销')
  undoEdit()
  expect(paragraphs(body)).toEqual(['金额一百', '乙手写', '甲稿正字'])
  undoEdit()
  expect(paragraphs(body)).toEqual(['金额一百', '乙原文', '甲稿正字'])
  expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([false, true])
})

it('历史里同一位置有歧义时先拒绝校对，保留两步手改可撤', async () => {
  const body = await open('甲稿错字')
  await click('改正')
  edit(body.firstElementChild!, '甲稿正字甲稿正字')
  edit(body.firstElementChild!, '甲稿正字后补')
  await click('撤销')
  expect(body.textContent).toBe('甲稿正字后补')
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(true)
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
  undoEdit()
  expect(body.textContent).toBe('甲稿正字甲稿正字')
  undoEdit()
  expect(body.textContent).toBe('甲稿正字')
  await click('撤销')
  expect(body.textContent).toBe('甲稿错字')
})

it('恢复时一处不符不写另一处，保留记录给真正的撤销', async () => {
  const body = await open(['甲稿错字', '乙旧词', '尾段'], [typo, { wrong: '旧词', correct: '新词', evidence: '乙旧词' }])
  edit(body.children[2], '尾段手写')
  await click('全部改正')
  const current = body.innerHTML
  // 模拟未能完整恢复的快照，不能提前消费这一步或只改第一处。
  body.children[0].textContent = '甲稿错字'
  body.children[1].textContent = '乙手写'
  ctl.syncFailedImageMarks()
  expect(paragraphs(body)).toEqual(['甲稿错字', '乙手写', '尾段手写'])
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
  body.innerHTML = current
  undoEdit()
  expect(paragraphs(body)).toEqual(['甲稿正字', '乙新词', '尾段'])
})

it('三十步之外的歧义不阻塞单撤，撤到下限仍保留手改和原处', async () => {
  const body = await open(['甲稿错字', '原文'])
  await click('改正')
  edit(body.children[0], '甲稿正字甲稿正字')
  edit(body.children[0], '甲稿正字后补')
  for (let i = 1; i <= 30; i++) edit(body.children[1], '旁段' + i)
  await click('撤销')
  expect(paragraphs(body)).toEqual(['甲稿错字后补', '旁段30'])
  for (let i = 29; i >= 0; i--) {
    undoEdit()
    expect(paragraphs(body)).toEqual(['甲稿错字后补', i ? '旁段' + i : '原文'])
  }
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
  await click('改正')
  expect(paragraphs(body)).toEqual(['甲稿正字后补', '原文'])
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
