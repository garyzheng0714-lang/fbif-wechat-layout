import { editPrice, extraPrice, priceEdits, priceVisits, revisitPrice, inputPaths, undoReplacement } from './price-input-225'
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
      id: path.slice('templates/'.length, -3), formats: ['.md'], copyTarget: 'foodtalks-cms',
      processBlocks: ({ blocks }: { blocks: { text?: string; runs?: { text: string }[] }[] }) => ({
        lines: blocks.map(b => '<p>' + (b.text ?? b.runs?.map(r => r.text).join('')) + '</p>'),
        imgN: 0, headingN: 0,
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

async function switchSeries() {
  const id = ctl.store.get().articleId
  act(() => ctl.switchAccount('ft-series'))
  await waitFor(() => {
    expect(ctl.store.get().account?.id).toBe('ft-series')
    expect(ctl.store.get().switching).toBe(false)
    expect(ctl.store.get().articleId).toBe(id)
  })
}

it('手改后校对增加字数，Ctrl+Z 只撤手改，不重复补字', async () => {
  const body = await open('金额一百', [{ wrong: '一百', correct: '一百元', evidence: '金额一百' }])
  edit(body.firstElementChild!, '金额一百后补')
  await click('改正')
  expect(body.textContent).toBe('金额一百元后补')
  undoEdit()
  expect(body.textContent).toBe('金额一百元')
  expect(engine.captureSnapshot().closure_state.article_copy).toBe('<p>金额一百元</p>')
  await click('撤销')
  expect(body.textContent).toBe('金额一百')
})

it('手改换版后单撤和再改都保留后补，复制正文同步', async () => {
  const body = await open('甲稿错字')
  await click('改正')
  edit(body.firstElementChild!, '甲稿正字后补')
  await switchSeries()
  await click('撤销')
  expect(body.textContent).toBe('甲稿错字后补')
  expect(engine.captureSnapshot().closure_state.article_copy).toBe('<p>甲稿错字后补</p>')
  await click('改正')
  expect(body.textContent).toBe('甲稿正字后补')
})

it('换版后目标冲突时保留手写，Ctrl+Z 恢复目标后能单撤', async () => {
  const body = await open('甲稿错字')
  await click('改正')
  edit(body.firstElementChild!, '手写替换')
  await switchSeries()
  await click('撤销')
  expect(body.textContent).toBe('手写替换')
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(true)
  undoEdit()
  expect(body.textContent).toBe('甲稿正字')
  await click('撤销')
  expect(body.textContent).toBe('甲稿错字')
})

it('先单撤再换版，Ctrl+Z 不带回已撤校对，之后仍能改正', async () => {
  const body = await open('甲稿错字')
  await click('改正')
  edit(body.firstElementChild!, '甲稿正字后补')
  await click('撤销')
  expect(body.textContent).toBe('甲稿错字后补')
  await switchSeries()
  undoEdit()
  expect(body.textContent).toBe('甲稿错字')
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
  expect(engine.captureSnapshot().closure_state.article_copy).toBe('<p>甲稿错字</p>')
  await click('改正')
  expect(body.textContent).toBe('甲稿正字')
})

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

const photo = '<img src="https://img.example/photo.png">'

// 按下按钮后，趁排版还没做完，再让页面上发生一件事。
async function clickThen(name: string, during: () => void) {
  const button = (await screen.findAllByRole('button', { name }))[0]
  await act(async () => {
    fireEvent.click(button)
    during()
  })
  await waitFor(() => expect(ctl.store.get().ftCheck?.busy).toBe(false))
}

for (const event of ['load', 'error'] as const) {
  it('配图' + (event === 'load' ? '加载完' : '加载失败') + '不算手改，仍能改正和撤销', async () => {
    const body = await open('甲稿错字' + photo)
    const img = body.querySelector('img')!
    expect(img.className).toBe('wx-img-loading')
    fireEvent[event](img)
    expect(img.hasAttribute('class')).toBe(false)
    await click('改正')
    expect(body.textContent).toBe('甲稿正字')
    fireEvent[event](body.querySelector('img')!)
    await click('撤销')
    expect(body.textContent).toBe('甲稿错字')
    expect(toast).not.toHaveBeenCalled()
  })
}

it('等待重排时配图才加载完、定位高亮才消失，也不算手改', async () => {
  const body = await open(['甲稿错字' + photo, '乙原文'])
  body.children[1].classList.add('ed-site-flash')
  await clickThen('改正', () => {
    fireEvent.load(body.querySelector('img')!)
    body.children[1].removeAttribute('class')
  })
  expect(paragraphs(body)).toEqual(['甲稿正字', '乙原文'])
  expect(toast).not.toHaveBeenCalled()
})

it('等待重排时点进段落或打了字，保留现场并提示', async () => {
  for (const type of [false, true]) {
    const body = await open(['甲稿错字', '乙原文'])
    const p = body.children[1]
    await clickThen('改正', () => {
      fireEvent.click(p)
      if (type) p.append('手写')
    })
    expect(body.children[1]).toBe(p)
    expect(p.getAttribute('contenteditable')).toBe('true')
    expect(paragraphs(body)).toEqual(['甲稿错字', type ? '乙原文手写' : '乙原文'])
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
    toast.mockClear()
    cleanup()
    ctl.dispose()
  }
})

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

for (const mobile of [false, true]) {
  it((mobile ? '手机' : '桌面') + '删除开头条目后撤掉增字校对，逐步撤销不漏字也不重复补字', async () => {
    const body = await open(['开头', '金额一百', '尾段'], [{ wrong: '一百', correct: '一百元', evidence: '金额一百' }], mobile)
    await click('改正')
    edit(body.children[0], '')
    edit(body.children[1], '尾段手写')
    await click('撤销')
    expect(paragraphs(body)).toEqual(['金额一百', '尾段手写'])
    undoEdit()
    expect(paragraphs(body)).toEqual(['金额一百', '尾段'])
    await click('改正')
    undoEdit()
    expect(paragraphs(body)).toEqual(['开头', '金额一百元', '尾段'])
    expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(true)
  })
}

// 用实际格式条处理还未失焦的输入，jsdom 只补齐选区的几何信息。
function changeLevel(block: Element, label: string, text?: string) {
  fireEvent.click(block)
  expect(block.getAttribute('contenteditable')).toBe('true')
  if (text !== undefined) {
    block.textContent = text
    fireEvent.input(block, { inputType: 'insertText', data: text })
  }
  const selection = window.getSelection()!
  const range = document.createRange()
  range.selectNodeContents(block)
  const proto = window.Range.prototype
  const rect = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect')
  if (!rect) Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true, value: () => new window.DOMRect(30, 80, 40, 20),
  })
  selection.removeAllRanges()
  selection.addRange(range)
  try {
    fireEvent(document, new Event('selectionchange'))
    const button = screen.getByRole('button', { name: label })
    fireEvent.mouseDown(button)
    fireEvent.click(button)
  } finally {
    selection.removeAllRanges()
    if (!rect) Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}

const pear = { wrong: '10', correct: '12', evidence: '梨1210' }

it('手动稿隔空行改梨后，前段输入直接切标题，单撤再撤样式不能改上标', async () => {
  const body = await open(['前段', '<br>', '梨<sup>12</sup>10'], [pear])
  const original = body.innerHTML
  expect(body.children[1].innerHTML).toBe('<br>')
  expect(body.lastElementChild!.innerHTML).toBe('梨<sup>12</sup>10')
  await click('改正')
  expect(body.lastElementChild!.innerHTML).toBe('梨<sup>12</sup>12')
  changeLevel(body.children[0], '小标题', '手写')
  const title = body.querySelector('h3')!
  expect(title.textContent).toBe('手写')
  expect(body.querySelector('br')).toBeNull()
  fireEvent.focusOut(title)
  await click('撤销')
  expect(body.lastElementChild!.innerHTML).toBe('梨<sup>12</sup>10')
  undoEdit()
  expect(body.innerHTML).toBe(original.replace('前段', '手写'))
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
  undoEdit()
  expect(body.innerHTML).toBe(original)
  expect(ctl.store.get().site?.bodyEdited).toBe(false)
})

for (const mobile of [false, true]) {
  const device = mobile ? '手机' : '桌面'
  for (const [name, level, gap, line, evidence] of [
    ['上标同值', '大标题', '<br>', '梨<sup>12</sup>10', '梨1210'],
    ['下标同值', '小标题', '<br>', '梨<sub>12</sub>10', '梨1210'],
    ['上标异值', '小标题', '<br>', '梨<sup>37</sup>10', '梨3710'],
    ['不换行空格', '小标题', '&nbsp;', '<sup>12</sup><em>梨</em>10', '梨10'],
    ['零宽空行', '大标题', '\u200b', '<sup>12</sup><strong>梨</strong>10', '梨10'],
  ]) {
    it(device + name + '切' + level + '后直接从面板单撤，撤样式再改仍只动原处', async () => {
      const suggestion = { ...pear, evidence }
      const body = await open(['导语', gap, line], [suggestion], mobile)
      const original = body.innerHTML
      await click('改正')
      const corrected = body.innerHTML
      expect(body.lastElementChild!.innerHTML).toBe(line.replace(/10$/, '12'))
      changeLevel(body.children[0], level, '手写导语')
      expect(body.children.length).toBe(2)
      expect(body.firstElementChild!.tagName).toBe(level === '大标题' ? 'H2' : 'H3')
      // 仍在标题编辑态，由面板校对动作主动收口。
      expect(body.firstElementChild!.getAttribute('contenteditable')).toBe('true')
      await click('撤销')
      expect(body.querySelector('.ed-inline-editing')).toBeNull()
      expect(body.lastElementChild!.innerHTML).toBe(line)
      expect(ctl.articleSession()!.input.textFixes).toEqual([])
      undoEdit()
      expect(body.innerHTML).toBe(original.replace('导语', '手写导语'))
      expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
      expect(ctl.store.get().site?.bodyEdited).toBe(true)
      await click('改正')
      expect(body.innerHTML).toBe(corrected.replace('导语', '手写导语'))
      expect(ctl.articleSession()!.result.appliedTextFixes).toEqual([suggestion])
      undoEdit()
      expect(body.innerHTML).toBe(corrected)
      expect(ctl.store.get().site?.bodyEdited).toBe(false)
      await click('撤销')
      expect(body.innerHTML).toBe(original)
      expect(toast).not.toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
      expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
    })
  }

  it(device + '前后空行一起收起后才改正，撤标题不能把原上标当成梨的数量', async () => {
    const fix = { ...pear, evidence: '梨10' }
    const body = await open(['开头', '<br>', '导语', '<br>', '<sup>10</sup><em>梨</em>10'], [fix], mobile)
    const original = body.innerHTML
    const corrected = original.replace('</em>10', '</em>12')
    changeLevel(body.children[2], '小标题', '新导语')
    expect(body.querySelectorAll('br').length).toBe(0)
    await click('改正')
    expect(body.lastElementChild!.innerHTML).toBe('<sup>10</sup><em>梨</em>12')
    undoEdit()
    expect(body.innerHTML).toBe(corrected.replace('导语', '新导语'))
    expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(true)
    await click('撤销')
    expect(body.innerHTML).toBe(original.replace('导语', '新导语'))
    undoEdit()
    expect(body.innerHTML).toBe(original)
    expect(ctl.articleSession()!.input.textFixes).toEqual([])
  })

  it(device + '全改后输入并转标题，单撤数量再按 Cmd+Z 保留另一处改正及后补', async () => {
    const body = await open(['开头', '<br>', '导语', '梨<sup>12</sup>10', '甲稿错字'], [pear, typo], mobile)
    const original = body.innerHTML
    await click('全部改正')
    expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([true, true])
    edit(body.lastElementChild!, '甲稿正字后补')
    changeLevel(body.children[2], '小标题', '新导语')
    expect(body.querySelector('br')).toBeNull()
    await click('撤销')
    expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([false, true])
    expect(fireEvent.keyDown(document.body, { key: 'z', metaKey: true })).toBe(false)
    const partial = original.replace('错字', '正字后补')
    expect(body.innerHTML).toBe(partial.replace('导语', '新导语'))
    undoEdit()
    expect(body.innerHTML).toBe(partial)
    await click('撤销')
    expect(body.innerHTML).toBe(original.replace('错字', '错字后补'))
    undoEdit()
    expect(body.innerHTML).toBe(original)
    expect(ctl.store.get().site?.bodyEdited).toBe(false)
  })
}

for (const exit of ['失焦', '切段', 'Escape', '焦点转入格式条', '连续转正文']) {
  it(exit + '时文字和标题各撤一步，不留重复记录或错位数量', async () => {
    const body = await open(['导语', '<br>', '梨<sup>12</sup>10', '尾段'], [pear])
    const original = body.innerHTML
    await click('改正')
    const p = body.firstElementChild!
    const focus = (event: MouseEvent) => {
      const button = (event.target as Element).closest('button')
      if (!button?.closest('.ed-inline-bubble')) return
      button.focus()
      window.getSelection()!.removeAllRanges()
    }
    const pending = exit === '焦点转入格式条' || exit === '连续转正文'
    if (!pending) {
      fireEvent.click(p)
      p.textContent = '新导语'
      fireEvent.input(p)
      if (exit === '失焦') fireEvent.focusOut(p)
      else if (exit === '切段') fireEvent.click(body.lastElementChild!)
      else fireEvent.keyDown(p, { key: 'Escape' })
      expect(p.hasAttribute('contenteditable')).toBe(false)
    }
    if (exit === '焦点转入格式条') document.addEventListener('mousedown', focus, true)
    try {
      changeLevel(p, '大标题', pending ? '新导语' : undefined)
    } finally {
      document.removeEventListener('mousedown', focus, true)
    }
    expect(body.querySelector('h2')!.textContent).toBe('新导语')
    if (exit === '连续转正文') {
      changeLevel(body.children[0], '正文', '再写')
      expect(body.firstElementChild!.tagName).toBe('P')
      expect(body.firstElementChild!.textContent).toBe('再写')
    }
    await click('撤销')
    const current = body.innerHTML
    for (const keys of [{ key: 'z', shiftKey: true, ctrlKey: true }, { key: 'y', ctrlKey: true }]) {
      expect(fireEvent.keyDown(document.body, keys)).toBe(true)
      expect(body.innerHTML).toBe(current)
    }
    if (exit === '连续转正文') {
      undoEdit()
      expect(body.querySelector('h2')!.textContent).toBe('再写')
      undoEdit()
      expect(body.querySelector('h2')!.textContent).toBe('新导语')
    }
    undoEdit()
    expect(body.innerHTML).toBe(original.replace('导语', '新导语'))
    undoEdit()
    expect(body.innerHTML).toBe(original)
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
  })
}

it('正在编辑校对段本身时转标题，撤回样式后仍能安全单撤和再改', async () => {
  const body = await open(['甲稿错字', '<br>', '另一段正字'])
  const original = body.innerHTML
  await click('改正')
  changeLevel(body.firstElementChild!, '小标题', '甲稿正字后补')
  fireEvent.focusOut(body.querySelector('h3')!)
  undoEdit()
  expect(body.innerHTML).toBe(original.replace('甲稿错字', '甲稿正字后补'))
  await click('撤销')
  expect(body.innerHTML).toBe(original.replace('甲稿错字', '甲稿错字后补'))
  await click('改正')
  expect(body.innerHTML).toBe(original.replace('甲稿错字', '甲稿正字后补'))
  undoEdit()
  expect(body.innerHTML).toBe(original.replace('甲稿错字', '甲稿正字'))
  expect(ctl.store.get().site?.bodyEdited).toBe(false)
})

it('只换标签不多记输入，行内撤销及重做快捷键仍交给当前编辑区', async () => {
  const body = await open(['导语', '<br>', '梨<sup>12</sup>10'], [pear])
  const original = body.innerHTML
  await click('改正')
  changeLevel(body.children[0], '小标题')
  const title = body.querySelector('h3')!
  for (const keys of [
    { key: 'z', ctrlKey: true }, { key: 'z', shiftKey: true, metaKey: true }, { key: 'y', ctrlKey: true },
  ]) expect(fireEvent.keyDown(title, keys)).toBe(true)
  expect(body.firstElementChild === title).toBe(true)
  await click('撤销')
  undoEdit()
  expect(body.innerHTML).toBe(original)
  expect(ctl.store.get().site?.bodyEdited).toBe(false)
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
})

it('前段选区加上标直接转小标题，整页撤销依次还原标签和行内样式，数量保持单撤结果', async () => {
  const body = await open(['导语', '<br>', '梨<sup>12</sup>10'], [pear])
  const original = body.innerHTML
  await click('改正')
  const p = body.firstElementChild!
  changeLevel(p, '上标')
  expect(p.innerHTML).toBe('<sup>导语</sup>')
  changeLevel(p, '小标题')
  expect(body.querySelector('h3')!.innerHTML).toBe('<sup>导语</sup>')
  await click('撤销')
  undoEdit()
  expect(body.innerHTML).toBe(original.replace('导语', '<sup>导语</sup>'))
  undoEdit()
  expect(body.innerHTML).toBe(original)
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
})

// 在同一个活动段落中输入并选择文字，点击编辑器实际的上标或下标按钮。
function typeAndMark(p: Element, offset: number, input: string, marked: string, label = '上标', text = p.firstChild as Text) {
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  text.insertData(offset, input)
  fireEvent.input(p, { inputType: 'insertText', data: input })
  const range = document.createRange()
  const at = offset + input.indexOf(marked)
  range.setStart(text, at)
  range.setEnd(text, at + marked.length)
  const selection = window.getSelection()!
  const proto = window.Range.prototype
  const rect = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect')
  if (!rect) Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true, value: () => new window.DOMRect(30, 80, 40, 20),
  })
  selection.removeAllRanges()
  selection.addRange(range)
  try {
    fireEvent(document, new Event('selectionchange'))
    const button = screen.getByRole('button', { name: label })
    fireEvent.mouseDown(button)
    fireEvent.click(button)
  } finally {
    selection.removeAllRanges()
    if (!rect) Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}

const pearAmount = { wrong: '10', correct: '12', evidence: '梨10' }

it('手动稿句首插入相同数量再给注加上标，单撤不改手写的首处', async () => {
  const body = await open('梨10', [pearAmount])
  await click('改正')
  const corrected = body.innerHTML
  const p = body.firstElementChild!
  expect(p.textContent).toBe('梨12')
  typeAndMark(p, 0, '梨12注，', '注')
  expect(p.innerHTML).toBe('梨12<sup>注</sup>，梨12')
  await click('撤销')
  expect(p.innerHTML).toBe('梨12<sup>注</sup>，梨12')
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(true)
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
  undoEdit()
  expect(body.innerHTML).toBe(corrected)
  await click('撤销')
  expect(body.textContent).toBe('梨10')
})

it('手动稿手写延长为 120 后，单撤不能把新数量变成 100', async () => {
  const body = await open('梨10', [pearAmount])
  await click('改正')
  edit(body.firstElementChild!, '梨120')
  await click('撤销')
  expect(body.textContent).toBe('梨120')
  expect(ctl.articleSession()!.input.textFixes).toEqual([pearAmount])
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(true)
  undoEdit()
  expect(body.textContent).toBe('梨12')
  await click('撤销')
  expect(body.textContent).toBe('梨10')
})

async function expectBlocked(p: Element, done = true) {
  const before = p.innerHTML
  const session = ctl.articleSession()
  toast.mockClear()
  await click(done ? '撤销' : '改正')
  expect(p.innerHTML).toBe(before)
  expect(ctl.articleSession() === session).toBe(true)
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(done)
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
}

for (const mobile of [false, true]) {
  const device = mobile ? '手机' : '桌面'
  for (const done of [false, true]) {
    const operation = done ? '单撤' : '改正'
    const amount = done ? '梨12' : '梨10'

    it(device + operation + '前同段重复的原句被下标拆开，不能借用首处', async () => {
      const body = await open('梨10', [pearAmount], mobile)
      if (done) await click('改正')
      const p = body.firstElementChild!
      typeAndMark(p, amount.length, '，' + amount, '1', '下标')
      expect(p.innerHTML).toBe(amount + '，梨<sub>1</sub>' + amount.slice(-1))
      await expectBlocked(p, done)
      undoEdit()
      expect(body.textContent).toBe(amount)
      await click(done ? '撤销' : '改正')
      expect(body.textContent).toBe(done ? '梨10' : '梨12')
    })

    it(device + operation + '前原段带链接，句首手写同文再分段不能改到手写处', async () => {
      const body = await open('梨10<a href="#note">原注</a>', [pearAmount], mobile)
      if (done) await click('改正')
      const p = body.firstElementChild!
      const link = p.querySelector('a')
      typeAndMark(p, 0, amount + '注，', '注')
      expect(p.innerHTML).toBe(amount + '<sup>注</sup>，' + amount + '<a href="#note">原注</a>')
      await expectBlocked(p, done)
      expect(p.querySelector('a') === link).toBe(true)
      undoEdit()
      expect(body.firstElementChild!.innerHTML).toBe(amount + '<a href="#note">原注</a>')
    })

    for (const change of ['上标重复', '数值延长']) {
      it(device + operation + '前有' + change + '的中间快照，不能污染后续 Ctrl+Z', async () => {
        const body = await open(['梨10', '旁段'], [pearAmount], mobile)
        if (done) await click('改正')
        const p = body.firstElementChild!
        if (change === '上标重复') {
          typeAndMark(p, 0, amount + '注，', '注')
          fireEvent.focusOut(p)
        } else edit(p, amount + '0')
        const ambiguous = body.innerHTML
        edit(p, amount + '后补')
        await expectBlocked(p, done)
        undoEdit()
        expect(body.innerHTML).toBe(ambiguous)
        undoEdit()
        expect(paragraphs(body)).toEqual([amount, '旁段'])
        await click(done ? '撤销' : '改正')
        expect(paragraphs(body)).toEqual([done ? '梨10' : '梨12', '旁段'])
        expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
      })
    }
  }

  it(device + '保留原链接内的同文和旁段手写，单撤、再改和整页撤销仍只对准原处', async () => {
    const linkHtml = '<a href="#note">梨12</a>'
    const body = await open(['梨10' + linkHtml, '旁段'], [pearAmount], mobile)
    await click('改正')
    const corrected = body.innerHTML
    const p = body.firstElementChild!
    const link = p.querySelector('a')
    fireEvent.click(p)
    p.append('后补')
    fireEvent.input(p)
    fireEvent.focusOut(p)
    edit(body.children[1], '梨12')
    await click('撤销')
    expect(p.innerHTML).toBe('梨10' + linkHtml + '后补')
    expect(p.querySelector('a') === link).toBe(true)
    expect(body.children[1].textContent).toBe('梨12')
    undoEdit()
    expect(body.firstElementChild!.innerHTML).toBe('梨10' + linkHtml + '后补')
    expect(body.children[1].textContent).toBe('旁段')
    await click('改正')
    expect(body.firstElementChild!.innerHTML).toBe('梨12' + linkHtml + '后补')
    undoEdit()
    expect(body.innerHTML).toBe(corrected)
    expect(ctl.store.get().site?.bodyEdited).toBe(false)
  })

  it(device + '一处手写同文有歧义时全改不写入其他段，独立建议仍可改', async () => {
    const body = await open(['甲稿错字', '梨10'], [typo, pearAmount], mobile)
    const p = body.children[1]
    typeAndMark(p, 0, '梨10注，', '注')
    fireEvent.focusOut(p)
    const before = body.innerHTML
    await click('全部改正')
    expect(body.innerHTML).toBe(before)
    expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([false, false])
    expect(ctl.articleSession()!.input.textFixes ?? []).toEqual([])
    await click('改正')
    expect(body.innerHTML).toBe(before.replace('错字', '正字'))
    undoEdit()
    expect(paragraphs(body)).toEqual(['甲稿正字', '梨10'])
    await click('撤销')
    expect(paragraphs(body)).toEqual(['甲稿错字', '梨10'])
  })
}

for (const suffix of ['０', '.5', '．５', ',000']) {
  it('手写的数量延长为 12' + suffix + ' 时单撤保留完整数值', async () => {
    const body = await open('梨10', [pearAmount])
    await click('改正')
    const p = body.firstElementChild!
    fireEvent.click(p)
    const text = p.firstChild as Text
    text.appendData(suffix)
    fireEvent.input(p)
    await expectBlocked(p)
    expect(p.firstChild === text).toBe(true)
    undoEdit()
    expect(body.textContent).toBe('梨12')
  })
}

for (const [name, start, addition] of [
  ['链接前补数字', true, '8'],
  ['链接后补数字', false, '0'],
  ['链接后加小数', false, '.5'],
] as const) {
  it(name + '不能沿用未变的链接节点单撤，撤回手改后仍可单撤', async () => {
    const body = await open('梨<a href="#amount">10</a>', [pearAmount])
    await click('改正')
    const p = body.firstElementChild!
    const link = p.querySelector('a')!
    expect(link.textContent).toBe('12')
    fireEvent.click(p)
    if (start) (p.firstChild as Text).appendData(addition)
    else p.append(addition)
    fireEvent.input(p)
    await expectBlocked(p)
    expect(p.querySelector('a') === link).toBe(true)
    undoEdit()
    await click('撤销')
    expect(body.firstElementChild!.innerHTML).toBe('梨<a href="#amount">10</a>')
  })
}

it('上标拆开手写延长的数字也不能撤成另一数值', async () => {
  const body = await open('梨10', [pearAmount])
  await click('改正')
  const p = body.firstElementChild!
  typeAndMark(p, 3, '0吨', '0')
  expect(p.innerHTML).toBe('梨12<sup>0</sup>吨')
  await expectBlocked(p)
  undoEdit()
  expect(body.textContent).toBe('梨12')
})

it('仅追加文字和上标注释仍可单撤，整页撤销不带回已撤的数字', async () => {
  const body = await open('梨10', [pearAmount])
  await click('改正')
  const p = body.firstElementChild!
  typeAndMark(p, 3, '注，另有12箱', '注')
  await click('撤销')
  expect(p.innerHTML).toBe('梨10<sup>注</sup>，另有12箱')
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(false)
  undoEdit()
  expect(body.textContent).toBe('梨10')
  expect(engine.captureSnapshot().closure_state.article_copy).toBe('<p>梨10</p>')
})

function changeOriginalAmount(p: Element) {
  const tail = p.lastChild as Text
  tail.replaceData(tail.length - 1, 1, '3')
  fireEvent.input(p, { inputType: 'insertText', data: '3' })
}

it('手动稿同次插入上标同文再改原数，唯一剩下的手写同文不能单撤', async () => {
  const body = await open('梨10', [pearAmount])
  await click('改正')
  const p = body.firstElementChild!
  typeAndMark(p, 0, '梨12注，', '注')
  changeOriginalAmount(p)
  expect(p.innerHTML).toBe('梨12<sup>注</sup>，梨13')
  await expectBlocked(p)
  undoEdit()
  expect(body.textContent).toBe('梨12')
  await click('撤销')
  expect(body.textContent).toBe('梨10')
})

for (const done of [false, true]) {
  const operation = done ? '单撤' : '改正'
  const amount = done ? '梨12' : '梨10'
  for (const mode of ['单次替换', '分次输入', '中间快照', '跨次编辑']) {
    it('手动稿' + mode + '使原数失效，' + operation + '不能认领句首唯一同文', async () => {
      const body = await open(['梨10', '另一段'], [pearAmount])
      if (done) await click('改正')
      const p = body.firstElementChild!
      if (mode === '中间快照' || mode === '跨次编辑') {
        typeAndMark(p, 0, amount + '注，', '注')
        if (mode === '跨次编辑') {
          fireEvent.focusOut(p)
          fireEvent.click(p)
        }
        changeOriginalAmount(p)
        expect(p.innerHTML).toBe(amount + '<sup>注</sup>，梨13')
      } else {
        fireEvent.click(p)
        const text = p.firstChild as Text
        if (mode === '单次替换') {
          text.replaceData(0, text.length, amount + '注，梨13')
          fireEvent.input(p, { inputType: 'insertReplacementText', data: text.data })
        } else {
          text.insertData(0, amount + '注，')
          fireEvent.input(p, { inputType: 'insertText', data: amount + '注，' })
          changeOriginalAmount(p)
        }
        expect(p.textContent).toBe(amount + '注，梨13')
      }
      const shifted = p.innerHTML
      if (mode === '中间快照') {
        fireEvent.focusOut(p)
        edit(p, amount + '后补')
      }
      await expectBlocked(p, done)
      undoEdit()
      if (mode === '中间快照' || mode === '跨次编辑') {
        expect(body.firstElementChild!.innerHTML).toBe(mode === '中间快照' ? shifted : amount + '<sup>注</sup>，' + amount)
        undoEdit()
      }
      expect(paragraphs(body)).toEqual([amount, '另一段'])
      await click(done ? '撤销' : '改正')
      expect(paragraphs(body)).toEqual([done ? '梨10' : '梨12', '另一段'])
      expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
    })
  }
}

it('手动稿从末尾追加注和另一数值，外观相同但原处未动仍可单撤', async () => {
  const body = await open(['梨10', '旁段'], [pearAmount])
  await click('改正')
  const p = body.firstElementChild!
  typeAndMark(p, 3, '注，梨13', '注')
  expect(p.innerHTML).toBe('梨12<sup>注</sup>，梨13')
  fireEvent.focusOut(p)
  edit(body.children[1], '梨12')
  await click('撤销')
  expect(p.innerHTML).toBe('梨10<sup>注</sup>，梨13')
  undoEdit()
  expect(paragraphs(body)).toEqual(['梨10注，梨13', '旁段'])
  await click('改正')
  expect(body.firstElementChild!.innerHTML).toBe('梨12<sup>注</sup>，梨13')
  undoEdit()
  expect(paragraphs(body)).toEqual(['梨12', '旁段'])
})

it('文字范围缺少端点接口时仍能打开稿件，手改后不能猜位置写入', async () => {
  const makeRange = document.createRange.bind(document)
  const range = vi.spyOn(document, 'createRange').mockImplementation(() =>
    Object.defineProperty(makeRange(), 'setStart', { value: undefined }))
  let body: HTMLElement
  try {
    body = await open('甲稿错字')
  } finally {
    range.mockRestore()
  }
  expect(body.textContent).toBe('甲稿错字')
  edit(body.firstElementChild!, '甲稿错字后补')
  await click('改正')
  expect(body.textContent).toBe('甲稿错字后补')
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
})

// 选区跨入加粗段。上标拆出手写尾段后，原价节点被整段选删，strong 仍只有一个子节点。
const salePrice = '售价：含税<strong>梨10元</strong>'
const saleFix = { ...pearAmount, evidence: '梨10元' }

function removeSalePrice(p: Element, amount: string) {
  const strong = p.querySelector('strong')!
  const original = strong.firstChild as Text
  const hand = amount + '是旧价，现价梨13元'
  typeAndMark(p, original.length, '1，' + hand, '1', '上标', original)
  expect(strong.innerHTML).toBe(amount + '<sup>1</sup>，' + hand)
  const selection = window.getSelection()!
  const range = document.createRange()
  range.setStart(p.firstChild!, 3)
  range.setEnd(strong.lastChild!, 1)
  selection.removeAllRanges()
  selection.addRange(range)
  expect(range.toString()).toBe('含税' + amount + '1，')
  const input = { inputType: 'deleteContentBackward' }
  fireEvent(p, new window.InputEvent('beforeinput', { ...input, bubbles: true, cancelable: true }))
  range.deleteContents()
  fireEvent.input(p, input)
  selection.removeAllRanges()
  expect(p.contains(original)).toBe(false)
  expect(strong.childNodes.length).toBe(1)
  expect(p.innerHTML).toBe('售价：<strong>' + hand + '</strong>')
}

for (const mobile of [false, true]) {
  for (const action of ['改正', '全部改正', '撤销']) {
    for (const restore of [false, true]) {
      it((mobile ? '手机' : '桌面') + '手动稿选删加粗原价后' + (restore ? '撤尾再' : '直接') + action + '不写手填价', async () => {
        const body = await open([salePrice, '甲稿错字'], [saleFix, typo], mobile)
        const done = action === '撤销'
        if (done) await click('改正')
        const before = body.innerHTML
        removeSalePrice(body.firstElementChild!, done ? '梨12元' : '梨10元')
        const hand = body.firstElementChild!.innerHTML
        if (restore) {
          fireEvent.focusOut(body.firstElementChild!)
          const tail = body.querySelectorAll('p')[1]
          fireEvent.click(tail)
          const text = tail.firstChild as Text
          text.appendData('暂记')
          fireEvent.input(tail, { inputType: 'insertText', data: '暂记' })
          fireEvent.focusOut(tail)
          undoEdit()
          expect(body.firstElementChild!.innerHTML).toBe(hand)
        }
        const session = ctl.articleSession()
        toast.mockClear()
        await click(action)
        expect(body.firstElementChild!.innerHTML).toBe(hand)
        expect(body.querySelectorAll('p')[1].textContent).toBe('甲稿错字')
        expect(ctl.articleSession() === session).toBe(true)
        expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([done, false])
        expect(ctl.articleSession()!.input.textFixes ?? []).toEqual(done ? [saleFix] : [])
        expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
        undoEdit()
        expect(body.innerHTML).toBe(before)
        expect(ctl.store.get().site?.bodyEdited).toBe(false)
        await click(action)
        expect(body.querySelector('strong')!.textContent).toBe(done ? '梨10元' : '梨12元')
        expect(body.querySelectorAll('p')[1].textContent).toBe(action === '全部改正' ? '甲稿正字' : '甲稿错字')
      })
    }
  }
}

it('手动稿纯文本中选删原节点也不能由同段末尾手写文字接替', async () => {
  const body = await open('梨10元', [saleFix])
  const p = body.firstElementChild!
  const original = p.firstChild
  typeAndMark(p, 4, '1，梨10元是旧价，现价梨13元', '1')
  const range = document.createRange()
  range.setStart(p, 0)
  range.setEnd(p.lastChild!, 1)
  range.deleteContents()
  fireEvent.input(p, { inputType: 'deleteContentBackward' })
  expect(p.contains(original)).toBe(false)
  expect(p.textContent).toBe('梨10元是旧价，现价梨13元')
  await expectBlocked(p, false)
  undoEdit()
  expect(body.textContent).toBe('梨10元')
})

it('手动稿只拆分原价后补的上标，单撤、整页恢复和再改都保留手写尾句', async () => {
  const body = await open([salePrice, '旁段'], [saleFix])
  const original = body.innerHTML
  await click('改正')
  const p = body.firstElementChild!
  const text = p.querySelector('strong')!.firstChild as Text
  typeAndMark(p, text.length, '1，现价梨13元', '1', '上标', text)
  expect(text.parentNode === p.querySelector('strong')).toBe(true)
  fireEvent.focusOut(p)
  edit(body.querySelectorAll('p')[1], '暂改')
  await click('撤销')
  expect(text.data).toBe('梨10元')
  undoEdit()
  expect(body.querySelector('strong')!.innerHTML).toBe('梨10元<sup>1</sup>，现价梨13元')
  await click('改正')
  expect(body.querySelector('strong')!.innerHTML).toBe('梨12元<sup>1</sup>，现价梨13元')
  undoEdit()
  expect(body.innerHTML).toBe(original.replace('梨10元', '梨12元'))
})

for (const changed of [false, true]) {
  it('手动稿整段换序后' + (changed ? '手写旧价仍失效' : '原价仍可单撤并按历史还原'), async () => {
    const body = await open([salePrice, '旁段'], [saleFix])
    const original = body.innerHTML
    await click('改正')
    const p = body.firstElementChild!
    const tail = body.querySelectorAll('p')[1]
    if (changed) removeSalePrice(p, '梨12元')
    else {
      fireEvent.click(tail)
      const text = tail.firstChild as Text
      text.appendData('暂记')
      fireEvent.input(tail, { inputType: 'insertText', data: '暂记' })
    }
    tail.after(p)
    fireEvent.focusOut(changed ? p : tail)
    await click('撤销')
    expect(p.querySelector('strong')!.textContent).toBe(changed ? '梨12元是旧价，现价梨13元' : '梨10元')
    expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(changed)
    undoEdit()
    expect(body.innerHTML).toBe(changed ? original.replace('梨10元', '梨12元') : original)
  })
}

// 按键删改原价后，校对只能操作仍在原位的原始金额。
for (const action of ['改正', '全部改正', '撤销']) {
  for (const mode of priceEdits) {
    it('手动原价' + mode + '后' + action + '只处理原来的数字', async () => {
      const body = await open([salePrice, '甲稿错字'], [saleFix, typo])
      const done = action === '撤销'
      if (done) await click('改正')
      const before = body.innerHTML
      editPrice(body.firstElementChild!, mode)
      const original = done ? '梨12元' : '梨10元'
      const corrected = done ? '梨10元' : '梨12元'
      const valid = mode === '只追加' || mode.endsWith('撤回删除')
      const session = ctl.articleSession()
      await click(action)
      expect(body.querySelector('strong')!.textContent).toBe((valid ? corrected : original) + extraPrice)
      expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([valid ? !done : done, valid && action === '全部改正'])
      if (!valid) {
        expect(ctl.articleSession() === session).toBe(true)
        expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
      }
      undoEdit()
      if (!valid) {
        expect(body.innerHTML).toBe(before)
        await click(action)
      }
      expect(body.querySelector('strong')!.textContent).toBe(corrected)
      expect(ctl.store.get().site?.bodyEdited).toBe(false)
      expect(engine.captureSnapshot().closure_state.article_copy.includes(corrected)).toBe(true)
    })
  }
}

// 同文输入不能被下一步整页撤销重新绑定。
for (const action of ['改正', '全部改正', '撤销']) {
  for (const visit of priceVisits) {
    it('手动原价' + visit + '，撤回下一步再' + action, async () => {
      const body = await open([salePrice, '甲稿错字'], [saleFix, typo])
      const done = action === '撤销'
      if (done) await click('改正')
      const before = body.innerHTML
      const { valid, first, suffix } = revisitPrice(body, visit, () => {
        changeLevel(body.firstElementChild!, '小标题')
        fireEvent.focusOut(body.firstElementChild!)
      })
      expect(body.innerHTML).toBe(before.replace('元</strong>', '元' + suffix + '</strong>'))
      const original = done ? '梨12元' : '梨10元'
      const corrected = done ? '梨10元' : '梨12元'
      const expected = (valid ? corrected : original) + suffix
      await click(action)
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([valid ? !done : done, valid && action === '全部改正'])
      if (!valid) {
        expect(body.children[1].textContent).toBe('甲稿错字')
        expect(toast).toHaveBeenCalledWith(expect.stringContaining('保留'), 'warning')
      }
      if (!first) undoEdit()
      expect(body.querySelector('strong')!.textContent).toBe(valid ? corrected : original)
      expect(ctl.store.get().site?.bodyEdited).toBe(false)
      expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
      if (!valid && !first) {
        expect(body.innerHTML).toBe(before)
        await click(action)
      }
      expect(engine.captureSnapshot().closure_state.article_copy.includes(first ? original : corrected)).toBe(true)
    })
  }
}

// 直接键入替换选区与撤销，只能恢复该次输入前仍有效的校对项。
for (const action of ['改正', '全部改正', '撤销']) {
  for (const path of inputPaths) {
    it('手动原价' + path + '，整撤旁段后' + action, async () => {
      const body = await open([salePrice, '甲稿错字'], [saleFix, typo])
      const done = action === '撤销'
      if (done) await click('改正')
      const { valid, suffix } = undoReplacement(body, path)
      const result = valid !== done ? '梨12元' : '梨10元'
      const expected = result + suffix
      await click(action)
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([valid !== done, valid && action === '全部改正'])
      if (suffix) undoEdit()
      expect(body.querySelector('strong')!.textContent).toBe(result)
      expect(engine.captureSnapshot().closure_state.article_copy.includes(result)).toBe(true)
      expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
    })
  }
}

for (const line of ['甲稿错字，梨10元', '梨10元，甲稿错字', '甲稿错字，梨10', '10元，甲稿错字']) {
  for (const done of [false, true]) {
    it('同一文字节点重填价格，旁词仍能单独' + (done ? '撤销' : '改正') + line, async () => {
      const nearby = { ...typo, correct: '已订正' }
      const body = await open(['售价：含税<strong>' + line + '</strong>', '旁段'], [nearby, saleFix])
      if (done) await click('改正')
      undoReplacement(body, '重输后替换撤回')
      const changed = line.replace('错字', '已订正')
      const expected = changed + extraPrice
      if (done) {
        await click('撤销')
        expect(body.querySelector('strong')!.textContent).toBe(line + extraPrice)
      }
      await click('改正')
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      await click('改正')
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([true, false])
      await click('撤销')
      expect(body.querySelector('strong')!.textContent).toBe(line + extraPrice)
      await click('全部改正')
      expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([false, false])
      undoEdit()
      expect(body.querySelector('strong')!.textContent).toBe(line)
      await click('全部改正')
      expect(body.querySelector('strong')!.textContent).toBe(changed.replace('10', '12'))
    })
  }
}

it('同节点手填原价，另外两个词可以依次改正并逐步撤销', async () => {
  const body = await open(['售价：含税<strong>甲稿错字，梨10元，旧词</strong>', '旁段'],
    [typo, { wrong: '旧词', correct: '新词', evidence: '，旧词' }, saleFix])
  const p = body.firstElementChild!
  editPrice(p, '选删重输', true)
  fireEvent.focusOut(p)
  await click('改正')
  await click('改正')
  const expected = '甲稿正字，梨10元，新词'
  expect(body.querySelector('strong')!.textContent).toBe(expected)
  await click('改正')
  expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([true, true, false])
  await click('撤销')
  await click('撤销')
  expect(body.querySelector('strong')!.textContent).toBe('甲稿错字，梨10元，旧词')
})

it('同节点手填原价，金额两侧独立建议仍可全部改正', async () => {
  const body = await open(['售价：含税<strong>甲稿错字，梨10元，旧词</strong>', '旁段'],
    [{ ...typo, correct: '已订正' }, { wrong: '旧词', correct: '新词', evidence: '，旧词' }])
  const p = body.firstElementChild!
  editPrice(p, '选删重输', true)
  fireEvent.focusOut(p)
  await click('全部改正')
  const expected = '甲稿已订正，梨10元，新词'
  expect(body.querySelector('strong')!.textContent).toBe(expected)
  expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([true, true])
})

// 同一节点内金额的个数和次序都可能变化。只保护实际被手工重输的那一处。
const boxes = { wrong: '十', correct: '10', evidence: '十盒' }
const priceInWords = { ...saleFix, correct: '十二' }
const tailWord = { ...typo, evidence: '错字' }
const fewer = { wrong: '20', correct: '二十', evidence: '20盒' }
for (const [line, first, second, result] of [
  ['十盒梨10元', boxes, priceInWords, null],
  ['梨10元，十盒', priceInWords, boxes, null],
  ['十盒梨10元，瓜20元', priceInWords, boxes, null],
  ['十盒梨10元，错字', boxes, tailWord, '10盒梨10元，正字'],
  ['20盒梨10元，错字', fewer, tailWord, '二十盒梨10元，正字'],
  ['20盒梨10元，十盒', fewer, boxes, '二十盒梨10元，10盒'],
  ['十盒梨10元，瓜20元', boxes, { wrong: '20', correct: '25', evidence: '瓜20元' }, '10盒梨10元，瓜25元'],
  ['十盒梨10元，20盒', boxes, fewer, '10盒梨10元，二十盒'],
  ['十盒梨10元，三袋', boxes, { wrong: '三', correct: '3', evidence: '三袋' }, '10盒梨10元，3袋'],
  ['20盒梨10元，瓜30元', fewer, { wrong: '30', correct: '三十', evidence: '瓜30元' }, '二十盒梨10元，瓜三十元'],
  ['梨10元10元，错字', { wrong: '梨10元', correct: '梨', evidence: '梨10元' }, tailWord, null],
  ['梨10元10元，错字', { wrong: '10元，', correct: '，', evidence: '10元，' }, tailWord, '梨10元，正字'],
  ['十盒梨10元，错字', { ...boxes, correct: '两' }, tailWord, '两盒梨10元，正字'],
] as const) {
  it('重输后批改' + line + '，' + (result || '不得用另一处10代替原价'), async () => {
    const body = await open(['售价：含税<strong>' + line + '</strong>', '旁段'], [first, second])
    const p = body.firstElementChild!
    editPrice(p, '选删重输', true)
    fireEvent.focusOut(p)
    edit(body.children[1], '旁段后补')
    await click('全部改正')
    const expected = result ?? line
    expect(body.querySelector('strong')!.textContent).toBe(expected)
    expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([!!result, !!result])
    expect(body.children[1].textContent).toBe('旁段后补')
    undoEdit()
    expect(body.querySelector('strong')!.textContent).toBe(expected)
    expect(body.children[1].textContent).toBe('旁段')
    if (result) {
      await click('撤销')
      expect(body.querySelector('strong')!.textContent).toBe(line.replace(second.wrong, second.correct))
      await click('撤销')
      expect(body.querySelector('strong')!.textContent).toBe(line)
    } else {
      await click('全部改正')
      expect(body.querySelector('strong')!.textContent).toBe(expected)
    }
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
  })
}

for (const mode of ['只追加', '选删后撤回删除', '直接替换撤回', '选删重输'] as const) {
  it('十盒和10元同时改正，保留' + mode + '的原位状态', async () => {
    const line = '十盒梨10元'
    const body = await open(['售价：含税<strong>' + line + '</strong>'], [boxes, priceInWords])
    const p = body.firstElementChild!
    editPrice(p, '只追加')
    if (mode !== '只追加') {
      editPrice(p, mode, true)
      fireEvent.focusOut(p)
    }
    await click('全部改正')
    const valid = mode !== '选删重输'
    const expected = (valid ? '10盒梨十二元' : line) + extraPrice
    expect(body.querySelector('strong')!.textContent).toBe(expected)
    expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([valid, valid])
    undoEdit()
    expect(body.querySelector('strong')!.textContent).toBe(valid ? '10盒梨十二元' : line)
    if (!valid) await click('全部改正')
    expect(body.querySelector('strong')!.textContent).toBe('10盒梨十二元')
  })
}

for (const withHistory of [false, true]) {
  it('分改两侧后不认领手填价，' + (withHistory ? '撤掉旁段再逐项撤回' : '直接逐项撤回'), async () => {
    const line = '十盒梨10元，错字'
    const body = await open(['售价：含税<strong>' + line + '</strong>', '旁段'], [boxes, tailWord, priceInWords])
    const p = body.firstElementChild!
    editPrice(p, '选删重输', true)
    fireEvent.focusOut(p)
    if (withHistory) edit(body.children[1], '后补')
    await click('改正')
    await click('改正')
    const expected = '10盒梨10元，正字'
    expect(body.querySelector('strong')!.textContent).toBe(expected)
    if (withHistory) undoEdit()
    await click('改正')
    expect(body.querySelector('strong')!.textContent).toBe(expected)
    expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([true, true, false])
    await click('撤销')
    await click('撤销')
    expect(body.querySelector('strong')!.textContent).toBe(line)
    await click('全部改正')
    expect(body.querySelector('strong')!.textContent).toBe(line)
  })
}

// 先改数字使原本唯一的证据重复，删重仍须认原稿末笔，不能借用手输的第三笔。
const fourPrices = '10元，十元，10元，10元，错字'
const normalizePrice = { wrong: '十', correct: '10', evidence: '十元' }
const dropLastPrice = { wrong: '元，10元', correct: '元', evidence: '10元，10元' }
const thirdPrice = { wrong: '10', correct: '12', evidence: '十元，10元' }

for (const action of ['改正', '全部改正']) {
  for (const history of [false, true]) {
    it('合并末笔重复价，' + (history ? '整撤旁段后' : '直接') + action + '保留手填第三笔', async () => {
      const body = await open(['售价：<strong>' + fourPrices + '</strong>', '旁段'],
        [normalizePrice, dropLastPrice, thirdPrice, tailWord])
      const p = body.firstElementChild!
      editPrice(p, '选删重输', true, fourPrices.indexOf('十元，') + 3)
      fireEvent.focusOut(p)
      await click('改正')
      expect(body.querySelector('strong')!.textContent).toBe('10元，10元，10元，10元，错字')
      await click('改正')
      const expected = '10元，10元，10元，错字'
      expect(p.textContent!.includes(expected)).toBe(true)
      if (history) {
        edit(body.children[1], '后补')
        undoEdit()
        expect(body.children[1].textContent).toBe('旁段')
      }
      await click(action)
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([true, true, false, false])
      await click('撤销')
      expect(body.querySelector('strong')!.textContent).toBe('10元，十元，10元，错字')
      await click('撤销')
      expect(body.querySelector('strong')!.textContent).toBe(fourPrices)
      await click('全部改正')
      expect(body.querySelector('strong')!.textContent).toBe(fourPrices)
      expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
    })
  }
}

for (const history of [false, true]) {
  it('跨加粗边界的重复字，' + (history ? '整撤旁段后' : '直接') + '批改两轮并单撤', async () => {
    const body = await open(['每<strong>盒盒梨10元，错字</strong>', '旁段'],
      [{ wrong: '每盒盒', correct: '每盒', evidence: '每盒盒梨' }, tailWord])
    const p = body.firstElementChild!
    editPrice(p, '选删重输', true)
    fireEvent.focusOut(p)
    if (history) edit(body.children[1], '后补')
    for (let round = 0; round < 2; round++) {
      await click('全部改正')
      const expected = '盒梨10元，正字'
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([true, true])
      if (history && !round) undoEdit()
      expect(body.firstElementChild!.textContent).toBe('每' + expected)
      await click('撤销')
      expect(body.querySelector('strong')!.textContent).toBe('盒盒梨10元，正字')
      await click('撤销')
      expect(body.firstElementChild!.textContent).toBe('每盒盒梨10元，错字')
    }
  })
}

for (const mode of ['选删后撤回删除', '选删重输'] as const) {
  it('第三笔' + mode + '，逐项删重后授权仍跟随原位', async () => {
    const body = await open(['售价：<strong>' + fourPrices + '</strong>'],
      [normalizePrice, dropLastPrice, thirdPrice, tailWord])
    const p = body.firstElementChild!
    editPrice(p, mode, true, fourPrices.indexOf('十元，') + 3)
    fireEvent.focusOut(p)
    const valid = mode === '选删后撤回删除'
    for (let round = 0; round < 2; round++) {
      await click('改正')
      await click('改正')
      await click('全部改正')
      const expected = valid ? '10元，10元，12元，正字' : '10元，10元，10元，错字'
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      for (let i = 0; i < (valid ? 4 : 2); i++) await click('撤销')
      expect(body.querySelector('strong')!.textContent).toBe(fourPrices)
    }
  })
}

// 相邻的两条建议可能在同一位置一边补字、一边删字。撤掉右侧建议时，
// 刚手填的价格不能被重新出现的另一笔同价接管。
for (const reverse of [false, true]) {
  for (const first of ['恢复原价', '撤回补字', '未手填']) {
    it('同位置增删时不混淆手填价与原价，' + first + '，补字在前=' + reverse, async () => {
      const line = '梨原价10元，现价12元'
      const drop = { wrong: '原价10元，现价', correct: '现价', evidence: line }
      const add = { wrong: '梨', correct: '梨10元，', evidence: line }
      const fixes = reverse ? [add, drop] : [drop, add]
      const body = await open('<strong>' + line + '</strong>', fixes)
      await click('全部改正')
      const changed = '梨10元，现价12元'
      expect(body.textContent).toBe(changed)
      if (first !== '未手填') {
        const p = body.firstElementChild!
        editPrice(p, '选删重输', true)
        fireEvent.focusOut(p)
      }
      const revoke = async (fix: typeof drop) => {
        await act(async () => { ctl.ftCheckActions()!.undo(fixes.indexOf(fix)) })
        await waitFor(() => expect(ctl.store.get().ftCheck?.busy).toBe(false))
      }
      if (first === '撤回补字') {
        await revoke(add)
        expect(body.textContent).toBe(changed)
        expect(ctl.store.get().ftCheck!.fixes.map(f => f.done)).toEqual([true, true])
        return
      }
      await revoke(drop)
      const both = '梨10元，原价10元，现价12元'
      expect(body.textContent).toBe(both)
      await revoke(add)
      expect(body.textContent).toBe(first === '未手填' ? line : both)
      expect(ctl.store.get().ftCheck!.fixes[fixes.indexOf(add)].done).toBe(first !== '未手填')
    })
  }

  it('同位置增删跨加粗边界时保留手填价格，补字在前=' + reverse, async () => {
    const add = { wrong: '每', correct: '每一', evidence: '每盒梨' }
    const replace = { wrong: '盒梨', correct: '箱梨', evidence: '每盒梨' }
    const body = await open('每<strong>盒梨10元</strong>', reverse ? [add, replace] : [replace, add])
    const p = body.firstElementChild!
    editPrice(p, '选删重输', true)
    fireEvent.focusOut(p)
    await click('全部改正')
    expect(body.textContent).toBe('每一箱梨10元')
    expect(body.querySelector('strong')!.textContent).toBe('箱梨10元')
    await click('撤销')
    expect(body.textContent).toBe(reverse ? '每箱梨10元' : '每一盒梨10元')
    await click('撤销')
    expect(body.textContent).toBe('每盒梨10元')
  })
}

function expectProofPrice(body: Element, text: string, done: boolean) {
  const preview = document.createElement('div')
  preview.innerHTML = engine.captureSnapshot().closure_state.article_copy
  expect([body.textContent, preview.textContent]).toEqual([text, text])
  expect(ctl.store.get().ftCheck!.fixes.every(fix => fix.done === done)).toBe(true)
}

for (const reverse of [false, true]) {
  for (const [label, addition, hand, allowed] of [
    ['补在数字前', '1', true, false],
    ['补全角数字', '２', true, false],
    ['补小数点', '1.', true, false],
    ['补单位和文字', '每斤', true, true],
    ['未手动重输', '1', false, true],
  ] as const) {
    it('跨标签金额不与手填价拼接，' + label + '，逆序=' + reverse, async () => {
      const add = { wrong: '原价', correct: '原价' + addition, evidence: '原价为10元' }
      const drop = { wrong: '为10元', correct: '10元', evidence: '原价为10元' }
      const body = await open('原价<strong>为10元</strong>', reverse ? [add, drop] : [drop, add])
      if (hand) {
        const p = body.firstElementChild!
        editPrice(p, '选删重输', true)
        fireEvent.focusOut(p)
      }
      await click('全部改正')
      expectProofPrice(body, allowed ? '原价' + addition + '10元' : '原价为10元', allowed)
    })
  }
}

for (const [before, after] of [['原价2', '原价'], ['原价1.', '原价'], ['元2', '元'], ['2元', '元']]) {
  it('跨标签金额相邻节点单撤不拼接，' + before, async () => {
    const suffix = before.endsWith('元') || before.startsWith('元')
    const html = suffix ? '<strong>梨10</strong>' + before : before + '<strong>10元</strong>'
    const evidence = suffix ? '梨10' + before : before + '10元'
    const body = await open(html, [{ wrong: before, correct: after, evidence }])
    await click('改正')
    const p = body.firstElementChild!
    editPrice(p, '选删重输', true)
    fireEvent.focusOut(p)
    await click('撤销')
    expectProofPrice(body, suffix ? (before === '元2' ? '梨10元2' : '梨10元') : '原价10元', before !== '元2')
  })
}

it('跨标签金额先重输再改尾，撤尾前后不能单撤把原价拼回手填价', async () => {
  const body = await open(['原价2<strong>10元</strong>', '尾段'], [
    { wrong: '原价2', correct: '原价', evidence: '原价210元' },
  ])
  await click('改正')
  const p = body.firstElementChild!
  editPrice(p, '选删重输', true)
  fireEvent.focusOut(p)
  edit(body.lastElementChild!, '改尾')
  await click('撤销')
  expect(body.firstElementChild!.textContent).toBe('原价10元')
  undoEdit()
  expect(body.lastElementChild!.textContent).toBe('尾段')
  await click('撤销')
  expect(body.firstElementChild!.textContent).toBe('原价10元')
  expect(ctl.store.get().ftCheck!.fixes[0].done).toBe(true)
})

for (const separator of ['<br>', '<span><br></span>', '<em></em><br><em></em>', '']) {
  for (const singleUndo of [false, true]) {
    it('编号与价格的换行边界，' + (separator || '紧邻') + '，单撤=' + singleUndo, async () => {
      const body = await open('商品编号1' + separator + '<strong>10元</strong>', [
        { wrong: '商品编号1', correct: '商品编号2', evidence: '商品编号1' },
      ])
      if (singleUndo) await click('改正')
      const p = body.firstElementChild!
      editPrice(p, '选删重输', true)
      fireEvent.focusOut(p)
      await click(singleUndo ? '撤销' : '改正')
      const done = separator ? !singleUndo : singleUndo
      expectProofPrice(body, '商品编号' + (done ? '2' : '1') + '10元', done)
      expect(p.querySelectorAll('br')).toHaveLength(separator ? 1 : 0)
    })
  }
}
