import type { RefObject } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { EditorPage } from '../src/editor/EditorPage'
import type { EditorController } from '../src/editor/controller'
import type { EditorKernel, EngineApi, EngineHost, Template } from '../src/editor/kernel'
import type { SitePublishController } from '../src/editor/site-publish'
import { kernelFromPublic } from './admin-harness'

let ctl: EditorController
let publish: SitePublishController
let engine: EngineApi & { getClipboardHtml(): string }
let writes = 0
const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const issue = { wrong: '错字', correct: '正字', evidence: '甲款错字' }

vi.mock('../src/app/user', () => {
  const user = { capabilities: { foodtalks_publish: true } }
  return { useUser: () => user }
})
vi.mock('../src/app/App', () => ({
  useActionSlot: () => null, useAccountMenu: () => null, AccountAvatarButton: () => null,
}))
vi.mock('../src/editor/Preview', () => ({
  Preview: ({ contentRef, scrollRef }: Record<string, RefObject<HTMLDivElement | null>>) =>
    <div ref={scrollRef}><div ref={contentRef} data-testid="article" /></div>,
}))
vi.mock('../src/editor/SitePanel', () => ({
  SiteImportSummary: () => null, ReprintImportSummary: () => null,
  SitePanels: (props: { ctl: EditorController; publish: SitePublishController }) => {
    ctl = props.ctl
    publish = props.publish
    return null
  },
}))
vi.mock('../src/lib/auth', () => ({ authFetch: async () => Response.json({}) }))
vi.mock('../src/lib/kernel', async original => ({
  ...(await original<object>()),
  kernelStyle: async () => {},
  buildInfo: async () => ({ info: {}, rawBuildId: 'dev', buildId: 'dev', isDev: true }),
  kernel: async (path: string) => {
    if (path.startsWith('templates/')) {
      const id = path.slice('templates/'.length, -3)
      return { default: {
        id, formats: ['.md'], copyTarget: 'foodtalks-cms',
        processBlocks: ({ blocks }: { blocks: { runs: { text: string }[] }[] }) => ({
          lines: blocks.map(block => {
            const p = document.createElement('p')
            p.dataset.variant = id
            p.textContent = block.runs.map(run => run.text).join('')
            return p.outerHTML
          }),
          imgN: 0, headingN: 0,
        }),
      } }
    }
    const mod = await kernelFromPublic<EditorKernel>(path)
    if (path === 'editor-session.js') return {
      ...mod,
      initApp: (template: Template, host: EngineHost) => (engine = mod.initApp(template, host) as typeof engine),
    }
    if (path === 'article-check.js') return {
      ...mod,
      createArticleCheck: (args: Parameters<EditorKernel['createArticleCheck']>[0]) => mod.createArticleCheck({
        ...args, timing: { start: 0 },
        fetchImpl: async (_url: string, options: RequestInit) => {
          if (!options.body) return Response.json({ enabled: true })
          const html = JSON.parse(String(options.body)).site_html || ''
          return Response.json({ status: 'done', fixes: html.includes(issue.evidence) ? [issue] : [], issues: [], notes: [] })
        },
      }),
    }
    if (path === 'rule-presets.js') return {
      ...mod, loadActiveRulePreset: async (id: string) => ({
        source: 'server', preset: { id, rule_account_id: id, version: 1, config: {} },
      }),
    }
    return mod
  },
}))

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
  else Reflect.deleteProperty(navigator, 'clipboard')
  vi.unstubAllGlobals()
})

async function mount() {
  const previous = ctl
  const view = render(<EditorPage channel="ft" active />)
  await waitFor(() => {
    expect(ctl).not.toBe(previous)
    expect(ctl.store.get().phase).toBe('ready')
    expect(ctl.store.get().rule.state).toBe('resolved')
  })
  return view.getByTestId('article')
}

async function load(lines: string[]) {
  await act(async () => {
    const blocks = lines.map(text => ({ k: 'txt', runs: [{ type: 'txt', text }] }))
    expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true)
  })
}

async function open(...lines: string[]) {
  history.replaceState(null, '', '/ft/ft-default')
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('ClipboardItem', class { static supports() { return true } })
  vi.stubGlobal('fetch', async () => new Response('p { color: inherit }'))
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { write: async () => { writes++ }, writeText: async () => {} },
  })
  const body = await mount()
  await load(lines)
  expect(texts(body)).toEqual(lines)
  return body
}

function texts(root: Element) {
  return Array.from(root.querySelectorAll('p'), p => p.textContent)
}

function edit(body: Element, index: number, value: string) {
  const p = body.querySelectorAll('p')[index]
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  p.textContent = value
  fireEvent.input(p)
  fireEvent.focusOut(p)
  expect(publish.canUndo).toBe(true)
}

async function change(id = 'ft-series') {
  const original = ctl.store.get().articleId
  act(() => ctl.switchAccount(id))
  await waitFor(() => {
    expect(ctl.store.get().account?.id).toBe(id)
    expect(ctl.store.get().switching).toBe(false)
    expect(ctl.store.get().articleId).toBe(original)
  })
}

function undo() {
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
}

async function copied() {
  const previous = writes
  await act(async () => { await publish.copyCurrentRich() })
  await waitFor(() => {
    expect(writes).toBe(previous + 1)
    expect(ctl.store.get().chrome?.copying).toBe(false)
  })
  const html = engine.getClipboardHtml()
  const box = document.createElement('div')
  box.innerHTML = html
  return texts(box)
}

async function correct() {
  await waitFor(() => expect(publish.checkState?.fixes[0]?.fixable).toBe(true))
  await act(async () => { publish.checkActions!.fix(0) })
  await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(true))
}

async function revoke() {
  await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(true))
  await act(async () => { publish.checkActions!.undo(0) })
  await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(false))
}

for (const refresh of [false, true]) {
  it('手改换版全撤后富文本与预览一致，重开=' + refresh, async () => {
    let body = await open('原文', '尾段')
    edit(body, 0, '应撤销')
    await change()
    expect(texts(body)).toEqual(['应撤销', '尾段'])
    undo()
    expect(publish.canUndo).toBe(false)
    expect(publish.hasBodyEdited).toBe(false)
    if (refresh) {
      window.dispatchEvent(new Event('beforeunload'))
      cleanup()
      body = await mount()
    }
    expect(texts(body)).toEqual(['原文', '尾段'])
    expect(await copied()).toEqual(['原文', '尾段'])
  })
}

it('已校对和手改的正文换版时，不再把同一修正落到另一段同词', async () => {
  const body = await open('甲款错字', '乙款错字', '尾段')
  await correct()
  expect(texts(body)).toEqual(['甲款正字', '乙款错字', '尾段'])
  edit(body, 2, '后补')
  await change()
  expect(texts(body)).toEqual(['甲款正字', '乙款错字', '后补'])
  expect(await copied()).toEqual(texts(body))
})

it('校对后手改另一段再换版，单撤只还原校对的那一处', async () => {
  const body = await open('甲款错字', '尾段')
  await correct()
  edit(body, 1, '后补')
  await change()
  await revoke()
  expect(texts(body)).toEqual(['甲款错字', '后补'])
  expect(await copied()).toEqual(texts(body))
})

it('连续手改换版后逐步撤销，换入新稿不取旧的复制产物', async () => {
  const body = await open('甲')
  edit(body, 0, '甲一')
  edit(body, 0, '甲二')
  await change()
  undo()
  expect(await copied()).toEqual(['甲一'])
  undo()
  expect(await copied()).toEqual(['甲'])
  await load(['乙'])
  expect(texts(body)).toEqual(['乙'])
  expect(await copied()).toEqual(['乙'])
  expect(publish.canUndo).toBe(false)
})

it('改过校对目标后不对第二段的同词或同文做推测性替换', async () => {
  const body = await open('甲款错字', '乙款错字')
  await correct()
  edit(body, 0, '手写替代')
  await change()
  await change('ft-default')
  expect(texts(body)).toEqual(['手写替代', '乙款错字'])
  expect(await copied()).toEqual(texts(body))
})

it('原有正字与同词都保留，两次换版再单撤不能覆盖手写内容', async () => {
  const body = await open('已有正字', '甲款错字', '乙款错字', '尾段')
  await correct()
  edit(body, 3, '后补')
  await change()
  await change('ft-default')
  await revoke()
  expect(texts(body)).toEqual(['已有正字', '甲款错字', '乙款错字', '后补'])
  expect(await copied()).toEqual(texts(body))
})

it('没有换版的原稿仍能正常复制，换版后清稿再导入独立新稿', async () => {
  const body = await open('第一篇')
  expect(await copied()).toEqual(['第一篇'])
  edit(body, 0, '第一篇手改')
  await change()
  act(() => ctl.input(''))
  expect(ctl.articleSession()).toBeNull()
  await load(['第二篇'])
  expect(publish.canUndo).toBe(false)
  expect(texts(body)).toEqual(['第二篇'])
  expect(await copied()).toEqual(['第二篇'])
})

it('同段末尾手改后单撤校对只回退错词', async () => {
  const body = await open('甲款错字', '乙款错字')
  await correct()
  edit(body, 0, '甲款正字后补')
  await change()
  await revoke()
  expect(texts(body)).toEqual(['甲款错字后补', '乙款错字'])
  expect(await copied()).toEqual(texts(body))
})

it('换版后先撤手改再单撤校对，正文和复制结果均还原', async () => {
  const body = await open('甲款错字', '乙款错字', '尾段')
  await correct()
  edit(body, 2, '后补')
  await change()
  undo()
  expect(texts(body)).toEqual(['甲款正字', '乙款错字', '尾段'])
  expect(await copied()).toEqual(texts(body))
  await revoke()
  expect(texts(body)).toEqual(['甲款错字', '乙款错字', '尾段'])
  expect(await copied()).toEqual(texts(body))
})

it('换版后先单撤校对再撤手改，整页快照不带回已撤校对', async () => {
  const body = await open('甲款错字', '尾段')
  await correct()
  edit(body, 1, '后补')
  await change()
  await revoke()
  expect(texts(body)).toEqual(['甲款错字', '后补'])
  undo()
  expect(texts(body)).toEqual(['甲款错字', '尾段'])
  expect(await copied()).toEqual(texts(body))
})

it('换版后再改正又单撤时，第二段的同词始终保留', async () => {
  const body = await open('甲款错字', '乙款错字', '尾段')
  await correct()
  edit(body, 2, '后补')
  await change()
  await revoke()
  expect(texts(body)).toEqual(['甲款错字', '乙款错字', '后补'])
  await correct()
  await change('ft-default')
  expect(texts(body)).toEqual(['甲款正字', '乙款错字', '后补'])
  await revoke()
  expect(await copied()).toEqual(['甲款错字', '乙款错字', '后补'])
})

it('先手改再校对，换版后整页撤销不能撤掉后来的校对', async () => {
  const body = await open('甲款错字', '乙款错字', '尾段')
  edit(body, 2, '后补')
  await correct()
  await change()
  undo()
  expect(texts(body)).toEqual(['甲款正字', '乙款错字', '尾段'])
  expect(await copied()).toEqual(texts(body))
})

it('校对处已手写替换不能误撤别段，接着仍能正常换版', async () => {
  const body = await open('甲款错字', '甲款正字', '乙款错字')
  await correct()
  edit(body, 0, '手写替换')
  await change()
  await act(async () => { publish.checkActions!.undo(0) })
  expect(texts(body)).toEqual(['手写替换', '甲款正字', '乙款错字'])
  await change('ft-default')
  expect(texts(body)).toEqual(['手写替换', '甲款正字', '乙款错字'])
  expect(await copied()).toEqual(texts(body))
})

it('同段开头手改后单撤校对不影响手改', async () => {
  const body = await open('甲款错字', '乙款错字')
  await correct()
  edit(body, 0, '导语甲款正字')
  await change()
  await revoke()
  expect(texts(body)).toEqual(['导语甲款错字', '乙款错字'])
  expect(await copied()).toEqual(texts(body))
})

it('整页撤销后草稿复制层和 HTML 源码都不保留已撤内容', async () => {
  const body = await open('初稿')
  edit(body, 0, '应撤销')
  await change()
  undo()
  const snapshot = engine.captureSnapshot()
  await act(async () => { expect(await engine.copyHTMLSource()).toBe(true) })
  const box = document.createElement('div')
  for (const html of [engine.getClipboardHtml(), snapshot.closure_state.article_copy]) {
    box.innerHTML = html
    expect(texts(box)).toEqual(['初稿'])
  }
  expect(texts(body)).toEqual(['初稿'])
})

it('两段原有同样正字时只回退证据确认的那段', async () => {
  const body = await open('甲款正字', '甲款错字', '尾段')
  await correct()
  edit(body, 2, '后补')
  await change()
  await revoke()
  expect(texts(body)).toEqual(['甲款正字', '甲款错字', '后补'])
  expect(await copied()).toEqual(texts(body))
})
