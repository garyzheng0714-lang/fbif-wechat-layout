import type { RefObject } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { EditorPage } from '../src/editor/EditorPage'
import type { EditorController } from '../src/editor/controller'
import type { EditorKernel, EngineApi, EngineHost, Template } from '../src/editor/kernel'
import type { SitePublishController } from '../src/editor/site-publish'
import { kernelFromPublic } from './admin-harness'
import { editPrice, extraPrice, revisitPrice } from './price-input-225'

let ctl: EditorController
let publish: SitePublishController
let engine: EngineApi & { getClipboardHtml(): string }
let writes = 0
let pauseCheck: (() => Promise<void>) | undefined
// 等模板排版期间页面上发生的事。不设就同步排完。
let duringRender: (() => void) | undefined
const afterWait = <T,>(result: T) => duringRender ? Promise.resolve().then(() => { duringRender?.(); return result }) : result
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
        // 两种版式共用模板，实际选择由渲染上下文中的账号决定。
        processBlocks: ({ blocks }: { blocks: { src?: string; runs: { text: string; bold?: boolean }[] }[] }, opts: { context: { pack: { id: string } }; manualStrategy?: string }) => afterWait({
          lines: blocks.map(block => {
            const p = document.createElement('p')
            p.dataset.variant = opts.context.pack.id
            if (block.src) {
              p.appendChild(document.createElement('img')).src = block.src
              return p.outerHTML
            }
            // 编号单独成行的模板。普通模板仍保留连续的行内文字。
            const numbered = block.runs[0]?.text.startsWith('商品编号')
            for (const run of block.runs) {
              if (numbered && run.bold) p.appendChild(document.createElement('br'))
              const parent = run.bold ? p.appendChild(document.createElement('strong')) : p
              parent.append(numbered ? run.text.trimEnd() : run.text)
            }
            return p.outerHTML
          }).concat(opts.manualStrategy ? ['<aside class="ft-footer">' + opts.context.pack.id + '/' + opts.manualStrategy + '</aside>'] : []),
          siteFooterLineStart: blocks.length,
          imgN: 0, headingN: 0,
        }),
        renderBottomFooter: () => ({ html: '' }),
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
          if (html.includes(issue.evidence)) await pauseCheck?.()
          const second = html.includes('另检') && html.includes('乙款错字') ? [{ ...issue, evidence: '乙款错字' }] : []
          const fixes = html.includes(issue.evidence) ? [issue] : second
          if (html.includes('甲款') && html.includes('，梨10元')) fixes.push({ wrong: '10', correct: '12', evidence: '梨10' })
          if (html.includes('乙款一百。')) fixes.push({ wrong: '一百', correct: '一百元', evidence: '乙款一百。' })
          return Response.json({ status: 'done', fixes, issues: [], notes: [] })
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
  pauseCheck = duringRender = undefined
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
  }, { timeout: 4000 })
  return view.getByTestId('article')
}

async function load(lines: string[]) {
  await act(async () => {
    const blocks = lines.map(text => ({ k: 'txt', runs: [{ type: 'txt', text }] }))
    expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true)
  })
}

async function open(...lines: string[]) {
  const body = await start()
  await load(lines)
  expect(texts(body)).toEqual(lines)
  return body
}

async function start() {
  history.replaceState(null, '', '/ft/ft-default')
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('ClipboardItem', class { static supports() { return true } })
  vi.stubGlobal('fetch', async () => new Response('.wx-leaf{color:inherit}.wx-t{font-size:16px}.wx-bold{font-weight:bold}.wx-a{color:blue}'))
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { write: async () => { writes++ }, writeText: async () => {} },
  })
  return mount()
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

for (const mode of ['撤尾', '重开', '正常追加', '撤回原段']) {
  it('首次换版单撤按历史保留失效行，' + mode, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      let body = await open('梨10', '尾段')
      await correct()
      typePearNote(body, '梨12', mode === '正常追加')
      if (mode === '重开') {
        window.dispatchEvent(new Event('beforeunload'))
        cleanup()
        body = await mount()
      } else if (mode === '撤回原段') {
        undo()
        edit(body, 1, '改尾')
      } else {
        edit(body, 1, '改尾')
        undo()
      }
      await change()
      await act(async () => {
        // 重查已改正稿时不再返回旧建议，直接验证引擎单撤。
        if (mode === '重开') await engine.setTextFixes([], { bodyEdited: true })
        else await publish.checkActions!.undo(0)
      })
      const blocked = mode === '撤尾' || mode === '重开'
      const expected = mode === '撤回原段' ? ['梨10', '改尾'] : [blocked ? '梨12注，梨13' : '梨10注，梨13', '尾段']
      expect([texts(body), await copied()]).toEqual([expected, expected])
      expect(ctl.articleSession()!.input.textFixes).toEqual(blocked ? [issue] : [])
      if (mode === '重开') {
        await load(['梨10', '新稿'])
        edit(body, 1, '新尾')
        await change('ft-default')
        await correct()
        expect(await copied()).toEqual(['梨12', '新尾'])
      } else {
        undo()
        if (blocked) await revoke()
        expect(await copied()).toEqual(['梨10', '尾段'])
      }
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const between of [false, true]) {
  it('未接受校对时重填原价再换版仍保留失效行，中途换版=' + between, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('梨10', '尾段')
      await waitFor(() => expect(publish.checkState?.fixes[0]?.fixable).toBe(true))
      typePearNote(body, '梨10')
      if (between) await change()
      edit(body, 0, '梨10')
      await change(between ? 'ft-default' : 'ft-series')
      await waitFor(() => expect(publish.checkState?.fixes[0]?.fixable).toBe(true))
      await act(async () => { await publish.checkActions!.fix(0) })
      const expected = ['梨10', '尾段']
      expect([texts(body), await copied()]).toEqual([expected, expected])
      expect(publish.checkState?.fixes[0]?.done).toBe(false)
      undo()
      expect(texts(body)).toEqual(['梨10注，梨13', '尾段'])
      undo()
      await correct()
      expect(await copied()).toEqual(['梨12', '尾段'])
    } finally {
      Object.assign(issue, saved)
    }
  })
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

it('分步撤销沿用当前版式、拖尾和手选方案，复制与会话同步', async () => {
  const body = await open('前稿')
  const blocks = ['甲', '乙'].map(text => ({ k: 'txt', runs: [{ type: 'txt', text }] }))
  await act(async () => {
    await engine.handleBlocks({ blocks, title: '整稿' })
    await engine.setArticleRepost(false)
  })
  expect(body.querySelector('aside')?.textContent).toBe('ft-default/original')
  edit(body, 0, '甲一')
  edit(body, 1, '乙二')
  await change()
  await act(async () => { await engine.setArticleRepost(true) })
  expect(body.querySelector('aside')?.textContent).toBe('ft-series/repost')
  await act(async () => { undo() })
  expect(texts(body)).toEqual(['甲一', '乙'])
  expect(publish.canUndo).toBe(true)
  expect(await copied()).toEqual(texts(body))
  for (const html of [body.innerHTML, engine.getClipboardHtml(), ctl.articleSession()!.articleHtml]) {
    const box = document.createElement('div')
    box.innerHTML = html
    expect(variant(box)).toBe('ft-series')
    expect(texts(box)).toEqual(['甲一', '乙'])
    expect(Array.from(box.querySelectorAll('aside'), el => el.textContent)).toEqual(['ft-series/repost'])
  }
  await act(async () => { undo() })
  expect(texts(body)).toEqual(['甲', '乙'])
  expect(publish.canUndo).toBe(false)
})

for (const sentence of ['甲款 错字，甲款错字', '甲款错字，甲款“错字”', '甲款错字，甲款　错字']) {
  it('分步撤销不把新校对移到重复句，继续撤尾段 ' + sentence, async () => {
    const body = await open(sentence, '尾段')
    edit(body, 1, '手写尾段')
    edit(body, 0, '甲款错字')
    await change()
    await correct()
    expect(texts(body)).toEqual(['甲款正字', '手写尾段'])
    for (const tail of ['手写尾段', '尾段']) {
      undo()
      expect(texts(body)).toEqual([sentence, tail])
      expect(ctl.articleSession()!.input.textFixes).toEqual([])
      expect(await copied()).toEqual([sentence, tail])
      expect(variant(body)).toBe('ft-series')
      expect(publish.canUndo).toBe(tail !== '尾段')
    }
  })
}

for (const accepted of [false, true]) {
  it('分步撤销沿用换版后的校对选择，先改正=' + accepted, async () => {
    const body = await open('甲款错字', '乙款错字', '尾段')
    if (accepted) await correct()
    edit(body, 2, '一改')
    edit(body, 2, '二改')
    edit(body, 2, '三改')
    await change()
    if (accepted) await revoke()
    else await correct()
    const first = accepted ? '甲款错字' : '甲款正字'
    for (const tail of ['二改', '一改']) {
      undo()
      expect(texts(body)).toEqual([first, '乙款错字', tail])
      expect(await copied()).toEqual(texts(body))
      expect(variant(body)).toBe('ft-series')
    }
    if (accepted) await correct()
    else await revoke()
    undo()
    expect(await copied()).toEqual([accepted ? '甲款正字' : '甲款错字', '乙款错字', '尾段'])
  })
}

it('分步撤销先保留手写覆盖，撤到原稿才恢复原校对', async () => {
  const body = await open('甲款错字', '甲款正字', '尾段')
  await correct()
  edit(body, 0, '手写替代')
  edit(body, 2, '后补')
  await change()
  undo()
  expect(await copied()).toEqual(['手写替代', '甲款正字', '尾段'])
  expect(variant(body)).toBe('ft-series')
  undo()
  expect(await copied()).toEqual(['甲款正字', '甲款正字', '尾段'])
})

for (const undoSecond of [true, false]) {
  it('分步回放只变动第二处校对，保留首处手写覆盖，单撤=' + undoSecond, async () => {
    const body = await open('甲款错字', '乙款一百。', '丙款一百。', '尾段')
    await waitFor(() => expect(publish.checkState?.fixes.length).toBe(2))
    await act(async () => {
      if (undoSecond) publish.checkActions!.fixAll()
      else publish.checkActions!.fix(0)
    })
    expect(texts(body)).toEqual(['甲款正字', undoSecond ? '乙款一百元。' : '乙款一百。', '丙款一百。', '尾段'])
    edit(body, 0, '手写替代')
    edit(body, 3, '后补')
    await change()
    await act(async () => {
      if (undoSecond) publish.checkActions!.undo(1)
      else publish.checkActions!.fix(1)
    })
    const second = undoSecond ? '乙款一百。' : '乙款一百元。'
    expect(texts(body)).toEqual(['手写替代', second, '丙款一百。', '后补'])
    undo()
    expect(texts(body)).toEqual(['手写替代', second, '丙款一百。', '尾段'])
    expect(await copied()).toEqual(texts(body))
    expect(publish.canUndo).toBe(true)
    undo()
    expect(texts(body)).toEqual(['甲款正字', second, '丙款一百。', '尾段'])
    expect(await copied()).toEqual(texts(body))
    expect(publish.canUndo).toBe(false)
  })
}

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

function variant(root: Element) {
  return root.querySelector('p')?.dataset.variant
}

function htmlVariant(html: string) {
  const box = document.createElement('div')
  box.innerHTML = html
  return variant(box)
}

async function suggestionFromEdit() {
  const body = await open('甲款无误', '乙款错字')
  await waitFor(() => expect(publish.checkState?.status).toBe('done'))
  expect(publish.checkState?.fixes.length).toBe(0)
  edit(body, 0, '甲款错字')
  await change()
  await waitFor(() => expect(publish.checkState?.fixes[0]?.fixable).toBe(true))
  return body
}

it('换版产生的校对建议在手改全撤后不能误改另一段同词', async () => {
  const body = await suggestionFromEdit()
  const old = publish.checkActions!
  undo()
  expect(texts(body)).toEqual(['甲款无误', '乙款错字'])
  // 撤销前已取到的动作也不能在恢复后的正文上继续改字。
  await act(async () => { old.fix(0) })
  expect(texts(body)).toEqual(['甲款无误', '乙款错字'])
  expect(await copied()).toEqual(texts(body))
  await waitFor(() => expect(publish.checkState?.fixes.length).toBe(0))
})

it('只命中过手改内容的校对已执行时，全撤不能把修正移到另一段', async () => {
  const body = await suggestionFromEdit()
  await correct()
  expect(texts(body)).toEqual(['甲款正字', '乙款错字'])
  undo()
  expect(publish.canUndo).toBe(false)
  expect(texts(body)).toEqual(['甲款无误', '乙款错字'])
  expect(await copied()).toEqual(texts(body))
  await change('ft-default')
  expect(texts(body)).toEqual(['甲款无误', '乙款错字'])
})

for (const reopen of [false, true]) {
  it('手改全撤后预览和富文本使用当前版式，重开=' + reopen, async () => {
    let body = await open('甲款无误', '乙款错字')
    const first = variant(body)
    edit(body, 0, '改动')
    await change()
    const selected = variant(body)
    expect(first).toBe('ft-default')
    expect(selected).toBe('ft-series')
    expect(selected).not.toBe(first)
    undo()
    if (reopen) {
      window.dispatchEvent(new Event('beforeunload'))
      cleanup()
      body = await mount()
    }
    expect(await copied()).toEqual(['甲款无误', '乙款错字'])
    const saved = engine.captureSnapshot()
    expect([variant(body), htmlVariant(engine.getClipboardHtml()), htmlVariant(saved.closure_state.article_copy)])
      .toEqual([selected, selected, selected])
    expect(ctl.store.get().site?.bodyEdited).toBe(false)
  })
}

it('原稿可定位的校对在全撤手改后仍可正常单撤和再次改正', async () => {
  const body = await open('甲款错字', '乙款错字', '尾段')
  await correct()
  edit(body, 2, '手写')
  await change()
  const selected = variant(body)
  undo()
  expect(texts(body)).toEqual(['甲款正字', '乙款错字', '尾段'])
  expect(variant(body)).toBe(selected)
  await revoke()
  expect(texts(body)).toEqual(['甲款错字', '乙款错字', '尾段'])
  await correct()
  expect(await copied()).toEqual(['甲款正字', '乙款错字', '尾段'])
})

it('先在同段续写再换版校对，全撤只去掉续写，不撤原句有效修正', async () => {
  const body = await open('甲款错字', '乙款错字')
  edit(body, 0, '甲款错字后补')
  await change()
  await correct()
  expect(texts(body)).toEqual(['甲款正字后补', '乙款错字'])
  undo()
  expect(texts(body)).toEqual(['甲款正字', '乙款错字'])
  expect(await copied()).toEqual(texts(body))
  // 重查时正文是正字，服务端可以不再报这一条。单撤仍要能恢复原字。
  await revoke()
  expect(texts(body)).toEqual(['甲款错字', '乙款错字'])
  await correct()
  expect(texts(body)).toEqual(['甲款正字', '乙款错字'])
})

for (const [original, edited] of [
  [['甲款 错字，甲款错字'], '甲款错字'],
  [['甲款“错字”，甲款错字'], '甲款错字'],
  [['甲款错字，甲款　错字'], '甲款错字'],
  [['甲款错字', '甲款错字'], ''],
] as const) {
  it('全撤不把校对移到归一化后重复的原句 ' + original.join(' / '), async () => {
    const body = await open(...original)
    edit(body, 0, edited)
    await change()
    await correct()
    expect(texts(body)).toEqual(['甲款正字'])
    undo()
    expect(texts(body)).toEqual(original)
    expect(ctl.articleSession()!.input.textFixes).toEqual([])
    expect(await copied()).toEqual(original)
  })
}

it('全撤带回已改正项后，导入同文新稿仍能重新校对', async () => {
  const body = await open('甲款错字')
  edit(body, 0, '甲款错字后补')
  await change()
  await correct()
  undo()
  await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(true))
  const id = ctl.store.get().articleId
  await load(['甲款错字'])
  expect(ctl.store.get().articleId).not.toBe(id)
  await correct()
  expect(texts(body)).toEqual(['甲款正字'])
})

it('全撤后手改稿的迟到校对结果不应重新显示', async () => {
  const body = await open('甲款无误', '乙款错字')
  await waitFor(() => expect(publish.checkState?.status).toBe('done'))
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  let started = false
  pauseCheck = () => { started = true; return waiting }
  edit(body, 0, '甲款错字')
  await change()
  await waitFor(() => expect(started).toBe(true))
  undo()
  await act(async () => { release() })
  await waitFor(() => expect(publish.checkState?.status).toBe('done'))
  expect(publish.checkState?.fixes.length).toBe(0)
  expect(await copied()).toEqual(['甲款无误', '乙款错字'])
})

it('同一段只剩另一处错词时全撤不重新套用已失效的校对', async () => {
  const body = await open('甲款无误，乙款错字')
  edit(body, 0, '甲款错字，乙款错字')
  await change()
  await correct()
  expect(texts(body)).toEqual(['甲款正字，乙款错字'])
  undo()
  expect(await copied()).toEqual(['甲款无误，乙款错字'])
  await change('ft-default')
  expect(texts(body)).toEqual(['甲款无误，乙款错字'])
})

it('全撤后别的有效建议占同一下标，旧动作失效，新动作仍能改正', async () => {
  const body = await open('甲款无误', '乙款错字', '另检')
  await waitFor(() => expect(publish.checkState?.fixes[0]?.evidence).toBe('乙款错字'))
  edit(body, 0, '甲款错字')
  await change()
  await waitFor(() => expect(publish.checkState?.fixes[0]?.evidence).toBe('甲款错字'))
  const old = publish.checkActions!
  undo()
  await waitFor(() => expect(publish.checkState?.fixes[0]?.evidence).toBe('乙款错字'))
  await act(async () => { old.fix(0) })
  await act(async () => { old.fixAll() })
  expect(await copied()).toEqual(['甲款无误', '乙款错字', '另检'])
  await correct()
  expect(texts(body)).toEqual(['甲款无误', '乙款正字', '另检'])
})

for (const [original, edited, wrong, replacement, evidence, expected] of [
  ['金额一百元。', '金额一百。', '一百', '一百元', '金额一百', '金额一百元。'],
  ['金额一百元。', '金额百元。', '百元', '一百元', '百元。', '金额一百元。'],
  ['金额一百 “元”。', '金额一百。', '一百', '一百元', '金额一百', '金额一百 “元”。'],
  ['另有一百元，金额一百元。', '另有一百元，金额一百。', '一百', '一百元', '金额一百', '另有一百元，金额一百元。'],
  ['另有一百元，金额一百。', '另有一百元，金额一百。后补', '一百', '一百元', '金额一百', '另有一百元，金额一百元。'],
  ['甲款错字和“错 字”。', '甲款错字和“错 字”。后补', '错字', '正字', '甲款错字和“错 字”', '甲款错字和“错 字”。'],
  ['甲款错字。', '甲款错字。后补', '错字', '错字', '甲款错字', '甲款错字。'],
] as const) {
  it('换版校对后全撤只保留原处仍需要的修正 ' + original + ' → ' + edited, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong, correct: replacement, evidence })
      const body = await open(original)
      edit(body, 0, edited)
      await change()
      await correct()
      expect(texts(body)).toEqual([edited.replace(evidence, evidence.replace(wrong, replacement))])
      undo()
      expect(texts(body)).toEqual([expected])
      expect(ctl.articleSession()!.input.textFixes).toEqual(expected === original ? [] : [issue])
      expect(await copied()).toEqual([expected])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const withdraw of [true, false]) {
  it('换版回放保留同一节点手写的长数字，单撤=' + withdraw, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('梨10', '尾段')
      if (withdraw) await correct()
      edit(body, 1, '后补')
      await change()
      const p = body.querySelector('p')!
      const node = p.firstChild as Text
      const amount = withdraw ? '梨12' : '梨10'
      for (const append of [true, false]) {
        fireEvent.click(p)
        expect(p.firstChild).toBe(node)
        if (append) node.appendData('0')
        else node.deleteData(amount.length, 1)
        fireEvent.input(p)
        fireEvent.focusOut(p)
        expect(p.textContent).toBe(append ? amount + '0' : amount)
      }
      if (withdraw) await revoke()
      else await correct()
      const selected = withdraw ? '梨10' : '梨12'
      expect(texts(body)).toEqual([selected, '后补'])
      for (const row of [[amount + '0', '后补'], [selected, '后补'], [selected, '尾段']]) {
        undo()
        expect(texts(body)).toEqual(row)
        expect(await copied()).toEqual(row)
        expect(variant(body)).toBe('ft-series')
        expect(publish.canUndo).toBe(row[1] === '后补')
      }
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const [original, html, allowed] of [
  ['梨10', '梨120'],
  ['梨10', '梨12.5'],
  ['梨10', '梨12,000'],
  ['梨10', '梨12，０００'],
  ['10梨', '０．12梨'],
  ['梨10', '梨12<strong>0</strong>'],
  ['梨１０', '梨１２<strong>．</strong>５'],
  ['梨10', '梨120，梨12'],
  ['梨10', '梨12手写，梨 １２'],
  ['梨10', '梨12，3箱', '梨10，3箱'],
  ['梨10', '导语梨12', '导语梨10'],
] as const) {
  it('换版数字单撤保留手改 ' + html, async () => {
    const saved = { ...issue }
    try {
      const [wrong, replacement] = original.includes('１０') ? ['１０', '１２'] : ['10', '12']
      Object.assign(issue, { wrong, correct: replacement, evidence: original })
      const body = await open(original, '尾段')
      await correct()
      edit(body, 1, '后补')
      await change()
      expect(variant(body)).toBe('ft-series')
      const p = body.querySelector('p')!
      fireEvent.click(p)
      p.innerHTML = html
      fireEvent.input(p)
      fireEvent.focusOut(p)
      const current = [p.textContent, '后补']
      if (allowed) {
        await revoke()
        expect(await copied()).toEqual([allowed, '后补'])
        return
      }
      await act(async () => { publish.checkActions!.undo(0) })
      expect(await copied()).toEqual(current)
      expect(texts(body)).toEqual(current)
      expect(body.querySelector('p')!.innerHTML).toBe(html)
      expect(publish.checkState?.fixes[0]?.done).toBe(true)
      expect(ctl.articleSession()!.input.textFixes).toEqual([issue])
      undo()
      await revoke()
      expect(await copied()).toEqual([original, '后补'])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

function typePearNote(body: Element, amount: string, append = false) {
  const p = body.querySelector('p')!
  fireEvent.click(p)
  const node = p.firstChild as Text
  const type = (at: number, count: number, data: string) => {
    const selection = window.getSelection()!
    selection.setBaseAndExtent(node, at, node, at + count)
    const input = { bubbles: true, inputType: 'insertText', data }
    fireEvent(p, new InputEvent('beforeinput', { ...input, cancelable: true }))
    node.replaceData(at, count, data)
    fireEvent(p, new InputEvent('input', input))
  }
  if (append) type(node.length, 0, '注，梨13')
  else {
    type(0, 0, amount + '注，')
    type(node.length - 1, 1, '3')
  }
  fireEvent.focusOut(p)
}

for (const append of [false, true]) {
  it('全撤重开后继续手改，单撤只改原价，正常追加=' + append, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      let body = await open('梨10', '尾段')
      await correct()
      edit(body, 1, '改尾')
      await change()
      undo()
      window.dispatchEvent(new Event('beforeunload'))
      cleanup()
      body = await mount()
      await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(true))
      typePearNote(body, '梨12', append)
      await act(async () => { await publish.checkActions!.undo(0) })
      const expected = [append ? '梨10注，梨13' : '梨12注，梨13', '尾段']
      expect([texts(body), await copied()]).toEqual([expected, expected])
      expect(publish.checkState?.fixes[0]?.done).toBe(!append)
      undo()
      if (!append) await revoke()
      expect(await copied()).toEqual(['梨10', '尾段'])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const [when, deleted] of [
  ['先校对', 0], ['先校对', 1], ['先校对', 2],
  ['删除后校对', 0], ['换版后校对', 0],
  ['不换版', 0], ['不换版', 1],
] as const) {
  it('撤销删段按校对底稿保留原价，' + when + '，删除位置=' + deleted, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('前段', '梨10', '尾段')
      if (when === '先校对' || when === '不换版') await correct()
      edit(body, deleted, '')
      if (when === '删除后校对') await correct()
      if (when !== '不换版') await change()
      if (when === '换版后校对') await correct()
      const expected = ['前段', '梨12', '尾段']
      expect(texts(body)).toEqual(expected.filter((_, i) => i !== deleted))
      undo()
      const preview = texts(body)
      const rich = await copied()
      window.dispatchEvent(new Event('beforeunload'))
      cleanup()
      const reopened = await mount()
      expect([preview, rich, texts(reopened), await copied()]).toEqual([expected, expected, expected, expected])
      expect(ctl.articleSession()!.input.textFixes).toEqual([issue])
      edit(reopened, 2, '再输入')
      if (when !== '不换版') await change('ft-default')
      undo()
      expect([texts(reopened), await copied()]).toEqual([expected, expected])
      if (when !== '不换版') {
        await revoke()
        expect(await copied()).toEqual(['前段', '梨10', '尾段'])
      }
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const [ops, action] of [
  ['首尾', '改正'], ['首尾', '单撤'], ['尾首', '改正'],
  ['首中尾', '改正'], ['尾中首', '单撤'], ['中尾首', '换版后单撤'],
] as const) {
  it('删段和改尾逐撤保留最新校对，' + ops + action, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const original = ops.length === 2 ? ['首段', '梨10', '尾段'] : ['首段', '中段', '梨10', '尾段']
      const body = await open(...original)
      const fix = action === '改正'
      if (!fix) await correct()
      const rows = [...original]
      const history: string[][] = []
      for (const name of ops) {
        history.push([...rows])
        const i = rows.indexOf(name + '段')
        if (name === '尾') {
          edit(body, i, '改尾')
          rows[i] = '改尾'
        } else {
          edit(body, i, '')
          rows.splice(i, 1)
        }
      }
      if (fix) await correct()
      if (action === '单撤') await revoke()
      await change()
      if (action === '换版后单撤') await revoke()
      const expected = (lines: string[]) => lines.map(line => fix && line === '梨10' ? '梨12' : line)
      expect(texts(body)).toEqual(expected(rows))
      for (const prior of history.reverse()) {
        undo()
        expect([texts(body), await copied()]).toEqual([expected(prior), expected(prior)])
        expect(ctl.articleSession()!.input.textFixes).toEqual(fix ? [issue] : [])
      }
      window.dispatchEvent(new Event('beforeunload'))
      cleanup()
      expect(texts(await mount())).toEqual(expected(original))
      expect(await copied()).toEqual(expected(original))
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const deleted of ['首段', '甲款错字']) {
  it('删段和改尾逐撤按原段保留校对，不移到恢复的同文段，删除' + deleted, async () => {
    const keep = deleted === '首段'
    const original = keep ? [deleted, '甲款错字', '甲款错字', '尾段'] : [deleted, '甲款错字', '尾段']
    const body = await open(...original)
    edit(body, 0, '')
    edit(body, original.length - 2, '改尾')
    if (keep) await correct()
    await change()
    if (!keep) await correct()
    undo()
    const step = ['甲款正字', ...original.slice(2)]
    expect([texts(body), await copied()]).toEqual([step, step])
    undo()
    const final = keep ? [deleted, ...step] : original
    expect([texts(body), await copied()]).toEqual([final, final])
    expect(ctl.articleSession()!.input.textFixes).toEqual(keep ? [issue] : [])
  })
}

for (const deleted of [0, 1, 2]) {
  it('删除段落后换版，失效标记只跟随手填价，删除位置=' + deleted, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('前段', '梨10', '乙款一百。')
      await waitFor(() => expect(publish.checkState?.fixes[0]?.fixable).toBe(true))
      edit(body, 1, '梨13')
      edit(body, 1, '梨10')
      if (deleted === 1) await change()
      edit(body, deleted, '')
      await change(deleted === 1 ? 'ft-default' : 'ft-series')
      const target = deleted === 1 ? '乙款一百。' : '梨10'
      await waitFor(() => expect(publish.checkState?.fixes[0]?.evidence).toBe(target))
      await act(async () => { await publish.checkActions!.fix(0) })
      const restored = ['前段', '梨10', deleted === 1 ? '乙款一百元。' : '乙款一百。']
      const expected = restored.filter((_, i) => i !== deleted)
      expect([texts(body), await copied()]).toEqual([expected, expected])
      expect(publish.checkState?.fixes[0]?.done).toBe(deleted === 1)
      undo()
      expect(texts(body)).toEqual(restored)
      await waitFor(() => expect(publish.checkState?.fixes[0]?.evidence).toBe('梨10'))
      await act(async () => { await publish.checkActions!.fix(0) })
      expect(await copied()).toEqual(restored)
      undo()
      expect(texts(body)).toEqual(['前段', '梨13', restored[2]])
      undo()
      await correct()
      expect(await copied()).toEqual(['前段', '梨12', restored[2]])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

it('重开后保留手填段的失效记录，切到同文新稿即清空', async () => {
  let body = await open('甲款错字', '尾段')
  edit(body, 0, '另填')
  edit(body, 0, '甲款错字')
  window.dispatchEvent(new Event('beforeunload'))
  cleanup()
  body = await mount()
  await waitFor(() => expect(publish.checkState?.fixes[0]?.fixable).toBe(true))
  await act(async () => { await publish.checkActions!.fix(0) })
  expect(await copied()).toEqual(['甲款错字', '尾段'])
  await load(['甲款错字', '尾段'])
  await correct()
  expect(texts(body)).toEqual(['甲款正字', '尾段'])
})

for (const withdraw of [true, false]) {
  it('换版重填同文后保护手写价，撤回到原段才允许校对，单撤=' + withdraw, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('梨10', '尾段')
      if (withdraw) await correct()
      edit(body, 1, '后补')
      await change()
      const amount = withdraw ? '梨12' : '梨10'
      typePearNote(body, amount)
      // 覆写整段和按撤销恢复原文是不同操作。即使金额相同，手填价也不承接原校对。
      edit(body, 0, amount)
      await act(async () => {
        if (withdraw) await publish.checkActions!.undo(0)
        else await publish.checkActions!.fix(0)
      })
      expect(publish.checkState?.fixes[0]?.done).toBe(withdraw)
      expect(texts(body)).toEqual([amount, '后补'])
      expect(await copied()).toEqual([amount, '后补'])
      for (const row of [[amount + '注，梨13', '后补'], [amount, '后补']]) {
        undo()
        expect(texts(body)).toEqual(row)
        expect(await copied()).toEqual(row)
      }
      // 回放到真正的原段，校对与单撤才能继续，上一段的历史也要保留。
      if (withdraw) await revoke()
      else await correct()
      const selected = withdraw ? '梨10' : '梨12'
      expect(await copied()).toEqual([selected, '后补'])
      undo()
      expect(texts(body)).toEqual([selected, '尾段'])
      expect(await copied()).toEqual([selected, '尾段'])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const [mode, replay] of [
  ['句首插入同文再改原数'],
  ['插入改数后再次换版'],
  ['原数后追加'],
  ['句首插入同文再改原数', '撤尾'],
  ['插入改数后再次换版', '撤尾'],
  ['句首插入同文再改原数', '撤尾后换版'],
  ['句首插入同文再改原数', '撤尾后再输入'],
  ['原数后追加', '撤尾'],
] as const) {
  it('换版单撤只改原数，' + mode + (replay ? '，' + replay : ''), async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('梨10', '尾段')
      await correct()
      edit(body, 1, '后补')
      await change()
      expect(variant(body)).toBe('ft-series')
      const append = mode === '原数后追加'
      typePearNote(body, '梨12', append)
      if (mode === '插入改数后再次换版') await change('ft-default')
      if (replay) {
        edit(body, 1, '二改')
        undo()
        if (replay === '撤尾后换版') await change('ft-default')
        if (replay === '撤尾后再输入') {
          edit(body, 0, '梨12注，梨13续')
          undo()
        }
        await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(true))
      }
      expect(texts(body)).toEqual(['梨12注，梨13', '后补'])
      await act(async () => { publish.checkActions!.undo(0) })
      const expected = [append ? '梨10注，梨13' : '梨12注，梨13', '后补']
      expect(await copied()).toEqual(expected)
      expect(texts(body)).toEqual(expected)
      expect(publish.checkState?.fixes[0]?.done).toBe(!append)
      expect(ctl.articleSession()!.input.textFixes).toEqual(append ? [] : [issue])
      if (!replay && mode === '句首插入同文再改原数') {
        window.dispatchEvent(new Event('beforeunload'))
        cleanup()
        expect(texts(await mount())).toEqual(expected)
        expect(await copied()).toEqual(expected)
        return
      }
      undo()
      if (!append) await revoke()
      expect(await copied()).toEqual(['梨10', '后补'])
      undo()
      expect(await copied()).toEqual(['梨10', '尾段'])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const undoWord of [false, true]) {
  it('同节点重填价格后换版，旁词仍能' + (undoWord ? '单撤' : '单改'), async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('前稿')
      const line = undoWord ? '乙款一百。梨10' : '梨10元，乙款一百。'
      const blocks = [line, '尾段'].map((text, i) => ({ k: 'txt', runs: [{ type: 'txt', text, bold: i === 0 }] }))
      await act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
      await waitFor(() => expect(publish.checkState?.fixes[1]?.fixable).toBe(true))
      if (undoWord) {
        await act(async () => { publish.checkActions!.fix(1) })
        await waitFor(() => expect(publish.checkState?.fixes[1]?.done).toBe(true))
        revisitPrice(body, '再次失焦', () => {})
      } else {
        const p = body.querySelector('p')!
        editPrice(p, '选删重输', true)
        fireEvent.focusOut(p)
        edit(body, 1, '改尾')
      }
      await change()
      expect(variant(body)).toBe('ft-series')
      await waitFor(() => expect(publish.checkState?.fixes[1]?.done).toBe(undoWord))
      await act(async () => {
        if (undoWord) publish.checkActions!.undo(1)
        else publish.checkActions!.fix(1)
      })
      const expected = undoWord ? [line + extraPrice, '尾段'] : [line.replace('一百', '一百元'), '改尾']
      expect(texts(body)).toEqual(expected)
      await act(async () => { publish.checkActions!.fix(0) })
      expect([texts(body), await copied()]).toEqual([expected, expected])
      expect(publish.checkState?.fixes.map(f => f.done)).toEqual([false, !undoWord])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const undoOther of [false, true]) {
  it('同价重填后撤尾再换版，保留同段旁词的单改和单撤，单撤=' + undoOther, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10元' })
      const body = await open('前稿')
      const blocks = [
        { k: 'txt', runs: [{ type: 'txt', text: '乙款一百。' }, { type: 'txt', text: '梨10元', bold: true }] },
        { k: 'txt', runs: [{ type: 'txt', text: '尾段' }] },
      ]
      await act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
      const applyOther = async (undo: boolean) => {
        await waitFor(() => expect(publish.checkState?.fixes[1]?.done).toBe(undo))
        if (!undo) expect(publish.checkState?.fixes[1]?.fixable).toBe(true)
        await act(async () => {
          if (undo) publish.checkActions!.undo(1)
          else publish.checkActions!.fix(1)
        })
      }
      if (undoOther) await applyOther(false)
      revisitPrice(body, '再次失焦', () => {})
      await change()
      expect(variant(body)).toBe('ft-series')
      await applyOther(undoOther)
      const expected = [(undoOther ? '乙款一百。' : '乙款一百元。') + '梨10元' + extraPrice, '尾段']
      expect([texts(body), await copied()]).toEqual([expected, expected])
      expect(publish.checkState?.fixes[1]?.done).toBe(!undoOther)
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const [action, split] of [
  ['改正'], ['全部改正'], ['撤销'],
  ['撤销', '首次换版'], ['撤销', '重开换版'],
] as const) {
  const title = split
    ? '续写失焦后重填同价，撤尾后' + split + '不能单撤手填价'
    : '换版后选删加粗金额再逐字填回，' + action + '只在撤回到原稿后生效'
  it(title, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10元' })
      let body = await open('前稿')
      const other = action === '全部改正' ? '乙款一百。' : '旁段'
      const blocks = ['梨10元', other, '尾段'].map((text, i) => ({ k: 'txt', runs: [{ type: 'txt', text, bold: i === 0 }] }))
      await act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
      const done = action === '撤销'
      if (done) await correct()
      if (split) editPrice(body.querySelector('p')!, '只追加')
      else {
        edit(body, 2, '后补')
        await change()
        expect(variant(body)).toBe('ft-series')
      }

      const p = body.querySelector('p')!
      const before = p.innerHTML
      fireEvent.click(p)
      expect(p.getAttribute('contenteditable')).toBe('true')
      const node = p.querySelector('strong')!.firstChild as Text
      const selection = window.getSelection()!
      const press = (key: string) => {
        const data = key === 'Backspace' ? null : key
        const input = { bubbles: true, inputType: data ? 'insertText' : 'deleteContentBackward', data }
        expect(fireEvent.keyDown(p, { key })).toBe(true)
        expect(fireEvent(p, new InputEvent('beforeinput', { ...input, cancelable: true }))).toBe(true)
        const at = selection.anchorOffset
        if (data) node.insertData(at, data)
        else selection.getRangeAt(0).deleteContents()
        selection.collapse(node, at + (data?.length ?? 0))
        fireEvent(p, new InputEvent('input', input))
        fireEvent.keyUp(p, { key })
      }
      const digits = done ? '12' : '10'
      selection.setBaseAndExtent(node, 1, node, 3)
      press('Backspace')
      expect(node.data).toBe(split ? '梨元' + extraPrice : '梨元')
      for (const key of digits) press(key)
      if (!split) {
        selection.collapse(node, node.length)
        for (const key of extraPrice) press(key)
      }
      fireEvent.focusOut(p)

      const apply = async () => {
        await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(done))
        await act(async () => {
          if (done) await publish.checkActions!.undo(0)
          else if (action === '全部改正') await publish.checkActions!.fixAll()
          else await publish.checkActions!.fix(0)
        })
      }
      const price = '梨' + digits + '元'
      if (split) {
        expect(p.innerHTML).toBe(before)
        const expected = [price + extraPrice, other, '尾段']
        edit(body, 2, '改尾')
        undo()
        const reopen = split === '重开换版'
        if (reopen) {
          window.dispatchEvent(new Event('beforeunload'))
          cleanup()
          body = await mount()
        }
        await change()
        expect(variant(body)).toBe('ft-series')
        expect(texts(body)).toEqual(expected)
        expect(ctl.articleSession()!.input.textFixes).toEqual([issue])
        // 重开后校对面板不再返回旧建议，直接请求引擎单撤。
        if (reopen) await act(async () => { await engine.setTextFixes([], { bodyEdited: true }) })
        else await apply()
        expect([texts(body), await copied()]).toEqual([expected, expected])
        expect(ctl.articleSession()!.input.textFixes).toEqual([issue])
        if (reopen) return
        undo() // 同文重填不占一条历史，本次应撤掉续写。
        expect(texts(body)).toEqual([price, other, '尾段'])
        expect(publish.canUndo).toBe(false)
        await revoke()
        expect(await copied()).toEqual(['梨10元', other, '尾段'])
        return
      }
      const hand = [price + extraPrice, other, '后补']
      for (const replay of [false, true]) {
        if (replay) {
          edit(body, 2, '二改')
          undo()
        }
        expect(texts(body)).toEqual(hand)
        await apply()
        expect(texts(body)).toEqual(hand)
        expect(await copied()).toEqual(hand)
        expect(publish.checkState?.fixes[0]?.done).toBe(done)
      }
      undo()
      expect(texts(body)).toEqual([price, other, '后补'])
      undo()
      expect(texts(body)).toEqual([price, other, '尾段'])
      expect(publish.canUndo).toBe(false)
      await apply()
      expect(await copied()).toEqual([done ? '梨10元' : '梨12元', action === '全部改正' ? '乙款一百元。' : other, '尾段'])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const [mode, keep, switches = 0] of [
  ['选删重输', true], ['逐字退格重输', true], ['重输后重开', true],
  ['选删重输', true, 1], ['逐字退格重输', true, 2], ['重输后重开', true, 2],
  ['选删后撤回删除', false, 1], ['只追加', false, 2], ['未改', false, 1],
  ['选删后撤回删除', false], ['只追加', false], ['未改', false],
] as const) {
  it('全撤重开后单撤校对只回退仍能定位的原价，' + mode + '，再换版' + switches + '次', async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      let body = await open('前稿')
      const blocks = ['梨10', '尾段'].map((text, i) => ({ k: 'txt', runs: [{ type: 'txt', text, bold: i === 0 }] }))
      await act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
      await correct()
      edit(body, 1, '改尾')
      await change()
      undo()
      if (mode === '重输后重开') editPrice(body.querySelector('p')!, '选删重输', true)
      window.dispatchEvent(new Event('beforeunload'))
      cleanup()
      body = await mount()
      await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(true))
      expect(publish.checkState?.fixes[0]?.spot).toBeNull()
      expect(texts(body)).toEqual(['梨12', '尾段'])
      const p = body.querySelector('p')!
      if (mode !== '未改' && mode !== '重输后重开') editPrice(p, mode, mode !== '只追加')
      if (mode === '逐字退格重输' || switches) fireEvent.focusOut(p)
      if (switches) await change('ft-default')
      if (switches === 2) await change('ft-series')
      await act(async () => { await publish.checkActions!.undo(0) })
      const expected = [(keep ? '梨12' : '梨10') + (mode === '只追加' ? extraPrice : ''), '尾段']
      expect([texts(body), await copied()]).toEqual([expected, expected])
      expect(ctl.articleSession()!.input.textFixes).toEqual(keep ? [issue] : [])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const mode of ['选删重输', '逐字退格重输', '先续写再重输', '选删后撤回删除'] as const) {
  it('重输后改尾再换版，撤尾只恢复该步之前的原价保护，' + mode, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('前稿')
      const blocks = ['梨10', '尾段'].map((text, i) => ({ k: 'txt', runs: [{ type: 'txt', text, bold: i === 0 }] }))
      const importPrice = () => act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
      await importPrice()
      await correct()
      const p = body.querySelector('p')!
      const append = mode === '先续写再重输'
      if (append) editPrice(p, '只追加')
      editPrice(p, append ? '选删重输' : mode, true)
      fireEvent.focusOut(p)
      expect(publish.canUndo).toBe(append)
      edit(body, 1, '改尾')
      await change()
      expect(variant(body)).toBe('ft-series')
      undo()
      expect(publish.canUndo).toBe(append)
      const suffix = append ? extraPrice : ''
      expect(texts(body)).toEqual(['梨12' + suffix, '尾段'])
      await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(true))
      await act(async () => { await publish.checkActions!.undo(0) })
      const keep = mode !== '选删后撤回删除'
      const expected = [(keep ? '梨12' : '梨10') + suffix, '尾段']
      expect([texts(body), await copied()]).toEqual([expected, expected])
      expect(ctl.articleSession()!.input.textFixes).toEqual(keep ? [issue] : [])
      if (append) {
        undo()
        expect(publish.canUndo).toBe(false)
        expect(texts(body)).toEqual(['梨12', '尾段'])
        await revoke()
        expect(await copied()).toEqual(['梨10', '尾段'])
      }
      if (mode === '选删重输') {
        const id = ctl.store.get().articleId
        await importPrice()
        expect(ctl.store.get().articleId).not.toBe(id)
        await correct()
        expect(await copied()).toEqual(['梨12', '尾段'])
        await revoke()
        expect(await copied()).toEqual(['梨10', '尾段'])
      }
    } finally {
      Object.assign(issue, saved)
    }
  })
}

it('删首改尾再换版，撤尾保留原段旁词校对和手填价', async () => {
  const saved = { ...issue }
  try {
    Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
    const body = await open('前稿')
    const blocks = ['首段', '乙款一百。梨10元', '尾段'].map((text, i) =>
      ({ k: 'txt', runs: [{ type: 'txt', text, bold: i === 1 }] }))
    await act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
    await waitFor(() => expect(publish.checkState?.fixes[1]?.fixable).toBe(true))
    const p = body.querySelectorAll('p')[1]
    editPrice(p, '选删重输', true)
    fireEvent.focusOut(p)
    edit(body, 0, '')
    edit(body, 1, '改尾')
    await act(async () => { publish.checkActions!.fix(1) })
    await waitFor(() => expect(publish.checkState?.fixes[1]?.done).toBe(true))
    await change()
    const expected = ['乙款一百元。梨10元', '尾段']
    undo()
    expect([texts(body), await copied()]).toEqual([expected, expected])
    undo()
    await act(async () => { publish.checkActions!.fix(0) })
    expect(await copied()).toEqual(['首段', ...expected])
  } finally {
    Object.assign(issue, saved)
  }
})

for (const [prefix, bold, at, data, wrong, correctTo, undoPrice, edited, allowed] of [
  ['原价', '10元', 0, '2', '原价', '原价1', false, '原价210元'],
  ['原价', '10', 2, '2', '原价', '原价1', false, '原价102'],
  ['原价210元', '', 2, '', '原价', '原价1', false, '原价10元'],
  ['原价120元', '', 3, '', '原价', '原价1', false, '原价10元'],
  ['原价1', '', 2, '2', '原价1', '原价', true, '原价2'],
  ['原', '价1', 1, '2', '价1', '价', true, '原价2'],
  ['现价', '10元', 0, '2', '现价', '原价', true, '原价210元', '现价210元'],
  ['20盒，原价10元', '', 6, '2', '20', '22', false, '20盒，原价210元', '22盒，原价210元'],
] as const) {
  it('手改数字换版，' + prefix + (bold ? '加粗' + bold : '') + (undoPrice ? '单撤' : '校对'), async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong, correct: correctTo, evidence: wrong })
      const body = await open('前稿')
      const runs = [prefix, bold].filter(Boolean).map((text, i) => ({ type: 'txt', text, bold: i === 1 }))
      const blocks = [{ k: 'txt', runs }, { k: 'txt', runs: [{ type: 'txt', text: '尾段' }] }]
      await act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
      await waitFor(() => expect(publish.checkState?.fixes[0]?.fixable).toBe(true))
      if (undoPrice) await correct()
      const p = body.querySelector('p')!
      fireEvent.click(p)
      const node = (bold ? p.querySelector('strong')! : p).firstChild as Text
      const selection = window.getSelection()!
      selection.setBaseAndExtent(node, at, node, at + (data ? 0 : 1))
      const init = { inputType: data ? 'insertText' : 'deleteContentBackward', data: data || null }
      expect(fireEvent.keyDown(p, { key: data || 'Backspace' })).toBe(true)
      expect(fireEvent(p, new InputEvent('beforeinput', { ...init, bubbles: true, cancelable: true }))).toBe(true)
      if (data) node.insertData(at, data)
      else selection.getRangeAt(0).deleteContents()
      fireEvent.input(p, init)
      selection.removeAllRanges()
      fireEvent.focusOut(p)
      await change()
      expect(texts(body)).toEqual([edited, '尾段'])
      await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(undoPrice))
      await act(async () => {
        if (undoPrice) await publish.checkActions!.undo(0)
        else await publish.checkActions!.fix(0)
      })
      const rows = [allowed ?? edited, '尾段']
      expect([texts(body), await copied()]).toEqual([rows, rows])
      const done = allowed ? !undoPrice : undoPrice
      expect(publish.checkState?.fixes[0]?.done).toBe(done)
      expect(ctl.articleSession()!.input.textFixes || []).toEqual(done ? [issue] : [])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

function retypeNumber(p: Element, digits: string, prefix = '') {
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  const node = p.firstChild as Text
  const start = node.data.indexOf(digits)
  const selection = window.getSelection()!
  const input = (at: number, count: number, data: string) => {
    const range = document.createRange()
    range.setStart(node, at)
    range.setEnd(node, at + count)
    selection.removeAllRanges()
    selection.addRange(range)
    const init = { inputType: data ? 'insertText' : 'deleteContentBackward', data: data || null }
    expect(fireEvent.keyDown(p, { key: data || 'Backspace' })).toBe(true)
    expect(fireEvent(p, new InputEvent('beforeinput', { ...init, bubbles: true, cancelable: true }))).toBe(true)
    if (count) range.deleteContents()
    else node.insertData(at, data)
    fireEvent.input(p, init)
    selection.removeAllRanges()
  }
  if (digits) {
    input(start, digits.length, '')
    for (let i = 0; i < digits.length; i++) input(start + i, 0, digits[i])
  }
  if (prefix) input(0, 0, prefix)
  fireEvent.focusOut(p)
}

for (const [line, digits, wrong, right, evidence] of [
  ['20盒，梨10元', '20', '10', '12', '梨10'],
  ['梨10元，甲款错字', '10', '错字', '正字', '甲款错字'],
] as const) {
  for (const action of ['撤尾', '撤删段后单撤', '全撤后单撤']) {
    it('重输数字再改尾，换版校对后' + action + '保留原段旁词和单撤，' + line, async () => {
      const saved = { ...issue }
      try {
        Object.assign(issue, { wrong, correct: right, evidence })
        const body = await open('首段', line, '尾段')
        retypeNumber(body.querySelectorAll('p')[1], digits)
        edit(body, 2, '改尾')
        const deleted = action !== '撤尾'
        if (deleted) edit(body, 0, '')
        await change()
        await correct()
        const check = async (fixed: boolean, tail: string) => {
          const expected = ['首段', fixed ? line.replace(wrong, right) : line, tail]
          expect([texts(body), await copied()]).toEqual([expected, expected])
          expect(ctl.articleSession()!.input.textFixes).toEqual(fixed ? [issue] : [])
        }
        undo()
        await check(true, deleted ? '改尾' : '尾段')
        const early = action === '撤删段后单撤'
        if (early) await revoke()
        if (deleted) undo()
        if (deleted) await check(!early, '尾段')
        if (!early) await revoke()
        await check(false, '尾段')
      } finally {
        Object.assign(issue, saved)
      }
    })
  }
}

for (const accepted of [true, false]) {
  it('重输数字再改尾和删首，恢复旁词后仍保护原价，先校对=' + accepted, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('首段', '乙款一百。梨10元', '尾段')
      const fixWord = async () => {
        await waitFor(() => expect(publish.checkState?.fixes[1]?.fixable).toBe(true))
        await act(async () => { await publish.checkActions!.fix(1) })
        await waitFor(() => expect(publish.checkState?.fixes[1]?.done).toBe(true))
      }
      if (accepted) await fixWord()
      retypeNumber(body.querySelectorAll('p')[1], '10')
      edit(body, 2, '改尾')
      edit(body, 0, '')
      await change()
      if (!accepted) await fixWord()
      for (const tail of ['改尾', '尾段']) {
        undo()
        await waitFor(() => expect(publish.checkState?.fixes[1]?.done).toBe(true))
        await act(async () => { await publish.checkActions!.fix(0) })
        const expected = ['首段', '乙款一百元。梨10元', tail]
        expect([texts(body), await copied()]).toEqual([expected, expected])
        expect(publish.checkState?.fixes.map(f => f.done)).toEqual([false, true])
      }
      await act(async () => { await publish.checkActions!.undo(1) })
      expect(await copied()).toEqual(['首段', '乙款一百。梨10元', '尾段'])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

async function revokePrice() {
  const price = () => publish.checkState?.fixes.findIndex(f => f.wrong === '10') ?? -1
  await waitFor(() => expect(publish.checkState?.fixes[price()]?.done).toBe(true))
  await act(async () => { await publish.checkActions!.undo(price()) })
  await waitFor(() => expect(publish.checkState?.fixes[price()]?.done).toBe(false))
}

for (const correction of ['正字', '梨10元']) {
  it('换版撤销按原段保留两笔校对，首笔改成' + correction, async () => {
    const saved = { ...issue }
    try {
      issue.correct = correction
      const body = await open('首段', '甲款错字，梨10元', '尾段')
      await correct()
      edit(body, 0, '')
      edit(body, 1, '改尾')
      await change()
      await waitFor(() => expect(publish.checkState?.fixes[1]?.fixable).toBe(true))
      await act(async () => { await publish.checkActions!.fix(1) })
      await waitFor(() => expect(publish.checkState?.fixes[1]?.done).toBe(true))
      const line = '甲款' + correction + '，梨12元'
      expect(texts(body)).toEqual([line, '改尾'])
      for (const expected of [[line, '尾段'], ['首段', line, '尾段']]) {
        undo()
        expect([texts(body), await copied()]).toEqual([expected, expected])
        expect(ctl.articleSession()!.input.textFixes?.length).toBe(2)
      }
      await revokePrice()
      expect(await copied()).toEqual(['首段', '甲款' + correction + '，梨10元', '尾段'])
    } finally {
      Object.assign(issue, saved)
    }
  })
}

for (const [ops, prior] of [['尾句', false], ['首句尾', true], ['尾句首', true]] as const) {
  it('换版撤标点与删段时保留同段手填数量和价格校对，' + ops, async () => {
    const saved = { ...issue }
    try {
      Object.assign(issue, { wrong: '10', correct: '12', evidence: '梨10' })
      const body = await open('首段', prior ? '20盒，乙款一百。梨10元' : '20盒，梨10元', '尾段')
      if (prior) {
        await waitFor(() => expect(publish.checkState?.fixes[1]?.fixable).toBe(true))
        await act(async () => { await publish.checkActions!.fix(1) })
        await waitFor(() => expect(publish.checkState?.fixes[1]?.done).toBe(true))
      }
      retypeNumber(body.querySelectorAll('p')[1], '20')
      const history: string[][] = []
      for (const op of ops) {
        const rows = texts(body).map(text => text ?? '')
        history.push(rows)
        if (op === '句') {
          const p = body.querySelectorAll('p')[rows.findIndex(row => row.includes('梨'))]
          fireEvent.click(p)
          const node = p.firstChild as Text
          node.appendData('。')
          fireEvent.input(p, { inputType: 'insertText', data: '。' })
          fireEvent.focusOut(p)
        } else {
          edit(body, rows.indexOf(op + '段'), op === '尾' ? '改尾' : '')
        }
      }
      await change()
      await correct()
      for (const step of [...history].reverse()) {
        undo()
        const expected = step.map(row => row.replace('梨10', '梨12'))
        expect([texts(body), await copied()]).toEqual([expected, expected])
      }
      await revokePrice()
      expect([texts(body), await copied()]).toEqual([history[0], history[0]])
    } finally {
      Object.assign(issue, saved)
    }
  })
}
for (const split of [false, true]) {
  for (const undoPrice of [true, false]) {
    for (const replay of ['直接', '换版', '撤尾换版', '换版撤尾', '换两次']) {
      it('换版金额边界校验，' + replay + '，分行=' + split + '，单撤=' + undoPrice, async () => {
        const saved = { ...issue }
        try {
          const prefix = split ? (undoPrice ? '商品编号2' : '商品编号1') : (undoPrice ? '原价2' : '原价')
          const replacement = split ? (undoPrice ? '商品编号1' : '商品编号2') : (undoPrice ? '原价' : '原价1')
          Object.assign(issue, { wrong: prefix, correct: replacement, evidence: prefix })
          const body = await open('换价')
          const blocks = [
            { k: 'txt', runs: [{ type: 'txt', text: prefix }, { type: 'txt', text: '10元', bold: true }] },
            { k: 'txt', runs: [{ type: 'txt', text: '尾段' }] },
          ]
          await act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
          await waitFor(() => expect(publish.checkState?.fixes[0]?.fixable).toBe(true))
          if (undoPrice) await correct()
          const p = body.querySelectorAll('p')[0]
          editPrice(p, '选删重输', true)
          fireEvent.focusOut(p)
          edit(body, 1, '改尾')
          if (replay === '撤尾换版') undo()
          if (replay !== '直接') await change()
          if (replay === '换版撤尾') undo()
          if (replay === '换两次') await change('ft-default')
          await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(undoPrice))
          await act(async () => {
            if (undoPrice) await publish.checkActions!.undo(0)
            else await publish.checkActions!.fix(0)
          })
          if (split) expect(body.querySelector('br')).not.toBeNull()
          const expected = split ? '商品编号210元' : '原价10元'
          expect([texts(body)[0], (await copied())[0]]).toEqual([expected, expected])
          expect(publish.checkState?.fixes[0]?.done).toBe(split ? !undoPrice : undoPrice)
        } finally { Object.assign(issue, saved) }
      })
    }
  }
}

for (const [digits, prefix, changeTo] of [
  ['10', '新', '原价1'], ['１０', '新', '原价１'], ['10', '本周', '原价2.'],
  ['10', '新', '新价'], ['', '新', '原价1'],
] as const) {
  for (const again of [false, true]) {
    it('重输价格并在段首加字后换版，' + digits + prefix + changeTo + again, async () => {
      const saved = { ...issue }
      try {
        Object.assign(issue, { wrong: '原价', correct: changeTo, evidence: '原价' })
        const amount = (digits || '10') + '元'
        const body = await open('原价' + amount, '尾段')
        retypeNumber(body.querySelector('p')!, digits, prefix)
        await change()
        if (again) await change('ft-default')
        await waitFor(() => expect(publish.checkState?.fixes[0]?.done).toBe(false))
        await act(async () => { await publish.checkActions!.fix(0) })
        const safe = !digits || changeTo === '新价'
        const expected = prefix + (safe ? changeTo : '原价') + amount
        expect([texts(body)[0], (await copied())[0]]).toEqual([expected, expected])
        expect(publish.checkState?.fixes[0]?.done).toBe(safe)
      } finally {
        Object.assign(issue, saved)
      }
    })
  }
}

// 配图加载完会去掉图上的加载标记，预览的 HTML 跟着变，但没有人改过正文。
// 每排一次就让一张图加载完，相当于等待时配图陆续到。
async function openWithSlowImages() {
  const body = await start()
  const blocks = [{ k: 'txt', runs: [{ type: 'txt', text: '甲款错字' }] },
    ...['a', 'b', 'c'].map(name => ({ k: 'img', src: 'https://cdn.example.com/' + name + '.jpg', runs: [] })),
    { k: 'txt', runs: [{ type: 'txt', text: '尾段' }] }]
  await act(async () => { expect(await engine.handleBlocks({ blocks }, { bodyOnly: true })).toBe(true) })
  expect(body.querySelectorAll('img.wx-img-loading')).toHaveLength(3)
  const loadOne = () => { body.querySelector('img.wx-img-loading')?.dispatchEvent(new Event('load')) }
  return { body, blocks, loadOne, words: () => texts(body).filter(Boolean) }
}

it('手改后切版式，等待时配图陆续加载完，照常换成新版式', async () => {
  const { body, loadOne, words } = await openWithSlowImages()
  edit(body, 4, '改尾')
  duringRender = loadOne
  await change()
  expect(Array.from(body.querySelectorAll('p'), p => p.dataset.variant)).toEqual(Array(5).fill('ft-series'))
  expect(words()).toEqual(['甲款错字', '改尾'])
})

it('转载首次切版式，等待时配图加载完不算改过正文', async () => {
  const { body, blocks, loadOne } = await openWithSlowImages()
  duringRender = loadOne
  await act(async () => {
    expect(await engine.importArticleInput({ kind: 'blocks', payload: { blocks }, bodyOnly: true, isRepost: true } as never,
      { origin: 'reprint-variant-switch', rulesAlreadyReady: true } as never)).toBe(true)
  })
  expect(ctl.store.get().chrome?.error || '').toBe('')
  expect(body.querySelectorAll('img')).toHaveLength(3)
})

it('撤销重排时配图加载完，这一次撤销仍要生效', async () => {
  const { body, loadOne, words } = await openWithSlowImages()
  edit(body, 4, '改尾')
  await change()
  duringRender = loadOne
  undo()
  await waitFor(() => expect(words()).toEqual(['甲款错字', '尾段']))
})

it('撤销后配图才加载完，校对仍能改正', async () => {
  const { body, loadOne, words } = await openWithSlowImages()
  edit(body, 4, '改尾')
  await change()
  undo()
  loadOne()
  await correct()
  expect(words()).toEqual(['甲款正字', '尾段'])
})
