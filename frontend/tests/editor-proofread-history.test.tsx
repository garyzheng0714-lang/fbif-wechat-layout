import { editPrice, extraPrice, priceEdits, priceVisits, revisitPrice, inputPaths, undoReplacement } from './price-input-225'
import type { RefObject } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { EditorPage } from '../src/editor/EditorPage'
import type { EditorController } from '../src/editor/controller'
import type { EditorKernel, EngineApi, EngineHost, Template } from '../src/editor/kernel'
import type { ServerArticleCheck, SitePublishController } from '../src/editor/site-publish'
import { kernelFromPublic } from './admin-harness'

// 保留同一挂载中的行内编辑、转载校对、历史和会话。手动校对只观察委托并提供列表。
let ctl: EditorController
let publish: SitePublishController
let engine: EngineApi
let job: object
let check: { getSiteDraft(): { site_html: string }; setTextFixes(fixes: ServerArticleCheck['fixes']): Promise<boolean> }
const delegated: string[] = []

vi.mock('../src/app/user', () => {
  const user = { capabilities: { foodtalks_publish: true } }
  return { useUser: () => user }
})
vi.mock('../src/app/App', () => ({
  useActionSlot: () => null, useAccountMenu: () => null, AccountAvatarButton: () => null,
}))
vi.mock('../src/editor/Preview', () => ({
  Preview: ({ contentRef, scrollRef }: Record<string, RefObject<HTMLDivElement | null>>) =>
    <div ref={scrollRef}><div ref={contentRef} data-testid="body" /></div>,
}))
vi.mock('../src/editor/SitePanel', () => ({
  SiteImportSummary: () => null,
  ReprintImportSummary: () => null,
  SitePanels: (props: { ctl: EditorController; publish: SitePublishController }) => {
    ctl = props.ctl
    publish = props.publish
    return null
  },
}))
vi.mock('../src/lib/auth', () => ({
  authFetch: async (input: string) => Response.json(input.endsWith('/reprints/71') ? job : {}),
}))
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
    if (path === 'article-check.js') return {
      // 手动校对只观察委托，单独从真实回调送入列表，不代替校对器决定改哪一处。
      createArticleCheck: (callbacks: typeof check) => {
        check = callbacks
        return {
          fix: (i: number) => delegated.push('fix ' + i),
          undo: (i: number) => delegated.push('undo ' + i),
          destroy() {},
        }
      },
    }
    const mod = await kernelFromPublic<EditorKernel>(path)
    if (path === 'editor-session.js') return {
      ...mod,
      initApp: (template: Template, host: EngineHost) => (engine = mod.initApp(template, host)),
    }
    if (path === 'rule-presets.js') return {
      ...mod, loadActiveRulePreset: async (id: string) => ({
        source: 'server', preset: { id, rule_account_id: id, version: 1, config: {} },
      }),
    }
    return mod
  },
}))

const fix = (wrong: string, correct: string, evidence = '') => ({ wrong, correct, evidence })

async function open(html = '', fixes: ServerArticleCheck['fixes'] = [], expectedHtml = html) {
  job = {
    job_id: 71, stage: 'awaiting_review', review_version: 'v1', can_edit: true, title: '校样',
    summary: '', author: '', tags: [], source_type: 1, content_html: html, candidate_images: [],
    article_check: { status: 'done', fixes, issues: [], notes: [] },
  }
  history.replaceState(null, '', '/ft/ft-default' + (html ? '?publish_job=71' : ''))
  const previous = ctl
  const page = render(<EditorPage channel="ft" active />)
  const body = page.getByTestId('body')
  await waitFor(() => {
    expect(ctl).not.toBe(previous)
    expect(ctl.store.get().phase).toBe('ready')
    expect(body.innerHTML).toBe(expectedHtml)
    if (html) expect(publish.canInlineEdit).toBe(true)
  }, { timeout: 4000 })
  return { body, page }
}

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  delegated.length = 0
  history.replaceState(null, '', '/')
})

it('编辑器切到后台后，页面上的撤销不应回退校对或消耗历史', async () => {
  const { body, page } = await open('<p>甲</p>', [fix('甲', '乙')])
  act(() => publish.checkActions!.fix(0))
  expect(body.innerHTML).toBe('<p>乙</p>')
  const corrected = body.firstChild!.firstChild
  const p = body.querySelector('p')!
  fireEvent.click(p)
  expect(fireEvent.keyDown(p, { key: 'z', ctrlKey: true })).toBe(true)
  fireEvent.focusOut(p)
  page.rerender(<EditorPage channel="ft" active={false} />)
  expect(body.closest('[hidden]')).not.toBeNull()
  const unhandled = fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
  expect(body.innerHTML).toBe('<p>乙</p>')
  expect(unhandled).toBe(true)
  expect(body.firstChild!.firstChild).toBe(corrected)
  expect(publish.proofreadAppliedCount).toBe(1)
  page.rerender(<EditorPage channel="ft" active />)
  expect(fireEvent.keyDown(document.body, { key: 'z', metaKey: true })).toBe(false)
  expect(body.innerHTML).toBe('<p>甲</p>')
  expect(publish.canUndo).toBe(false)
})

it('只点入正文再失焦，不应让单撤之后的原稿留下额外修改', async () => {
  const html = '<p class="body  wide">甲</p><p class="">附注</p>'
  const { body } = await open(html, [fix('甲', '乙')])
  act(() => publish.checkActions!.fix(0))
  for (const p of body.querySelectorAll('p')) {
    fireEvent.click(p)
    expect(p.getAttribute('contenteditable')).toBe('true')
    fireEvent.focusOut(p)
  }
  act(() => publish.checkActions!.undo(0))
  expect(publish.hasBodyEdited).toBe(false)
  expect(body.innerHTML).toBe(html)
})

it('同句两处改成相同文字，单撤首处保留第二处节点与后写的句尾，再按历史顺序整页撤销', async () => {
  const html = '<p>甲、甲、乙。</p>'
  const { body } = await open(html, [fix('甲', '乙'), fix('甲', '乙')])
  act(() => publish.checkActions!.fixAll())
  expect(body.innerHTML).toBe('<p>乙、乙、乙。</p>')
  const p = body.firstElementChild!
  const second = p.childNodes[2]
  expect(second.nodeValue).toBe('乙')
  fireEvent.click(p)
  const tail = p.lastChild as Text
  tail.appendData('后补。')
  fireEvent.focusOut(p)
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe('<p>甲、乙、乙。后补。</p>')
  expect(p.contains(second)).toBe(true)
  expect(publish.checkState!.fixes.map(f => f.done)).toEqual([false, true])
  expect(publish.proofreadAppliedCount).toBe(1)
  for (const [text, count] of [['乙、乙、乙。后补。', 2], ['乙、乙、乙。', 2], ['甲、甲、乙。', 0]] as const) {
    expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
    expect(body.textContent).toBe(text)
    expect(publish.proofreadAppliedCount).toBe(count)
  }
  expect(publish.canUndo).toBe(false)
  expect(publish.hasBodyEdited).toBe(false)
})

it('同一句中证据指向第二个错词，手工把第一处改为同文后只撤第二处', async () => {
  const html = '<p>甲款错字，乙款错字。</p>'
  const { body } = await open(html, [fix('错字', '正字', '乙款错字')])
  act(() => publish.checkActions!.fix(0))
  expect(body.innerHTML).toBe('<p>甲款错字，乙款正字。</p>')
  const p = body.querySelector('p')!
  fireEvent.click(p)
  const first = p.firstChild as Text
  first.replaceData(2, 2, '正字')
  fireEvent.focusOut(p)
  expect(body.innerHTML).toBe('<p>甲款正字，乙款正字。</p>')
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe('<p>甲款正字，乙款错字。</p>')
  expect(publish.proofreadAppliedCount).toBe(0)
  expect(publish.hasBodyEdited).toBe(true)
})

it('同一句证据里含两次相同错词，跳过歧义项且不写入撤销栈', async () => {
  const html = '<p>甲款错字，乙款错字。</p>'
  const { body } = await open(html, [fix('错字', '正字', '甲款错字，乙款错字。')])
  act(() => publish.checkActions!.fixAll())
  expect(body.innerHTML).toBe(html)
  expect(publish.proofreadAppliedCount).toBe(0)
  expect(publish.canUndo).toBe(false)
})

function editParagraph(body: HTMLElement, index: number, value: string) {
  const p = body.querySelectorAll('p')[index]
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  p.textContent = value
  fireEvent.focusOut(p)
}

function undoPage() {
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
}

for (const action of ['fix', 'fixAll'] as const) {
  for (const evidence of ['', '丙错字']) {
    it('撤销手改后第三段仍可校对，首段生成的同文不参与命中 ' + action + (evidence ? ' 有证据' : ' 无证据'), async () => {
      const html = '<p>甲旧</p><p>乙原</p><p>丙错字</p>'
      const { body } = await open(html, [fix('旧', '错字'), fix('错字', '正字', evidence)])
      act(() => publish.checkActions!.fix(0))
      const first = '<p>甲错字</p><p>乙原</p><p>丙错字</p>'
      expect(body.innerHTML).toBe(first)
      const old = body.firstChild
      editParagraph(body, 1, '手改')
      expect(body.innerHTML).toBe('<p>甲错字</p><p>手改</p><p>丙错字</p>')
      undoPage()
      expect(body.innerHTML).toBe(first)
      expect(body.firstChild).not.toBe(old)
      const rebuilt = body.firstChild
      act(() => publish.checkActions!.undo(0))
      expect(body.innerHTML).toBe(first)
      expect(publish.proofreadAppliedCount).toBe(1)
      act(() => {
        if (action === 'fix') publish.checkActions!.fix(1)
        else publish.checkActions!.fixAll()
      })
      const both = '<p>甲错字</p><p>乙原</p><p>丙正字</p>'
      expect(body.innerHTML).toBe(both)
      expect(body.firstChild).toBe(rebuilt)
      expect(publish.checkState!.fixes.map(f => f.done)).toEqual([true, true])
      act(() => publish.checkActions!.undo(0))
      expect(body.innerHTML).toBe(both)
      act(() => publish.checkActions!.undo(1))
      expect(body.innerHTML).toBe(first)
      expect(publish.proofreadAppliedCount).toBe(1)
      undoPage()
      expect(body.innerHTML).toBe(both)
      undoPage()
      expect(body.innerHTML).toBe(first)
      undoPage()
      expect(body.innerHTML).toBe(html)
      expect(publish.proofreadAppliedCount).toBe(0)
      expect(publish.canUndo).toBe(false)
    })
  }
}

it('手改后撤掉唯一校对，仍能按原句证据校对未改段落', async () => {
  const { body } = await open('<p>甲旧</p><p>乙原</p><p>丙错字</p>', [fix('旧', '新'), fix('错字', '正字', '丙错字')])
  editParagraph(body, 1, '乙改')
  act(() => publish.checkActions!.fix(0))
  expect(body.innerHTML).toBe('<p>甲新</p><p>乙改</p><p>丙错字</p>')
  undoPage()
  expect(body.innerHTML).toBe('<p>甲旧</p><p>乙改</p><p>丙错字</p>')
  expect(publish.proofreadAppliedCount).toBe(0)
  act(() => publish.checkActions!.fix(1))
  expect(body.innerHTML).toBe('<p>甲旧</p><p>乙改</p><p>丙正字</p>')
  expect(publish.checkState!.fixes.map(f => f.done)).toEqual([false, true])
})

it('撤销手改后，同段内新生成的错词不能抢走后面的原词', async () => {
  const { body } = await open('<p>甲旧，丙错字。</p><p>乙原</p>', [fix('旧', '错字'), fix('错字', '正字')])
  act(() => publish.checkActions!.fix(0))
  editParagraph(body, 1, '手改')
  undoPage()
  act(() => publish.checkActions!.fixAll())
  expect(body.innerHTML).toBe('<p>甲错字，丙正字。</p><p>乙原</p>')
  act(() => publish.checkActions!.undo(1))
  expect(body.innerHTML).toBe('<p>甲错字，丙错字。</p><p>乙原</p>')
})

it('旧记录失效后，手改和校对新写出的错词都不能冒充原文，也不增加历史', async () => {
  const { body } = await open('<p>甲旧</p><p>乙原</p>', [fix('旧', '错字'), fix('错字', '正字')])
  act(() => publish.checkActions!.fix(0))
  editParagraph(body, 0, '手改错字')
  editParagraph(body, 1, '另有错字')
  act(() => publish.checkActions!.fixAll())
  expect(body.innerHTML).toBe('<p>手改错字</p><p>另有错字</p>')
  undoPage()
  act(() => publish.checkActions!.fix(1))
  expect(body.innerHTML).toBe('<p>手改错字</p><p>乙原</p>')
  undoPage()
  act(() => publish.checkActions!.fixAll())
  expect(body.innerHTML).toBe('<p>甲错字</p><p>乙原</p>')
  expect(publish.proofreadAppliedCount).toBe(1)
  undoPage()
  expect(body.innerHTML).toBe('<p>甲旧</p><p>乙原</p>')
  expect(publish.canUndo).toBe(false)
})

it('撤销整批后仍保留早先手改和首段校对，下一次批改只命中第三段', async () => {
  const { body } = await open('<p>甲旧</p><p>乙原</p><p>丙错字</p>', [fix('旧', '错字'), fix('错字', '正字')])
  editParagraph(body, 1, '乙有手改')
  act(() => publish.checkActions!.fix(0))
  act(() => publish.checkActions!.fixAll())
  const both = '<p>甲错字</p><p>乙有手改</p><p>丙正字</p>'
  expect(body.innerHTML).toBe(both)
  undoPage()
  expect(body.innerHTML).toBe('<p>甲错字</p><p>乙有手改</p><p>丙错字</p>')
  act(() => publish.checkActions!.fixAll())
  expect(body.innerHTML).toBe(both)
  expect(publish.proofreadAppliedCount).toBe(2)
})

it('手改已校对节点使其失效，不连带阻断未改的第三段，也不覆盖后改内容', async () => {
  const { body } = await open('<p>甲旧</p><p>乙原</p><p>丙错字</p>', [fix('旧', '错字'), fix('错字', '正字')])
  act(() => publish.checkActions!.fix(0))
  editParagraph(body, 0, '手改错字')
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe('<p>手改错字</p><p>乙原</p><p>丙错字</p>')
  act(() => publish.checkActions!.fix(1))
  expect(body.innerHTML).toBe('<p>手改错字</p><p>乙原</p><p>丙正字</p>')
  act(() => publish.checkActions!.undo(1))
  expect(body.innerHTML).toBe('<p>手改错字</p><p>乙原</p><p>丙错字</p>')
  expect(publish.proofreadAppliedCount).toBe(1)
})

it('删掉已校对段落后，后段前移仍可批改，整页退回后也能再次校对', async () => {
  const { body } = await open('<p>甲旧</p><p>乙原</p><p>丙错字</p>', [fix('旧', '错字'), fix('错字', '正字')])
  act(() => publish.checkActions!.fix(0))
  editParagraph(body, 0, '')
  expect(body.innerHTML).toBe('<p>乙原</p><p>丙错字</p>')
  expect(publish.blocksRemovedCount).toBe(1)
  act(() => publish.checkActions!.fixAll())
  expect(body.innerHTML).toBe('<p>乙原</p><p>丙正字</p>')
  undoPage()
  expect(body.innerHTML).toBe('<p>乙原</p><p>丙错字</p>')
  act(() => publish.checkActions!.undo(0))
  act(() => publish.checkActions!.fix(1))
  expect(body.innerHTML).toBe('<p>乙原</p><p>丙正字</p>')
  expect(publish.blocksRemovedCount).toBe(1)
})

it('首段上下标拆开文字节点后，带前序手改的快照仍能继续定位末段', async () => {
  const { body } = await open('<p>H2O</p><p>乙原</p><p>丙错字</p>', [fix('H2O', 'H₂O'), fix('错字', '正字')])
  act(() => publish.checkActions!.fix(0))
  editParagraph(body, 1, '保留')
  editParagraph(body, 1, '撤销')
  undoPage()
  act(() => publish.checkActions!.fix(1))
  expect(body.innerHTML).toBe('<p>H<sub>2</sub>O</p><p>保留</p><p>丙正字</p>')
  expect(publish.proofreadAppliedCount).toBe(2)
})

it('浏览器规范化属性引号后仍能回放校对，普通撤销不能复用旧单撤权限', async () => {
  const html = '<p class="sample">甲旧</p><p>乙原</p><p>丙错字</p>'
  const { body } = await open(html.replace('"sample"', "'sample'"), [fix('旧', '错字'), fix('错字', '正字')], html)
  act(() => publish.checkActions!.fix(0))
  editParagraph(body, 1, '手改')
  undoPage()
  act(() => publish.checkActions!.undo(0))
  act(() => publish.checkActions!.fix(1))
  expect(body.innerHTML).toBe('<p class="sample">甲错字</p><p>乙原</p><p>丙正字</p>')
  expect(publish.proofreadAppliedCount).toBe(2)
})

it('校对被挤出三十步历史时，撤到下限仍允许校验通过的首项单撤', async () => {
  const { body } = await open('<p>甲旧</p><p>乙原</p><p>丙错字</p>', [fix('旧', '错字'), fix('错字', '正字')])
  act(() => publish.checkActions!.fix(0))
  for (let i = 0; i < 30; i++) editParagraph(body, 1, '手改' + i)
  for (let i = 0; i < 30; i++) undoPage()
  expect(publish.canUndo).toBe(false)
  expect(body.innerHTML).toBe('<p>甲错字</p><p>乙原</p><p>丙错字</p>')
  act(() => publish.checkActions!.fix(1))
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe('<p>甲旧</p><p>乙原</p><p>丙正字</p>')
  expect(publish.proofreadAppliedCount).toBe(1)
})

it('改过的下标和整页重建后的同文节点都不能被旧记录单撤', async () => {
  const html = '<p>H<sub>2</sub>O 与 H2O</p>'
  const { body } = await open(html, [fix('H2O', 'H₂O')])
  act(() => publish.checkActions!.fix(0))
  const sub = body.querySelectorAll('sub')[1]
  const applied = '<p>H<sub>2</sub>O 与 H<sub>2</sub>O</p>'
  expect(body.innerHTML).toBe(applied)
  fireEvent.click(sub)
  sub.firstChild!.nodeValue = '3'
  fireEvent.focusOut(sub.closest('p')!)
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe('<p>H<sub>2</sub>O 与 H<sub>3</sub>O</p>')
  expect(publish.proofreadAppliedCount).toBe(1)
  fireEvent.keyDown(document.body, { key: 'z', metaKey: true })
  expect(body.innerHTML).toBe(applied)
  expect(body.contains(sub)).toBe(false)
  const current = body.querySelectorAll('sub')[1]
  act(() => publish.checkActions!.undo(0))
  expect(body.querySelectorAll('sub')[1]).toBe(current)
  expect(body.innerHTML).toBe(applied)
  expect(publish.proofreadAppliedCount).toBe(1)
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
  expect(body.innerHTML).toBe(html)
  expect(publish.canUndo).toBe(false)
})

const table = '<table><tbody><tr><th>82</th><td>31</td></tr></tbody></table>'
it('表格两格不能拼为错词，批改和单撤只操作同句内的连续文字', async () => {
  const { body } = await open(table + '<p>乙8231</p>', [fix('8231', '8239')])
  const cell = body.querySelector('td')!
  fireEvent.click(cell)
  expect(cell.getAttribute('contenteditable')).toBeNull()
  act(() => publish.checkActions!.fixAll())
  expect(body.innerHTML).toBe(table + '<p>乙8239</p>')
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe(table + '<p>乙8231</p>')
  expect(body.querySelector('td')).toBe(cell)
})

it('证据横跨相邻表格单元格时，不可只改后一格或写入历史', async () => {
  const { body } = await open(table, [fix('31', '39', '8231')])
  act(() => publish.checkActions!.fix(0))
  expect(body.innerHTML).toBe(table)
  expect(publish.proofreadAppliedCount).toBe(0)
  expect(publish.canUndo).toBe(false)
})

const previewFooter = '<!--fbif-preview-footer-->'

function previewBodyHtml(html: string) {
  return html.endsWith(previewFooter) ? html.slice(0, -previewFooter.length) : html
}

it('正文比对只允许一个已知的末尾标识，保留其他节点、空白与顺序', () => {
  const html = '<p>甲</p><p>乙</p>'
  expect(previewBodyHtml(html)).toBe(html)
  expect(previewBodyHtml(html + previewFooter)).toBe(html)
  for (const changed of [
    previewFooter + html, html + previewFooter + previewFooter, html + '<!--other-->',
    '<p>甲</p>' + previewFooter + '<p>乙</p>', '<p>乙</p><p>甲</p>' + previewFooter,
    html + ' ' + previewFooter, html + previewFooter + ' ', html + '<p>多余</p>' + previewFooter,
  ]) expect(previewBodyHtml(changed)).not.toBe(html)
})

it('同一预览容器中，手动校对列表经内核重绘、清稿、再导入、撤回及整页撤销', async () => {
  const { body } = await open()
  function expectBody(text: string) {
    expect(previewBodyHtml(body.innerHTML)).toBe('<p>' + text + '</p>')
  }
  async function importBody(text: string) {
    await act(async () => {
      expect(await engine.handleBlocks({ blocks: [{ text }] }, { bodyOnly: true })).toBe(true)
    })
    expectBody(text)
    expect(ctl.store.get().articleId).toBe(ctl.articleSession()!.articleId)
    expect(publish.canInlineEdit).toBe(true)
    return ctl.store.get().articleId
  }
  async function correct(fixes: ServerArticleCheck['fixes']) {
    if (fixes.length) publish.checkActions!.fix(0)
    else publish.checkActions!.undo(0)
    await act(async () => { expect(await check.setTextFixes(fixes)).toBe(true) })
    expect(check.getSiteDraft().site_html).toBe(body.innerHTML)
  }
  const edits = [fix('错字', '正字')]
  const first = await importBody('甲稿错字')
  expect(first).toBeGreaterThan(0)
  await correct(edits)
  expectBody('甲稿正字')
  expect(ctl.store.get().articleId).toBe(first)
  const old = body.firstElementChild!
  fireEvent.click(old)
  old.textContent += '后补'
  fireEvent.focusOut(old)
  expectBody('甲稿正字后补')
  expect(publish.canUndo).toBe(true)
  act(() => ctl.input(''))
  expect(body.innerHTML).toBe('')
  expect(ctl.articleSession()).toBeNull()
  expect(ctl.store.get().articleId).toBe(0)
  const second = await importBody('乙稿错字')
  expect(second).toBeGreaterThan(first)
  expect(ctl.articleSession()!.input.textFixes ?? []).toEqual([])
  expect(publish.canUndo).toBe(false)
  await correct(edits)
  expectBody('乙稿正字')
  await correct([])
  expect(delegated).toEqual(['fix 0', 'fix 0', 'undo 0'])
  expectBody('乙稿错字')
  expect(ctl.articleSession()!.input.textFixes).toEqual([])
  const p = body.firstElementChild!
  fireEvent.click(p)
  p.textContent += '续写'
  fireEvent.focusOut(p)
  expectBody('乙稿错字续写')
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
  expectBody('乙稿错字')
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
  expectBody('乙稿错字')
  expect(ctl.store.get().articleId).toBe(second)
  expect(body.isConnected).toBe(true)
  expect(body.contains(old)).toBe(false)
  expect(publish.canUndo).toBe(false)
})

it('校对高亮在行内编辑时到期，退出后单撤不能留下空 class 和假手改标记', async () => {
  const html = '<p>甲</p>'
  const { body } = await open(html, [fix('甲', '乙')])
  const p = body.querySelector('p')!
  p.scrollIntoView = () => {}
  act(() => publish.checkActions!.show('fixes', 0))
  expect(p.classList.contains('ed-site-flash')).toBe(true)
  act(() => publish.checkActions!.fix(0))
  fireEvent.click(p)
  await waitFor(() => expect(p.classList.contains('ed-site-flash')).toBe(false), { timeout: 3500 })
  expect(p.getAttribute('contenteditable')).toBe('true')
  fireEvent.focusOut(p)
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe(html)
  expect(publish.hasBodyEdited).toBe(false)
})

it('校对表格后整块删除，单撤失效项不能复活表格，按顺序撤销时同步还原计数', async () => {
  const { body } = await open(table + '<p>保留</p>', [fix('31', '39')])
  act(() => publish.checkActions!.fix(0))
  const corrected = body.innerHTML
  expect(body.querySelector('td')!.textContent).toBe('39')
  const block = body.querySelector('table')!
  block.getBoundingClientRect = () => new window.DOMRect(50, 100, 200, 80)
  fireEvent.mouseMove(block.querySelector('td')!)
  fireEvent.click(document.querySelector('[aria-label="删除此块"]')!)
  expect(publish.blocksRemovedCount).toBe(1)
  expect(body.innerHTML).toBe('<p>保留</p>')
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe('<p>保留</p>')
  expect(publish.proofreadAppliedCount).toBe(1)
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
  expect(body.innerHTML).toBe(corrected)
  expect(publish.blocksRemovedCount).toBe(0)
  expect(publish.proofreadAppliedCount).toBe(1)
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
  expect(body.innerHTML).toBe(table + '<p>保留</p>')
  expect(publish.proofreadAppliedCount).toBe(0)
  expect(publish.canUndo).toBe(false)
})

function applyRest(action: 'fix' | 'fixAll', ...indices: number[]) {
  act(() => {
    if (action === 'fixAll') publish.checkActions!.fixAll()
    else for (const index of indices) publish.checkActions!.fix(index)
  })
}

const quantities = '<p>首旧</p><p>次原</p><p>错字，10吨</p><p>10吨</p>'
const suggestions = [fix('旧', '新'), fix('错字', '正字'), fix('10吨', '12吨')]

for (const action of ['fix', 'fixAll'] as const) {
  for (const stale of ['整页恢复', '手改失效']) {
    it(stale + '后同段第二条仍应改第三段数量，不借第四段同词 ' + action, async () => {
      const { body } = await open(quantities, suggestions)
      act(() => publish.checkActions!.fix(0))
      if (stale === '整页恢复') {
        editParagraph(body, 1, '次留')
        editParagraph(body, 1, '次退')
        undoPage()
      } else editParagraph(body, 0, '保留手改')
      const head = stale === '整页恢复' ? '<p>首新</p><p>次留</p>' : '<p>保留手改</p><p>次原</p>'
      const prior = head + '<p>错字，10吨</p><p>10吨</p>'
      expect(body.innerHTML).toBe(prior)
      const last = body.lastElementChild!.firstChild
      applyRest(action, 1, 2)
      const both = head + '<p>正字，12吨</p><p>10吨</p>'
      expect(body.innerHTML).toBe(both)
      expect(body.lastElementChild!.firstChild).toBe(last)
      expect(publish.proofreadAppliedCount).toBe(3)
      act(() => publish.checkActions!.undo(0))
      expect(body.innerHTML).toBe(both)
      act(() => publish.checkActions!.undo(1))
      expect(body.innerHTML).toBe(head + '<p>错字，12吨</p><p>10吨</p>')
      act(() => publish.checkActions!.undo(2))
      expect(body.innerHTML).toBe(prior)
      expect(publish.proofreadAppliedCount).toBe(1)
    })
  }

  for (const status of ['此前无校对', '有有效记录', '撤回唯一校对']) {
    it(status + '时，手填的同词不能代替后段原词 ' + action, async () => {
      const { body } = await open('<p>首旧</p><p>次原</p><p>丙10吨</p>', [fix('旧', '新'), fix('10吨', '12吨')])
      if (status === '有有效记录') act(() => publish.checkActions!.fix(0))
      editParagraph(body, 1, '手填10吨')
      if (status === '撤回唯一校对') {
        act(() => publish.checkActions!.fix(0))
        undoPage()
      }
      const second = body.children[1].firstChild
      applyRest(action, 1)
      const first = action === 'fixAll' || status === '有有效记录' ? '首新' : '首旧'
      expect(body.innerHTML).toBe('<p>' + first + '</p><p>手填10吨</p><p>丙12吨</p>')
      expect(body.children[1].firstChild).toBe(second)
      act(() => publish.checkActions!.undo(1))
      expect(body.children[2].textContent).toBe('丙10吨')
    })
  }

  it('仅手填出现的候选不能写入历史 ' + action, async () => {
    const { body } = await open('<p>甲原</p><p>乙原</p>', [fix('10吨', '12吨')])
    editParagraph(body, 0, '手填10吨')
    applyRest(action, 0)
    expect(body.innerHTML).toBe('<p>手填10吨</p><p>乙原</p>')
    expect(publish.proofreadAppliedCount).toBe(0)
    undoPage()
    expect(body.innerHTML).toBe('<p>甲原</p><p>乙原</p>')
    expect(publish.canUndo).toBe(false)
  })
}

it('保留手改并撤到第三段第一项已完成的快照后，仍在这一段改数量', async () => {
  const { body } = await open(quantities, [suggestions[0], fix('错字', '已订正'), suggestions[2]])
  applyRest('fix', 0, 1)
  editParagraph(body, 1, '次留')
  editParagraph(body, 1, '次退')
  undoPage()
  act(() => publish.checkActions!.undo(1))
  expect(body.innerHTML).toBe('<p>首新</p><p>次留</p><p>已订正，10吨</p><p>10吨</p>')
  applyRest('fixAll')
  expect(body.innerHTML).toBe('<p>首新</p><p>次留</p><p>已订正，12吨</p><p>10吨</p>')
  undoPage()
  applyRest('fix', 2)
  expect(body.innerHTML).toBe('<p>首新</p><p>次留</p><p>已订正，12吨</p><p>10吨</p>')
})

for (const origin of ['校对新生成', '手填']) {
  it('定位高亮与实际校对同段，排除前段' + origin + '的干扰', async () => {
    const { body } = await open('<p>首旧</p><p>次原</p><p>丙错字</p>', [fix('旧', '错字'), fix('错字', '正字')])
    if (origin === '校对新生成') act(() => publish.checkActions!.fix(0))
    if (origin === '手填') editParagraph(body, 1, '手填错字')
    const target = body.lastElementChild!
    const scrolls: Element[] = []
    for (const el of body.querySelectorAll('p')) el.scrollIntoView = () => { scrolls.push(el) }
    act(() => publish.checkActions!.show('fixes', 1))
    expect(body.querySelector('.ed-site-flash')).toBe(target)
    expect(scrolls.length).toBe(1)
    expect(scrolls[0]).toBe(target)
    act(() => publish.checkActions!.fix(1))
    expect(target.textContent).toBe('丙正字')
  })
}

it('已改片段变长失效时，后面的原文节点仍能命中，不能跳到下一段', async () => {
  const { body } = await open('<p>错字，10吨</p><p>10吨</p>', suggestions.slice(1))
  applyRest('fix', 0)
  const p = body.querySelector('p')!
  const tail = p.lastChild
  fireEvent.click(p)
  p.firstChild!.nodeValue = '手工订正'
  fireEvent.focusOut(p)
  expect(p.lastChild).toBe(tail)
  act(() => publish.checkActions!.undo(0))
  expect(body.innerHTML).toBe('<p>手工订正，10吨</p><p>10吨</p>')
  applyRest('fix', 1)
  expect(body.innerHTML).toBe('<p>手工订正，12吨</p><p>10吨</p>')
  act(() => publish.checkActions!.undo(1))
  expect(body.innerHTML).toBe('<p>手工订正，10吨</p><p>10吨</p>')
})

for (const change of [fix('H2O', 'H₂O'), fix('H2O', '')]) {
  it('混合快照保留空替换与行内标签后的原始位置 ' + (change.correct || '删字'), async () => {
    const { body } = await open('<p>H2O，10吨</p><p>次原</p><p>10吨</p>', [change, fix('10吨', '12吨')])
    applyRest('fix', 0)
    editParagraph(body, 1, '次留')
    editParagraph(body, 1, '次退')
    undoPage()
    const before = '<p>' + (change.correct ? 'H<sub>2</sub>O' : '') + '，10吨</p><p>次留</p><p>10吨</p>'
    expect(body.innerHTML).toBe(before)
    act(() => publish.checkActions!.undo(0))
    expect(body.innerHTML).toBe(before)
    applyRest('fixAll')
    expect(body.innerHTML).toBe(before.replace('10吨', '12吨'))
    act(() => publish.checkActions!.undo(1))
    expect(body.innerHTML).toBe(before)
  })
}

it('失效片段前后已有校对时，校对产生的数量不能抢占后面的原始数量', async () => {
  const { body } = await open(quantities, [suggestions[0], fix('错字', '10吨'), suggestions[2]])
  applyRest('fix', 0, 1)
  editParagraph(body, 1, '次留')
  editParagraph(body, 1, '次退')
  undoPage()
  applyRest('fixAll')
  expect(body.innerHTML).toBe('<p>首新</p><p>次留</p><p>10吨，12吨</p><p>10吨</p>')
  act(() => publish.checkActions!.undo(2))
  expect(body.innerHTML).toBe('<p>首新</p><p>次留</p><p>10吨，10吨</p><p>10吨</p>')
})

it('仅有手填内容时定位不应高亮，重复定位已完成项只高亮该项', async () => {
  const { body } = await open('<p>已有正字</p><p>末错字</p>', [fix('错字', '正字'), fix('新填', '替换')])
  for (const el of body.querySelectorAll('p')) el.scrollIntoView = () => {}
  editParagraph(body, 0, '新填正字')
  act(() => publish.checkActions!.show('fixes', 1))
  expect(body.querySelector('.ed-site-flash')).toBeNull()
  applyRest('fix', 0)
  act(() => publish.checkActions!.show('fixes', 0))
  expect(body.querySelector('.ed-site-flash')).toBe(body.lastElementChild)
})

it('下标组内部手改后，不跨段追同词，也不覆盖改过的下标', async () => {
  const { body } = await open('<p>H2O，10吨</p><p>10吨</p>', [fix('H2O', 'H₂O'), fix('10吨', '12吨')])
  applyRest('fix', 0)
  const p = body.querySelector('p')!
  const sub = p.querySelector('sub')!
  fireEvent.click(p)
  sub.textContent = '3'
  fireEvent.focusOut(p)
  applyRest('fixAll')
  expect(body.innerHTML).toBe('<p>H<sub>3</sub>O，12吨</p><p>10吨</p>')
  expect(p.querySelector('sub')).toBe(sub)
  act(() => publish.checkActions!.undo(0))
  expect(p.querySelector('sub')).toBe(sub)
  act(() => publish.checkActions!.undo(1))
  expect(body.innerHTML).toBe('<p>H<sub>3</sub>O，10吨</p><p>10吨</p>')
})

it('快速从首项切到后项，不能留下首项生成同词的旧高亮', async () => {
  const { body } = await open('<p class="a  b">首旧</p><p>末错字</p>', [fix('旧', '错字'), fix('错字', '正字')])
  for (const el of body.querySelectorAll('p')) el.scrollIntoView = () => {}
  act(() => publish.checkActions!.show('fixes', 0))
  expect(body.querySelector('.ed-site-flash')).toBe(body.firstElementChild)
  applyRest('fix', 0)
  act(() => publish.checkActions!.show('fixes', 1))
  expect(body.querySelectorAll('.ed-site-flash').length).toBe(1)
  expect(body.querySelector('.ed-site-flash')).toBe(body.lastElementChild)
  expect(body.firstElementChild!.getAttribute('class')).toBe('a  b')
})

it('原词所在整段被重写且位置不可核对时，不把数量建议顺延到后段', async () => {
  const { body } = await open('<p>错字，10吨</p><p>10吨</p>', suggestions.slice(1))
  applyRest('fix', 0)
  editParagraph(body, 0, '改成另一项10吨')
  const snapshot = body.innerHTML
  applyRest('fix', 1)
  expect(body.innerHTML).toBe(snapshot)
  expect(publish.proofreadAppliedCount).toBe(1)
  undoPage()
  expect(body.innerHTML).toBe('<p>正字，10吨</p><p>10吨</p>')
})

it('跨段同词按原句证据高亮和改写同一处', async () => {
  const { body } = await open('<p>甲款错字</p><p>乙款错字</p>', [fix('错字', '正字', '乙款错字')])
  for (const el of body.querySelectorAll('p')) el.scrollIntoView = () => {}
  act(() => publish.checkActions!.show('fixes', 0))
  expect(body.querySelector('.ed-site-flash')).toBe(body.lastElementChild)
  applyRest('fix', 0)
  expect(body.firstElementChild!.textContent).toBe('甲款错字')
  expect(body.lastElementChild!.textContent).toBe('乙款正字')
  act(() => publish.checkActions!.undo(0))
  expect(body.lastElementChild!.textContent).toBe('乙款错字')
})

// jsdom 无选区几何信息。只补齐气泡依赖的尺寸，点击编辑器实际的格式按钮。
function useFormat(body: HTMLElement, block: Element, label: string, text = block.firstChild!, from = 0, to = 1) {
  const proto = window.Range.prototype
  const rect = Object.getOwnPropertyDescriptor(proto, 'getBoundingClientRect')
  if (!rect) Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true, value: () => new window.DOMRect(50, 80, 30, 20),
  })
  const selection = window.getSelection()!
  try {
    fireEvent.click(block)
    expect(block.getAttribute('contenteditable')).toBe('true')
    const range = document.createRange()
    range.setStart(text, from)
    range.setEnd(text, to)
    selection.removeAllRanges()
    selection.addRange(range)
    fireEvent(document, new Event('selectionchange'))
    const buttons = document.querySelectorAll('[role="toolbar"][aria-label="文本格式"] button')
    const button = Array.from(buttons).find(b => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)
    expect(!!button).toBe(true)
    fireEvent.mouseDown(button!)
    fireEvent.click(button!)
    const active = body.querySelector<HTMLElement>('[contenteditable="true"]')!
    fireEvent.focusOut(active)
    return active
  } finally {
    selection.removeAllRanges()
    if (!rect) Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}

function checkFlash(body: HTMLElement, index: number, expected: Element | null) {
  for (const el of body.querySelectorAll<HTMLElement>('p, h2, h3, h4')) el.scrollIntoView = () => {}
  act(() => publish.checkActions!.show('fixes', index))
  expect(body.querySelectorAll('.ed-site-flash').length).toBe(expected ? 1 : 0)
  const actual = body.querySelector('.ed-site-flash')
  expect(actual?.textContent).toBe(expected?.textContent)
  expect(actual === expected).toBe(true)
}

for (const action of ['show', 'fix', 'fixAll'] as const) {
  for (const history of ['切小标题', '切小标题后撤回别段手改']) {
    it('第三段校对后' + history + '，第四段同词保持原样 ' + action, async () => {
      const { body } = await open(quantities, suggestions)
      applyRest('fix', 0, 1)
      const third = body.children[2]
      const tail = third.lastChild
      const heading = useFormat(body, third, '小标题')
      expect(heading.tagName).toBe('H3')
      expect(heading.lastChild === tail).toBe(true)
      if (history !== '切小标题') {
        editParagraph(body, 1, '次改')
        undoPage()
      }
      const target = body.querySelector('h3')!
      const last = body.lastElementChild!
      const untouched = last.firstChild
      if (action === 'show') checkFlash(body, 2, target)
      else {
        applyRest(action, 2)
        expect(last.textContent).toBe('10吨')
        expect(target.textContent).toBe('正字，12吨')
        expect(publish.proofreadAppliedCount).toBe(3)
        act(() => publish.checkActions!.undo(2))
        expect(target.textContent).toBe('正字，10吨')
        expect(publish.proofreadAppliedCount).toBe(2)
      }
      expect(last.firstChild === untouched).toBe(true)
    })
  }
}

// 同样的原词在后段出现时，前一处丢失不能把建议让给后一处。
for (const action of ['fix', 'fixAll'] as const) {
  for (const change of ['删段', '删词', '替换整个段落', '行内下标拆分']) {
    it(change + '导致候选失去原文依据，不能顺移到下段 ' + action, async () => {
      const { body } = await open(quantities, suggestions)
      applyRest('fix', 0, 1)
      const target = body.children[2]
      const last = body.lastElementChild!
      if (change === '删段') editParagraph(body, 2, '')
      if (change === '删词') editParagraph(body, 2, '正字，已删')
      if (change === '替换整个段落') target.replaceWith(target.cloneNode(true))
      if (change === '行内下标拆分') {
        useFormat(body, target, '下标', target.lastChild!, 1, 2)
        expect(target.querySelector('sub')!.textContent).toBe('1')
      }
      const before = body.innerHTML
      applyRest(action, 2)
      expect(body.innerHTML).toBe(before)
      expect(publish.proofreadAppliedCount).toBe(2)
      checkFlash(body, 2, null)
      expect(body.lastElementChild === last).toBe(true)
      if (change !== '替换整个段落') {
        undoPage()
        applyRest(action, 2)
        expect(body.innerHTML).toBe('<p>首新</p><p>次原</p><p>正字，12吨</p><p>10吨</p>')
      }
    })
  }

  it('同词早于原段且标题来回切换，不能抢走后面的原词 ' + action, async () => {
    const { body } = await open(quantities, [fix('旧', '10吨'), fix('错字', '10吨'), suggestions[2]])
    applyRest('fix', 0, 1)
    editParagraph(body, 1, '手填10吨')
    let target = useFormat(body, body.children[2], '大标题')
    expect(target.tagName).toBe('H2')
    target = useFormat(body, target, '小标题')
    target = useFormat(body, target, '正文')
    expect(target.tagName).toBe('P')
    const newBlock = document.createElement('p')
    newBlock.textContent = '10吨'
    target.before(newBlock)
    applyRest(action, 2)
    expect(body.textContent).toBe('首10吨手填10吨10吨10吨，12吨10吨')
    expect(target.textContent).toBe('10吨，12吨')
    expect(body.lastElementChild!.textContent).toBe('10吨')
    act(() => publish.checkActions!.undo(2))
    expect(target.textContent).toBe('10吨，10吨')
  })

  it('前段移除，目标先切标题再按原句证据校对 ' + action, async () => {
    const { body } = await open(quantities, [fix('10吨', '12吨', '错字，10吨')])
    editParagraph(body, 0, '')
    const target = useFormat(body, body.children[1], '大标题')
    checkFlash(body, 0, target)
    applyRest(action, 0)
    expect(target.textContent).toBe('错字，12吨')
    expect(body.lastElementChild!.textContent).toBe('10吨')
  })
}

for (const action of ['fix', 'fixAll'] as const) {
  it('同段首个原词被手改替换时，第二个同词不是替补 ' + action, async () => {
    const { body } = await open('<p>10吨，10吨</p><p>10吨</p>', [suggestions[2]])
    editParagraph(body, 0, '已删去，10吨')
    const before = body.innerHTML
    applyRest(action, 0)
    expect(body.innerHTML).toBe(before)
    checkFlash(body, 0, null)
    expect(publish.proofreadAppliedCount).toBe(0)
  })

  it('段落换序不得改变无证据原词的先后次序 ' + action, async () => {
    const { body } = await open('<p>甲10吨</p><p>乙10吨</p>', [suggestions[2]])
    const target = body.firstElementChild!
    body.append(target)
    applyRest(action, 0)
    expect(body.innerHTML).toBe('<p>乙10吨</p><p>甲12吨</p>')
  })

  it('同句同词校对首处后切标题，下一条改第二处且保留上一处 ' + action, async () => {
    const { body } = await open('<p>10吨、10吨</p><p>10吨</p>', [suggestions[2], fix('10吨', '13吨')])
    applyRest('fix', 0)
    const target = useFormat(body, body.firstElementChild!, '小标题')
    applyRest(action, 1)
    expect(target.textContent).toBe('12吨、13吨')
    expect(body.lastElementChild!.textContent).toBe('10吨')
    act(() => publish.checkActions!.undo(1))
    expect(target.textContent).toBe('12吨、10吨')
    undoPage()
    expect(body.textContent).toBe('12吨、13吨10吨')
    undoPage()
    expect(body.textContent).toBe('12吨、10吨10吨')
    undoPage()
    expect(body.innerHTML).toBe('<p>12吨、10吨</p><p>10吨</p>')
    applyRest(action, 1)
    expect(body.innerHTML).toBe('<p>12吨、13吨</p><p>10吨</p>')
  })
}

it('只迁移完整的原段，不把拆下来的后半截当作独立原段', async () => {
  const { body } = await open('<p>错字，10吨</p><p>10吨</p>', suggestions.slice(1))
  applyRest('fix', 0)
  const first = body.firstElementChild!
  const detached = document.createElement('h3')
  detached.append(first.lastChild!)
  first.after(detached)
  const before = body.innerHTML
  applyRest('fixAll')
  expect(body.innerHTML).toBe(before)
  checkFlash(body, 1, null)
})

it('切换样式后已迁移的校对仅供定位，见到新父节点不能重新授权单撤', async () => {
  const { body } = await open(quantities, suggestions)
  applyRest('fix', 0, 1)
  const target = useFormat(body, body.children[2], '小标题')
  checkFlash(body, 1, target)
  const before = body.innerHTML
  act(() => publish.checkActions!.undo(1))
  expect(body.innerHTML).toBe(before)
  expect(publish.proofreadAppliedCount).toBe(2)
  act(() => publish.checkActions!.undo(0))
  expect(body.firstElementChild!.textContent).toBe('首旧')
  expect(target.textContent).toBe('正字，10吨')
  applyRest('fix', 2)
  expect(target.textContent).toBe('正字，12吨')
})

for (const action of ['fix', 'fixAll'] as const) {
  for (const html of ['<p>10吨，10吨</p>', '<p>10吨<br>10吨</p>', '<p>10吨<em>旧</em>10吨</p>']) {
    it('删掉同段前一个原词后不误改挪到原位的后一个 ' + html + ' ' + action, async () => {
      const { body } = await open(html + '<p>10吨</p>', [suggestions[2]])
      const p = body.firstElementChild!
      fireEvent.click(p)
      const range = document.createRange()
      range.setStart(p.firstChild!, 0)
      if (p.firstChild === p.lastChild) range.setEnd(p.firstChild!, 4)
      else range.setEndBefore(p.lastChild!)
      range.deleteContents()
      p.normalize()
      fireEvent.focusOut(p)
      expect(body.innerHTML).toBe('<p>10吨</p><p>10吨</p>')
      applyRest(action, 0)
      expect(body.innerHTML).toBe('<p>10吨</p><p>10吨</p>')
      checkFlash(body, 0, null)
      expect(publish.proofreadAppliedCount).toBe(0)
      undoPage()
      applyRest(action, 0)
      expect(body.innerHTML).toBe(html.replace('10吨', '12吨') + '<p>10吨</p>')
    })
  }

  it('删掉原段仍允许另一条有明确原句的后段校对 ' + action, async () => {
    const { body } = await open('<p>甲10吨</p><p>乙10吨</p>', [suggestions[2], fix('10吨', '13吨', '乙10吨')])
    editParagraph(body, 0, '')
    applyRest(action, 0, 1)
    expect(body.innerHTML).toBe('<p>乙13吨</p>')
    expect(publish.checkState!.fixes.map(f => f.done)).toEqual([false, true])
    act(() => publish.checkActions!.undo(1))
    expect(body.innerHTML).toBe('<p>乙10吨</p>')
  })
}

it('同文段被克隆替换，未修改的外观不能让高亮绕过原段校验', async () => {
  const { body } = await open('<p>甲10吨</p><p>乙10吨</p>', [suggestions[2]])
  const original = body.firstElementChild!
  original.replaceWith(original.cloneNode(true))
  checkFlash(body, 0, null)
  applyRest('fixAll')
  expect(body.innerHTML).toBe('<p>甲10吨</p><p>乙10吨</p>')
  expect(publish.canUndo).toBe(false)
})

it('两个同文原段均未校对，首段切标题且增添空行，单撤和整页还原都只影响首段', async () => {
  const html = '<p>前言</p><p>10吨</p><p>10吨</p>'
  const { body } = await open(html, [suggestions[2]])
  const target = useFormat(body, body.children[1], '大标题')
  expect(body.children.length).toBe(4)
  checkFlash(body, 0, target)
  applyRest('fix', 0)
  expect(target.textContent).toBe('12吨')
  expect(body.lastElementChild!.textContent).toBe('10吨')
  act(() => publish.checkActions!.undo(0))
  expect(target.textContent).toBe('10吨')
  undoPage()
  expect(body.querySelector('h2')!.textContent).toBe('12吨')
  undoPage()
  undoPage()
  expect(body.innerHTML).toBe(html)
  expect(publish.canUndo).toBe(false)
})

for (const action of ['fix', 'fixAll'] as const) {
  it('已改项手写变长后切标题，同段两处相同数量仍各自占用原位 ' + action, async () => {
    const { body } = await open('<p>错字，10吨、10吨</p><p>10吨</p>', [suggestions[1], suggestions[2], fix('10吨', '13吨')])
    applyRest('fix', 0)
    const p = body.firstElementChild!
    fireEvent.click(p)
    p.firstChild!.nodeValue = '手工订正'
    fireEvent.focusOut(p)
    const title = useFormat(body, p, '小标题')
    applyRest(action, 1, 2)
    expect(title.textContent).toBe('手工订正，12吨、13吨')
    expect(body.lastElementChild!.textContent).toBe('10吨')
    expect(publish.proofreadAppliedCount).toBe(3)
    act(() => publish.checkActions!.undo(1))
    expect(title.textContent).toBe('手工订正，10吨、13吨')
    act(() => publish.checkActions!.undo(2))
    expect(title.textContent).toBe('手工订正，10吨、10吨')
  })
}

// 同词保留头两处偏移也可能已经换了对象。无原句证据时不能改到后移或手填的数量。
const lots = '10吨苹果、10吨梨子、10吨香蕉'
const quantityFix = fix('10吨', '12吨')
const absentFix = fix('未出现的词', '替代词')

for (const action of ['show', 'fix', 'fixAll'] as const) {
  for (const [change, initial, edited] of [
    ['删首项', lots, '10吨梨子、10吨香蕉'],
    ['前插同词', '10吨梨子、10吨香蕉', lots],
    ['等长同数换位', lots + '。', '10吨梨子、10吨香蕉、另10吨苹果'],
    ['仅第四处移位', lots + '、10吨橘子', lots + '、另10吨橘子'],
  ]) {
    it('无证据同词' + change + '不能误认首项或顺延到下段 ' + action, async () => {
      const html = '<p>' + initial + '</p><p>10吨西瓜</p>'
      const { body } = await open(html, [quantityFix, absentFix])
      editParagraph(body, 0, edited)
      const snapshot = body.innerHTML
      const text = body.firstElementChild!.firstChild
      if (action === 'show') checkFlash(body, 0, null)
      else applyRest(action, 0)
      expect(body.innerHTML).toBe(snapshot)
      expect(body.firstElementChild!.firstChild === text).toBe(true)
      expect(publish.proofreadAppliedCount).toBe(0)
      undoPage()
      expect(body.innerHTML).toBe(html)
      expect(publish.canUndo).toBe(false)
      applyRest('fix', 0)
      expect(body.innerHTML).toBe(html.replace('10吨', '12吨'))
    })
  }
}

function typeBeforeFormat(body: HTMLElement, paragraph: Element, text: string, label: string) {
  fireEvent.click(paragraph)
  expect(paragraph.getAttribute('contenteditable')).toBe('true')
  paragraph.textContent = text
  fireEvent.input(paragraph, { inputType: 'insertText', data: text })
  expect(paragraph.getAttribute('contenteditable')).toBe('true')
  return useFormat(body, paragraph, label)
}

for (const action of ['show', 'fix', 'fixAll'] as const) {
  for (const label of ['小标题', '大标题']) {
    it('未失焦时直接切' + label + '，撤回样式后仍可定位未编辑的段落 ' + action, async () => {
      const html = '<p>开头</p><p>导语</p><p>错字，10吨</p><p>10吨</p>'
      const { body } = await open(html, [suggestions[1], quantityFix, absentFix])
      applyRest('fix', 0)
      const corrected = html.replace('错字', '正字')
      const typed = corrected.replace('导语', '手填10吨')
      const heading = typeBeforeFormat(body, body.children[1], '手填10吨', label)
      expect(heading.tagName).toBe(label === '大标题' ? 'H2' : 'H3')
      undoPage()
      expect(body.innerHTML).toBe(typed)
      const target = body.children[2]
      if (action === 'show') checkFlash(body, 1, target)
      else {
        applyRest(action, 1)
        expect(body.innerHTML).toBe(typed.replace('正字，10吨', '正字，12吨'))
        expect(publish.proofreadAppliedCount).toBe(2)
        undoPage()
        expect(body.innerHTML).toBe(typed)
      }
      undoPage()
      expect(body.innerHTML).toBe(corrected)
      undoPage()
      expect(body.innerHTML).toBe(html)
      expect(publish.canUndo).toBe(false)
    })
  }
}

for (const action of ['fix', 'fixAll'] as const) {
  it('连续重叠的同词也要核对每个起点 ' + action, async () => {
    const { body } = await open('<p>甲甲甲甲</p><p>甲甲</p>', [fix('甲甲', '乙乙'), absentFix])
    editParagraph(body, 0, '甲甲甲')
    applyRest(action, 0)
    expect(body.innerHTML).toBe('<p>甲甲甲</p><p>甲甲</p>')
    expect(publish.proofreadAppliedCount).toBe(0)
    checkFlash(body, 0, null)
  })

  it('同段首处已改，剩余三处删掉一项后整页恢复也不能借用后项 ' + action, async () => {
    const html = '<p>10吨橘子、' + lots + '</p><p>旁注</p><p>10吨西瓜</p>'
    const { body } = await open(html, [fix('10吨', '九吨'), quantityFix, absentFix])
    applyRest('fix', 0)
    const p = body.firstElementChild!
    fireEvent.click(p)
    const tail = p.lastChild as Text
    tail.deleteData('橘子、'.length, '10吨苹果、'.length)
    fireEvent.focusOut(p)
    editParagraph(body, 1, '暂改')
    undoPage()
    expect(body.textContent).toBe('九吨橘子、10吨梨子、10吨香蕉旁注10吨西瓜')
    const snapshot = body.innerHTML
    applyRest(action, 1)
    expect(body.innerHTML).toBe(snapshot)
    expect(publish.proofreadAppliedCount).toBe(1)
    checkFlash(body, 1, null)
    undoPage()
    expect(body.innerHTML).toBe(html.replace('10吨', '九吨'))
    applyRest(action, 1)
    expect(body.firstElementChild!.textContent).toBe('九吨橘子、12吨苹果、10吨梨子、10吨香蕉')
  })

  it('手填导致前段同词分布改变时，独立有证据的后段仍可改可撤 ' + action, async () => {
    const { body } = await open('<p>' + lots + '</p><p>乙厂10吨</p><p>丙厂10吨</p>', [
      quantityFix, fix('10吨', '13吨', '乙厂10吨'),
    ])
    editParagraph(body, 0, '10吨桃子、' + lots)
    const before = body.innerHTML
    applyRest(action, 0, 1)
    expect(body.innerHTML).toBe(before.replace('乙厂10吨', '乙厂13吨'))
    expect(publish.checkState!.fixes.map(f => f.done)).toEqual([false, true])
    act(() => publish.checkActions!.undo(1))
    expect(body.innerHTML).toBe(before)
  })

  for (const [label, text] of [
    ['等长改前缀', '今日' + lots],
    ['追加不同词', '昨日' + lots + '，另附说明'],
    ['仅等长改一处说明', '昨日' + lots.replace('苹果', '青果')],
    ['仅等长改其他说明', '昨日' + lots.replace('梨子', '甜梨').replace('香蕉', '葡萄')],
  ]) {
    it(label + '不改变任何同词偏移，仍按原位改首项 ' + action, async () => {
      const { body } = await open('<p>昨日' + lots + '</p><p>10吨西瓜</p>', [quantityFix, absentFix])
      editParagraph(body, 0, text)
      const last = body.lastElementChild!.firstChild
      checkFlash(body, 0, body.firstElementChild)
      applyRest(action, 0)
      expect(body.firstElementChild!.textContent).toBe(text.replace('10吨', '12吨'))
      expect(body.lastElementChild!.firstChild === last).toBe(true)
      act(() => publish.checkActions!.undo(0))
      expect(body.firstElementChild!.textContent).toBe(text)
    })
  }

  it('输入并切换标题时保留同段原位和已改节点，撤销样式后旧单撤不复活 ' + action, async () => {
    const { body } = await open('<p>开头</p><p>错字，10吨</p><p>10吨</p>', [fix('错字', '已订正'), quantityFix, absentFix])
    applyRest('fix', 0)
    const p = body.children[1]
    fireEvent.click(p)
    const tail = p.lastChild as Text
    tail.appendData('手填')
    useFormat(body, p, '大标题')
    undoPage()
    const typed = '<p>开头</p><p>已订正，10吨手填</p><p>10吨</p>'
    expect(body.innerHTML).toBe(typed)
    act(() => publish.checkActions!.undo(0))
    expect(body.innerHTML).toBe(typed)
    applyRest(action, 1)
    expect(body.innerHTML).toBe(typed.replace('10吨', '12吨'))
    act(() => publish.checkActions!.undo(1))
    expect(body.innerHTML).toBe(typed)
    expect(publish.proofreadAppliedCount).toBe(1)
  })

  it('输入后整段换文本节点再切小标题，整页撤回样式后安全原位仍可改 ' + action, async () => {
    const html = '<p>甲</p><p>昨天' + lots + '</p><p>10吨西瓜</p>'
    const { body } = await open(html, [quantityFix, absentFix])
    typeBeforeFormat(body, body.children[1], '今天' + lots, '小标题')
    undoPage()
    const typed = html.replace('昨天', '今天')
    expect(body.innerHTML).toBe(typed)
    applyRest(action, 0)
    expect(body.innerHTML).toBe(typed.replace('10吨', '12吨'))
    undoPage()
    expect(body.innerHTML).toBe(typed)
    undoPage()
    expect(body.innerHTML).toBe(html)
    expect(publish.canUndo).toBe(false)
  })
}

it('连续输入后切标题、还原正文再撤回，后段上下标和删字记录仍能隔离', async () => {
  const html = '<p>首段</p><p class="a  b">导语</p><p>H2O、废稿，10吨</p><p>10吨</p>'
  const { body } = await open(html, [fix('H2O', 'H₂O'), fix('废稿', ''), quantityFix, absentFix])
  applyRest('fix', 0, 1)
  const initial = body.innerHTML
  const heading = typeBeforeFormat(body, body.children[1], '手写一', '小标题')
  typeBeforeFormat(body, heading, '手写二', '正文')
  undoPage()
  expect(body.querySelector('h3')!.textContent).toBe('手写二')
  applyRest('fixAll')
  expect(body.textContent).toBe('首段手写二H2O、，12吨10吨')
  undoPage()
  undoPage()
  expect(body.querySelector('h3')!.textContent).toBe('手写一')
  undoPage()
  expect(body.innerHTML).toBe(initial.replace('导语', '手写一'))
  applyRest('fix', 2)
  expect(body.innerHTML).toBe(initial.replace('导语', '手写一').replace('10吨', '12吨'))
  undoPage()
  undoPage()
  expect(body.innerHTML).toBe(initial)
})

it('未失焦切标题再撤，手填的同词仍无原位，也不影响确有证据的另段', async () => {
  const html = '<p>导语</p><p>末段错字</p><p>10吨西瓜</p>'
  const { body } = await open(html, [quantityFix, fix('错字', '正字', '末段错字')])
  typeBeforeFormat(body, body.firstElementChild!, '10吨手写', '小标题')
  undoPage()
  applyRest('fixAll')
  expect(body.innerHTML).toBe('<p>10吨手写</p><p>末段正字</p><p>12吨西瓜</p>')
  undoPage()
  expect(body.innerHTML).toBe(html.replace('导语', '10吨手写'))
  undoPage()
  expect(body.innerHTML).toBe(html)
})

for (const action of ['show', 'fix', 'fixAll'] as const) {
  for (const [change, replacement] of [
    ['删首补尾', '10吨梨子、10吨香蕉、10吨西瓜'],
    ['删尾补首', '10吨西瓜、10吨苹果、10吨梨子'],
  ]) {
    it('所有数量偏移相同但对应条目已移位 ' + change + ' ' + action, async () => {
      const html = '<p>' + lots + '</p><p>10吨西瓜</p>'
      const { body } = await open(html, [quantityFix, absentFix])
      const p = body.firstElementChild!
      fireEvent.click(p)
      const text = p.firstChild as Text
      if (change === '删首补尾') {
        text.deleteData(0, '10吨苹果、'.length)
        text.appendData('、10吨西瓜')
      } else {
        text.deleteData(lots.length - '、10吨香蕉'.length, '、10吨香蕉'.length)
        text.insertData(0, '10吨西瓜、')
      }
      fireEvent.focusOut(p)
      expect(p.textContent).toBe(replacement)
      if (action === 'show') checkFlash(body, 0, null)
      else applyRest(action, 0)
      expect(body.innerHTML).toBe(html.replace(lots, replacement))
      expect(publish.proofreadAppliedCount).toBe(0)
      undoPage()
      expect(body.innerHTML).toBe(html)
    })
  }
}

it('未失焦等长改前缀并切标题，直接改和撤回样式后再改都只认原位', async () => {
  const html = '<p>开头</p><p>昨天' + lots + '</p><p>10吨西瓜</p>'
  const { body } = await open(html, [quantityFix, absentFix])
  const target = typeBeforeFormat(body, body.children[1], '今天' + lots, '小标题')
  checkFlash(body, 0, target)
  applyRest('fixAll')
  expect(target.textContent).toBe('今天' + lots.replace('10吨', '12吨'))
  expect(body.lastElementChild!.textContent).toBe('10吨西瓜')
  undoPage()
  undoPage()
  expect(body.innerHTML).toBe(html.replace('昨天', '今天'))
  applyRest('fix', 0)
  expect(body.innerHTML).toBe(html.replace('昨天', '今天').replace('10吨', '12吨'))
})

it('未失焦删首项再换标题，在新标题和撤回样式后都不能改后移的数量', async () => {
  const html = '<p>' + lots + '</p><p>10吨西瓜</p>'
  const { body } = await open(html, [quantityFix, absentFix])
  const current = '10吨梨子、10吨香蕉'
  typeBeforeFormat(body, body.firstElementChild!, current, '小标题')
  for (const tag of ['H3', 'P']) {
    expect(body.firstElementChild!.tagName).toBe(tag)
    checkFlash(body, 0, null)
    applyRest('fixAll')
    expect(body.textContent).toBe(current + '10吨西瓜')
    expect(publish.proofreadAppliedCount).toBe(0)
    undoPage()
  }
  expect(body.innerHTML).toBe(html)
})

for (const action of ['fix', 'fixAll'] as const) {
  it('前段原词已全部校对，新增同词不能阻断后段原位 ' + action, async () => {
    const { body } = await open('<p>10吨苹果</p><p>10吨梨子</p>', [fix('10吨', '11吨'), quantityFix, absentFix])
    applyRest('fix', 0)
    const first = body.firstElementChild!
    fireEvent.click(first)
    const tail = first.lastChild as Text
    tail.appendData('，另记10吨')
    fireEvent.focusOut(first)
    checkFlash(body, 1, body.lastElementChild)
    applyRest(action, 1)
    expect(body.textContent).toBe('11吨苹果，另记10吨12吨梨子')
    act(() => publish.checkActions!.undo(1))
    expect(body.textContent).toBe('11吨苹果，另记10吨10吨梨子')
    act(() => publish.checkActions!.undo(0))
    expect(body.textContent).toBe('10吨苹果，另记10吨10吨梨子')
  })
}

it('焦点转入格式按钮后仍由编辑器提交文字和样式两步', async () => {
  const { body } = await open('<p>开头</p><p>导语</p><p>10吨苹果</p>', [quantityFix])
  const focusButton = (event: MouseEvent) => {
    const button = (event.target as Element).closest('button')
    if (!button?.closest('.ed-inline-bubble')) return
    button.focus()
    window.getSelection()!.removeAllRanges()
  }
  document.addEventListener('mousedown', focusButton, true)
  try {
    const heading = typeBeforeFormat(body, body.children[1], '改导语', '小标题')
    expect(heading.tagName).toBe('H3')
  } finally {
    document.removeEventListener('mousedown', focusButton, true)
  }
  undoPage()
  expect(body.innerHTML).toBe('<p>开头</p><p>改导语</p><p>10吨苹果</p>')
  applyRest('fix', 0)
  expect(body.lastElementChild!.textContent).toBe('12吨苹果')
  undoPage()
  undoPage()
  expect(body.innerHTML).toBe('<p>开头</p><p>导语</p><p>10吨苹果</p>')
  expect(publish.canUndo).toBe(false)
})

// 用编辑器的上、下标按钮重新分段。删去脚注后，后项仍能落在原来的首段和偏移。
function replaceFootnote(body: HTMLElement, label = '上标') {
  const p = body.firstElementChild!
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  const range = document.createRange()
  range.setStart(p, 0)
  range.setEnd(p, 2)
  range.deleteContents()
  fireEvent.input(p, { inputType: 'deleteContentBackward' })
  const text = p.firstChild as Text
  const at = text.data.lastIndexOf('2')
  useFormat(body, p, label, text, at, at + 1)
  return p
}

const footnoted = '<p>10吨苹果<sup>1</sup>10吨梨子2。</p>'

for (const action of ['show', 'fix', 'fixAll'] as const) {
  it('删苹果及脚注再给梨子加上标，不能把原建议套在梨子上 ' + action, async () => {
    const { body } = await open(footnoted, [quantityFix, absentFix])
    const p = replaceFootnote(body)
    expect(p.innerHTML).toBe('10吨梨子<sup>2</sup>。')
    const pear = p.firstChild
    if (action === 'show') checkFlash(body, 0, null)
    else applyRest(action, 0)
    expect(p.innerHTML).toBe('10吨梨子<sup>2</sup>。')
    expect(p.firstChild === pear).toBe(true)
    expect(publish.proofreadAppliedCount).toBe(0)
    undoPage()
    expect(body.innerHTML).toBe(footnoted)
    expect(publish.canUndo).toBe(false)
    applyRest('fix', 0)
    expect(body.innerHTML).toBe(footnoted.replace('10吨苹果', '12吨苹果'))
  })
}

for (const action of ['show', 'fix', 'fixAll'] as const) {
  for (const [name, first, separator, second, label, wrong, correct] of [
    ['同文片段', '10吨', '<sup>1</sup>', '10吨', '上标', '10吨', '12吨'],
    ['混排小数和空格', '🍐Ａ10.5 kg苹果', '<em>备注</em>', '🍐Ａ10.5 kg梨子', '下标', '10.5 kg', '12 kg'],
    ['全角数字', '第１０吨苹果', '<br>', '第１０吨梨子', '上标', '１０吨', '１２吨'],
    ['中英标点', '“10吨”苹果', '<strong>、</strong>', '“10吨”梨子', '下标', '10吨', '12吨'],
    ['同词在片段末尾', '甲10吨', '<sub>1</sub>', '甲10吨', '上标', '10吨', '12吨'],
  ]) {
    it(name + '补回同样片段数，再撤回别段输入也不能认领后项 ' + action, async () => {
      const html = '<p>' + first + separator + second + '2。</p><p>错字</p>'
      const { body } = await open(html, [fix(wrong, correct), suggestions[1]])
      const p = replaceFootnote(body, label)
      const expected = second + (label === '上标' ? '<sup>2</sup>' : '<sub>2</sub>') + '。'
      expect(p.innerHTML).toBe(expected)
      editParagraph(body, 1, '另写')
      undoPage()
      const current = body.firstElementChild!
      expect(current === p).toBe(false)
      expect(current.innerHTML).toBe(expected)
      if (action === 'show') checkFlash(body, 0, null)
      else applyRest(action, 0)
      expect(current.innerHTML).toBe(expected)
      expect(publish.checkState!.fixes.map(f => f.done)).toEqual([false, action === 'fixAll'])
      if (action === 'fixAll') {
        expect(body.lastElementChild!.textContent).toBe('正字')
        undoPage()
        expect(body.innerHTML).toBe('<p>' + expected + '</p><p>错字</p>')
        applyRest('fix', 0)
        expect(publish.proofreadAppliedCount).toBe(0)
      }
      undoPage()
      expect(body.innerHTML).toBe(html)
      expect(publish.canUndo).toBe(false)
    })
  }

  for (const name of ['对调两处描述', '原脚注不动但改写两侧', '重输再分段', '重输同文再分段']) {
    it(name + '时不能仅靠首个数量的父节点和偏移 ' + action, async () => {
      const same = name === '重输同文再分段'
      const html = same ? '<p>10吨<sup>1</sup>10吨梨子2。</p>' : footnoted
      const { body } = await open(html, [quantityFix, absentFix])
      const p = body.firstElementChild!
      fireEvent.click(p)
      if (name.startsWith('重输')) {
        const value = same ? '10吨2。' : '10吨梨子2。'
        p.textContent = value
        fireEvent.input(p)
        useFormat(body, p, '上标', p.firstChild!, value.length - 2, value.length - 1)
        expect(p.innerHTML).toBe(value.slice(0, -2) + '<sup>2</sup>。')
      } else {
        const first = p.firstChild as Text
        const second = p.lastChild as Text
        first.replaceData(3, 2, '梨子')
        second.replaceData(0, second.length, name === '对调两处描述' ? '10吨苹果2。' : '。')
        fireEvent.input(p)
        fireEvent.focusOut(p)
        expect(p.firstChild === first).toBe(true)
      }
      const before = body.innerHTML
      if (action === 'show') checkFlash(body, 0, null)
      else applyRest(action, 0)
      expect(body.innerHTML).toBe(before)
      expect(publish.proofreadAppliedCount).toBe(0)
      undoPage()
      expect(body.innerHTML).toBe(html)
    })
  }

  it('先校对苹果，删梨子后把桃子移到中间片段也不能改桃子 ' + action, async () => {
    const html = '<p>10吨苹果<sup>1</sup>10吨梨子<sup>2</sup>10吨桃子3。</p>'
    const { body } = await open(html, [fix('10吨', '11吨'), quantityFix, absentFix])
    applyRest('fix', 0)
    const p = body.firstElementChild!
    fireEvent.click(p)
    const range = document.createRange()
    range.setStartAfter(p.querySelector('sup')!)
    range.setEndBefore(p.lastChild!)
    range.deleteContents()
    fireEvent.input(p)
    useFormat(body, p, '上标', p.lastChild!, 5, 6)
    const before = '11吨苹果<sup>1</sup>10吨桃子<sup>3</sup>。'
    expect(p.innerHTML).toBe(before)
    if (action === 'show') checkFlash(body, 1, null)
    else applyRest(action, 1)
    expect(p.innerHTML).toBe(before)
    expect(publish.proofreadAppliedCount).toBe(1)
    act(() => publish.checkActions!.undo(0))
    expect(p.innerHTML).toBe(before.replace('11吨', '10吨'))
  })

  for (const name of ['未改', '删除前段', '标题迁移', '后段手改', '另一个片段手改', '前项已改']) {
    it('保留混排原片段仍可操作，单撤不影响相邻数量 ' + name + ' ' + action, async () => {
      const { body } = await open('<p>开头</p>' + footnoted + '<p>10吨西瓜</p>',
        name === '前项已改' ? [fix('10吨', '11吨'), quantityFix, absentFix] : [quantityFix, absentFix])
      let target = body.children[1]
      if (name === '删除前段') editParagraph(body, 0, '')
      if (name === '标题迁移') target = useFormat(body, target, '小标题')
      if (name === '后段手改') editParagraph(body, 2, '10吨葡萄')
      if (name === '另一个片段手改') {
        fireEvent.click(target)
        const pear = target.lastChild as Text
        pear.replaceData(3, 2, '香蕉')
        fireEvent.input(target)
        fireEvent.focusOut(target)
      }
      const index = name === '前项已改' ? 1 : 0
      if (index) applyRest('fix', 0)
      const before = body.innerHTML
      if (action === 'show') checkFlash(body, index, target)
      else {
        applyRest(action, index)
        expect(body.innerHTML).toBe(before.replace('10吨', '12吨'))
        expect(publish.proofreadAppliedCount).toBe(index + 1)
        act(() => publish.checkActions!.undo(index))
        expect(body.innerHTML).toBe(before)
      }
    })
  }
}

for (const action of ['fix', 'fixAll'] as const) {
  it('手改片段末尾仍有唯一原句证据时，只改指定的梨子 ' + action, async () => {
    const { body } = await open(footnoted, [fix('10吨', '13吨', '10吨梨子'), absentFix])
    const p = body.firstElementChild!
    fireEvent.click(p)
    const end = p.lastChild as Text
    end.appendData('另附说明')
    fireEvent.input(p)
    fireEvent.focusOut(p)
    checkFlash(body, 0, p)
    applyRest(action, 0)
    expect(p.innerHTML).toBe('10吨苹果<sup>1</sup>13吨梨子2。另附说明')
    act(() => publish.checkActions!.undo(0))
    expect(p.innerHTML).toBe('10吨苹果<sup>1</sup>10吨梨子2。另附说明')
  })

  it('同一混排片段中先校对另一处，再按原句改数量并依次单撤 ' + action, async () => {
    const html = footnoted.replace('10吨苹果', '错字，10吨苹果')
    const { body } = await open(html, [fix('错字', '已订正'), quantityFix, absentFix])
    applyRest('fix', 0)
    applyRest(action, 1)
    expect(body.innerHTML).toBe(html.replace('错字，10吨苹果', '已订正，12吨苹果'))
    act(() => publish.checkActions!.undo(1))
    expect(body.innerHTML).toBe(html.replace('错字', '已订正'))
    act(() => publish.checkActions!.undo(0))
    expect(body.innerHTML).toBe(html)
  })
}

it('转载稿链接外追加数字后单撤保留 120，整页撤销先退手改再退校对', async () => {
  const html = '<p>梨<a href="#amount">10</a></p>'
  const { body } = await open(html, [fix('10', '12')])
  act(() => publish.checkActions!.fix(0))
  const p = body.firstElementChild!
  const link = p.querySelector('a')!
  expect(link.textContent).toBe('12')
  fireEvent.click(p)
  p.append('0')
  fireEvent.input(p, { inputType: 'insertText', data: '0' })
  fireEvent.focusOut(p)
  act(() => publish.checkActions!.undo(0))
  expect(p.textContent).toBe('梨120')
  expect(p.querySelector('a') === link).toBe(true)
  expect(publish.proofreadAppliedCount).toBe(1)
  undoPage()
  expect(body.innerHTML).toBe(html.replace('10', '12'))
  undoPage()
  expect(body.innerHTML).toBe(html)
  expect(publish.canUndo).toBe(false)
})

for (const action of ['改正', '单撤']) {
  for (const [position, addition] of [
    ['前', '８'], ['后', '0'], ['后', '.5'], ['后', ',000'], ['内', '0'],
  ]) {
    it('转载稿链接' + position + '补' + addition + '时' + action + '不得改动连写数值或多记一步历史', async () => {
      const html = '<p>梨<a href="#amount">10</a>吨</p><p>旁段</p>'
      const { body } = await open(html, [fix('10', '12', '10')])
      const done = action === '单撤'
      if (done) act(() => publish.checkActions!.fix(0))
      const original = body.innerHTML
      const p = body.firstElementChild!
      const link = p.querySelector('a')!
      expect(link.textContent).toBe(done ? '12' : '10')
      fireEvent.click(p)
      const target = (position === '前' ? p.firstChild : position === '内' ? link.firstChild : p.lastChild) as Text
      target.insertData(position === '后' ? 0 : target.length, addition)
      fireEvent.input(p, { inputType: 'insertText', data: addition })
      fireEvent.focusOut(p)
      const edited = body.innerHTML
      act(() => done ? publish.checkActions!.undo(0) : publish.checkActions!.fix(0))
      expect(body.innerHTML).toBe(edited)
      expect(p.querySelector('a') === link).toBe(true)
      expect(publish.proofreadAppliedCount).toBe(done ? 1 : 0)
      undoPage()
      expect(body.innerHTML).toBe(original)
      if (done) undoPage()
      expect(body.innerHTML).toBe(html)
      expect(publish.canUndo).toBe(false)
    })
  }
}

it('转载稿同一校对节点前插同文并改掉原数，再分出上标不能单撤手写处', async () => {
  const html = '<p>梨10</p>'
  const { body } = await open(html, [fix('10', '12')])
  act(() => publish.checkActions!.fix(0))
  const p = body.firstElementChild!
  fireEvent.click(p)
  const text = p.lastChild as Text
  expect(text.data).toBe('12')
  text.insertData(0, '12注，梨')
  fireEvent.input(p, { inputType: 'insertText', data: '12注，梨' })
  text.replaceData(text.length - 1, 1, '3')
  fireEvent.input(p, { inputType: 'insertText', data: '3' })
  useFormat(body, p, '上标', text, 2, 3)
  expect(p.innerHTML).toBe('梨12<sup>注</sup>，梨13')
  act(() => publish.checkActions!.undo(0))
  expect(p.innerHTML).toBe('梨12<sup>注</sup>，梨13')
  expect(publish.proofreadAppliedCount).toBe(1)
  undoPage()
  expect(body.innerHTML).toBe('<p>梨12</p>')
  undoPage()
  expect(body.innerHTML).toBe(html)
})

it('转载稿原链接两侧数字未变，后补和旁段编辑不影响正常单撤', async () => {
  const html = '<p>梨1<a href="#amount">10</a>0吨</p><p>旁段</p>'
  const { body } = await open(html, [fix('10', '12')])
  act(() => publish.checkActions!.fix(0))
  const p = body.firstElementChild!
  const link = p.querySelector('a')!
  expect(link.textContent).toBe('12')
  fireEvent.click(p)
  const tail = p.lastChild as Text
  tail.appendData('后补')
  fireEvent.input(p)
  fireEvent.focusOut(p)
  editParagraph(body, 1, '梨1120吨')
  act(() => publish.checkActions!.undo(0))
  expect(p.innerHTML).toBe('梨1<a href="#amount">10</a>0吨后补')
  expect(p.querySelector('a') === link).toBe(true)
  expect(body.lastElementChild!.textContent).toBe('梨1120吨')
  undoPage()
  expect(body.textContent).toBe('梨1120吨后补梨1120吨')
  undoPage()
  undoPage()
  expect(body.innerHTML).toBe(html.replace('10', '12'))
  undoPage()
  expect(body.innerHTML).toBe(html)
})

// 在原文字节点中输入。两种操作可以得到逐字一致的正文，只有末尾追加保留了原价。
const pricePrefix = '梨10元是旧价，现价'
const priceResult = pricePrefix + '梨13元'
function changePrice(p: Element, text: Text, offset: number, count: number, data: string) {
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  const range = document.createRange()
  range.setStart(text, offset)
  range.setEnd(text, offset + count)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  const input = { inputType: 'insertText', data }
  fireEvent(p, new window.InputEvent('beforeinput', { ...input, bubbles: true, cancelable: true }))
  text.replaceData(offset, count, data)
  fireEvent.input(p, input)
  selection.removeAllRanges()
}

function prependPrice(p: Element, text: Text, separate = false) {
  changePrice(p, text, 0, 0, pricePrefix)
  if (separate) fireEvent.focusOut(p)
  changePrice(p, text, pricePrefix.length + 2, 1, '3')
  fireEvent.focusOut(p)
  expect(p.textContent).toBe(priceResult)
  expect(p.firstChild === text).toBe(true)
}

for (const action of ['fix', 'fixAll'] as const) {
  it('转载原价前插同文再改原数，不能套用手写的旧价 ' + action, async () => {
    const html = '<p>梨10元</p>'
    const { body } = await open(html, [fix('10', '12', '梨10元'), absentFix])
    const p = body.firstElementChild!
    const text = p.firstChild as Text
    prependPrice(p, text)
    applyRest(action, 0)
    expect(body.innerHTML).toBe('<p>' + priceResult + '</p>')
    expect(p.firstChild === text).toBe(true)
    expect(publish.proofreadAppliedCount).toBe(0)
    undoPage()
    expect(body.innerHTML).toBe(html)
    expect(publish.canUndo).toBe(false)
    applyRest(action, 0)
    expect(body.innerHTML).toBe('<p>梨12元</p>')
    act(() => publish.checkActions!.undo(0))
    expect(body.innerHTML).toBe(html)
  })
}

for (const evidence of ['', '梨10元']) {
  const label = evidence ? '有原句' : '无原句'
  it('转载原价' + label + '从末尾追加形成完全相同的正文，原价仍可改可撤', async () => {
    const html = '<p>梨10元</p><p>旁段</p>'
    const { body } = await open(html, [fix('10', '12', evidence)])
    const p = body.firstElementChild!
    const text = p.firstChild as Text
    changePrice(p, text, text.length, 0, '是旧价，现价梨13元')
    fireEvent.focusOut(p)
    expect(p.textContent).toBe(priceResult)
    editParagraph(body, 1, '另记')
    undoPage()
    const before = body.innerHTML
    checkFlash(body, 0, body.firstElementChild)
    applyRest('fix', 0)
    expect(body.firstElementChild!.textContent).toBe(priceResult.replace('10', '12'))
    act(() => publish.checkActions!.undo(0))
    expect(body.firstElementChild!.textContent).toBe(priceResult)
    undoPage()
    expect(body.firstElementChild!.textContent).toBe(priceResult.replace('10', '12'))
    undoPage()
    expect(body.innerHTML).toBe(before)
    undoPage()
    expect(body.innerHTML).toBe(html)
  })
}

it('转载原价整页恢复后再次输入仍检查原位，移失的价格不影响独立批改', async () => {
  const html = '<p>梨10元</p><p>错字</p>'
  const { body } = await open(html, [fix('10', '12'), fix('错字', '正字')])
  editParagraph(body, 1, '旁段')
  undoPage()
  const p = body.firstElementChild!
  prependPrice(p, p.firstChild as Text)
  applyRest('fixAll')
  expect(body.innerHTML).toBe('<p>' + priceResult + '</p><p>正字</p>')
  expect(publish.checkState!.fixes.map(f => f.done)).toEqual([false, true])
  undoPage()
  applyRest('fix', 0)
  expect(body.innerHTML).toBe('<p>' + priceResult + '</p><p>错字</p>')
  undoPage()
  expect(body.innerHTML).toBe(html)
})

for (const changed of [false, true]) {
  it('转载原稿整段换序后' + (changed ? '不能重新认领手写同文' : '仍可校对原位'), async () => {
    const { body } = await open('<p>梨10元</p><p>旁段</p>', [fix('10', '12', '梨10元')])
    const p = body.firstElementChild!
    if (changed) prependPrice(p, p.firstChild as Text)
    body.append(p)
    applyRest('fix', 0)
    expect(body.innerHTML).toBe('<p>旁段</p><p>' + (changed ? priceResult : '梨12元') + '</p>')
    expect(publish.proofreadAppliedCount).toBe(changed ? 0 : 1)
  })
}

const originalPrice = '<p><strong>售价：含税</strong>梨10元</p><p>旁段</p>'
const markedPrice = originalPrice.replace('梨10元', '梨10元<sup>1</sup>，' + priceResult)
const handwrittenPrice = '<p><strong>售价：</strong>' + priceResult + '</p><p>旁段</p>'

function deleteOriginalPrice(body: HTMLElement) {
  const p = body.firstElementChild!
  const text = p.lastChild as Text
  changePrice(p, text, text.length, 0, '1，' + priceResult)
  useFormat(body, p, '上标', text, 4, 5)
  expect(body.innerHTML).toBe(markedPrice)
  fireEvent.click(p)
  const range = document.createRange()
  range.setStart(p.firstChild!.firstChild!, 3)
  range.setEnd(p.lastChild!, 1)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  const input = { inputType: 'deleteContentBackward' }
  fireEvent(p, new window.InputEvent('beforeinput', { ...input, bubbles: true, cancelable: true }))
  range.deleteContents()
  fireEvent.input(p, input)
  selection.removeAllRanges()
  fireEvent.focusOut(p)
  expect(p.contains(text)).toBe(false)
  expect(body.innerHTML).toBe(handwrittenPrice)
}

for (const action of ['fix', 'fixAll'] as const) {
  for (const restore of [false, true]) {
    it('转载选删原价和上标后手写旧价不接替原位 ' + action + (restore ? ' 撤回旁段' : ' 直接'), async () => {
      const { body } = await open(originalPrice, [fix('10', '12', '梨10元'), absentFix])
      deleteOriginalPrice(body)
      if (restore) {
        editParagraph(body, 1, '暂改')
        undoPage()
        expect(body.innerHTML).toBe(handwrittenPrice)
      }
      applyRest(action, 0)
      expect(body.innerHTML).toBe(handwrittenPrice)
      expect(publish.proofreadAppliedCount).toBe(0)
      checkFlash(body, 0, null)
      undoPage()
      expect(body.innerHTML).toBe(markedPrice)
      undoPage()
      expect(body.innerHTML).toBe(originalPrice)
      expect(publish.canUndo).toBe(false)
      applyRest(action, 0)
      expect(body.innerHTML).toBe(originalPrice.replace('10', '12'))
      act(() => publish.checkActions!.undo(0))
      expect(body.innerHTML).toBe(originalPrice)
    })
  }
}

for (const mode of ['先删后填', '整段替换']) {
  it('转载全选后' + mode + '不能把手写旧价当成原价，独立校对仍可撤', async () => {
    const html = '<p>梨10元</p><p>错字</p>'
    const { body } = await open(html, [fix('10', '12'), fix('错字', '正字')])
    const p = body.firstElementChild!
    fireEvent.click(p)
    const original = p.firstChild!
    const range = document.createRange()
    range.selectNodeContents(p)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    const input = { inputType: 'insertText', data: priceResult }
    fireEvent(p, new window.InputEvent('beforeinput', { ...input, bubbles: true, cancelable: true }))
    if (mode === '先删后填') {
      range.deleteContents()
      range.insertNode(document.createTextNode(priceResult))
    } else {
      p.textContent = priceResult
    }
    fireEvent.input(p, input)
    selection.removeAllRanges()
    fireEvent.focusOut(p)
    expect(p.contains(original)).toBe(false)
    const hand = '<p>' + priceResult + '</p><p>错字</p>'
    expect(body.innerHTML).toBe(hand)
    applyRest('fixAll')
    expect(body.innerHTML).toBe(hand.replace('错字', '正字'))
    expect(publish.checkState!.fixes.map(f => f.done)).toEqual([false, true])
    act(() => publish.checkActions!.undo(1))
    expect(body.innerHTML).toBe(hand)
    undoPage()
    undoPage()
    applyRest('fix', 0)
    expect(body.innerHTML).toBe(hand)
    undoPage()
    expect(body.innerHTML).toBe(html)
  })
}

// 按键删改原价后，校对只能操作仍在原位的原始金额。
for (const whole of [false, true]) {
  const price = whole ? fix('梨10元', '梨12元', '梨10元') : fix('10', '12', '梨10元')
  for (const action of ['fix', 'fixAll', 'undo'] as const) {
    for (const mode of priceEdits) {
      it('转载原价' + (whole ? '整词' : '数字') + mode + '后' + action + '只处理原来的数字', async () => {
        const html = '<p>售价：含税<strong>梨10元</strong></p>'
        const { body } = await open(html, [price, absentFix])
        const done = action === 'undo'
        if (done) applyRest('fix', 0)
        const before = body.innerHTML
        editPrice(body.firstElementChild!, mode)
        const original = done ? '梨12元' : '梨10元'
        const corrected = done ? '梨10元' : '梨12元'
        const valid = mode === '只追加' || mode.endsWith('撤回删除')
        if (action === 'undo') act(() => publish.checkActions!.undo(0))
        else applyRest(action, 0)
        expect(body.querySelector('strong')!.textContent).toBe((valid ? corrected : original) + extraPrice)
        expect(publish.proofreadAppliedCount).toBe((valid ? !done : done) ? 1 : 0)
        if (valid) undoPage()
        undoPage()
        expect(body.innerHTML).toBe(before)
        if (done) undoPage()
        expect(body.innerHTML).toBe(html)
        expect(publish.canUndo).toBe(false)
        applyRest('fix', 0)
        expect(body.innerHTML).toBe(html.replace('10', '12'))
        act(() => publish.checkActions!.undo(0))
        expect(body.innerHTML).toBe(html)
      })
    }
  }
}

// 同文输入不能被下一步整页撤销重新绑定。
for (const action of ['fix', 'fixAll'] as const) {
  for (const visit of priceVisits) {
    it('转载原价' + visit + '，撤回下一步再' + action, async () => {
      const html = '<p>售价：含税<strong>梨10元</strong></p><p>旁段</p>'
      const { body } = await open(html, [fix('10', '12', '梨10元'), absentFix])
      const { valid, first, suffix } = revisitPrice(body, visit, () => {
        useFormat(body, body.firstElementChild!, '小标题')
      })
      const price = html.replace('元</strong>', '元' + suffix + '</strong>')
      expect(body.innerHTML).toBe(price)
      const expected = (valid ? '梨12元' : '梨10元') + suffix
      applyRest(action, 0)
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      expect(publish.proofreadAppliedCount).toBe(valid ? 1 : 0)
      if (valid) {
        undoPage()
        expect(body.innerHTML).toBe(price)
      }
      if (!first) undoPage()
      expect(body.innerHTML).toBe(html)
      expect(publish.canUndo).toBe(false)
      expect(publish.hasBodyEdited).toBe(false)
      expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(true)
      if (!first) {
        applyRest('fix', 0)
        expect(body.innerHTML).toBe(html.replace('10', '12'))
        act(() => publish.checkActions!.undo(0))
        expect(body.innerHTML).toBe(html)
      }
    })
  }
}

// 直接键入替换选区与撤销，只能恢复该次输入前仍有效的校对项。
for (const action of ['fix', 'fixAll'] as const) {
  for (const path of inputPaths) {
    it('转载原价' + path + '，整撤旁段后' + action, async () => {
      const html = '<p>售价：含税<strong>梨10元</strong></p><p>旁段</p>'
      const { body } = await open(html, [fix('10', '12', '梨10元'), absentFix])
      const { valid, suffix } = undoReplacement(body, path)
      const expected = (valid ? '梨12元' : '梨10元') + suffix
      applyRest(action, 0)
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      expect(publish.proofreadAppliedCount).toBe(valid ? 1 : 0)
      if (valid) undoPage()
      if (suffix) undoPage()
      expect(body.innerHTML).toBe(html)
      expect(publish.canUndo).toBe(false)
    })
  }
}

for (const mode of ['未改价', '撤回替换', '重填原价', '重填已改价', '全改后重填已改价']) {
  it('转载' + mode + '，三十次编辑再撤到下限，只能单撤仍有效的项', async () => {
    const html = '<p><strong>梨10元</strong></p><p>甲稿错字</p><p>旁段</p>'
    const { body } = await open(html, [fix('10', '12', '梨10元'), fix('错字', '正字')])
    const priceDone = mode !== '重填原价'
    const otherDone = !priceDone || mode.startsWith('全改')
    if (!priceDone) applyRest('fix', 1)
    else if (otherDone) applyRest('fixAll', 0)
    else applyRest('fix', 0)
    const price = body.firstElementChild!
    const snapshot = body.innerHTML
    if (mode !== '未改价') {
      editPrice(price, mode === '撤回替换' ? '直接替换撤回' : '选删重输', true)
      fireEvent.focusOut(price)
      expect(body.innerHTML).toBe(snapshot)
    }
    for (let i = 0; i < 30; i++) editParagraph(body, 2, '手改' + i)
    for (let i = 0; i < 30; i++) undoPage()
    expect(body.innerHTML).toBe(snapshot)
    expect(publish.canUndo).toBe(false)
    if (priceDone) act(() => publish.checkActions!.undo(0))
    else applyRest('fix', 0)
    const stale = mode.includes('重填')
    const expected = stale && priceDone ? '梨12元' : '梨10元'
    expect(body.querySelector('strong')!.textContent).toBe(expected)
    expect(publish.canUndo).toBe(!stale)
    if (otherDone) {
      act(() => publish.checkActions!.undo(1))
      expect(body.children[1].textContent).toBe('甲稿错字')
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      expect(publish.proofreadAppliedCount).toBe(priceDone ? 1 : 0)
      if (!priceDone) applyRest('fix', 0)
      else act(() => publish.checkActions!.undo(0))
      expect(body.querySelector('strong')!.textContent).toBe(expected)
      undoPage()
      expect(body.innerHTML).toBe(snapshot)
    }
  })
}

// 单撤补回数字时，原来的同一笔金额不能已被手改。
for (const [line, wrong, correct, canUndo] of [
  ['原价210元', '原价2', '原价', false],
  ['原价210元', '2', '', false],
  ['<strong>原价210元</strong>', '原价2', '原价', false],
  ['<strong>原价2</strong>10元', '原价2', '原价', false],
  ['原价2<strong>10</strong>元', '原价2', '原价', false],
  ['原价<strong>10</strong>2元', '2元', '元', false],
  ['原价2<br>10元', '原价2', '原价', true],
  ['原价2</p><p>10元', '原价2', '原价', true],
  ['原价210元', '原价2', '售价2', true],
] as const) {
  it('转载手改金额后单撤 ' + line + ' ' + wrong + '→' + correct, async () => {
    const html = '<p>' + line + '</p>'
    const { body } = await open(html, [fix(wrong, correct)])
    applyRest('fix', 0)
    const fixed = html.replace(wrong, correct)
    expect(body.innerHTML).toBe(fixed)
    const p = body.lastElementChild!
    const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
    let text = walk.nextNode() as Text
    while (!text.data.includes('10')) text = walk.nextNode() as Text
    changePrice(p, text, text.data.indexOf('10'), 2, '15')
    fireEvent.focusOut(p)
    act(() => publish.checkActions!.undo(0))
    expect(body.innerHTML).toBe((canUndo ? html : fixed).replace('10', '15'))
    expect(publish.proofreadAppliedCount).toBe(canUndo ? 0 : 1)
    if (canUndo) undoPage()
    undoPage()
    expect(body.innerHTML).toBe(fixed)
    undoPage()
    expect(body.innerHTML).toBe(html)
    expect(publish.canUndo).toBe(false)
  })
}

for (const [path, join, value] of [
  ['手改', '', '15'], ['重输', '', '10'], ['前插', '', '210'], ['原价', '', '10'],
  ['手改分行', '<br>', '15'], ['重输分行', '<br>', '10'],
] as const) {
  for (const action of ['fix', 'fixAll'] as const) {
    for (const reverse of [false, true]) {
      it('转载两条建议叠加保留手写价 ' + path + action + '，倒序=' + reverse, async () => {
        const fixes = [fix('原价', '原价2'), fix('为', '')]
        const html = '<p>原价<strong>为' + join + '10元</strong></p>'
        const { body } = await open(html, reverse ? fixes.reverse() : fixes)
        const p = body.firstElementChild!
        if (path !== '原价') {
          const text = p.querySelector('strong')!.lastChild as Text
          const at = text.data.indexOf('10')
          if (path === '前插') changePrice(p, text, at, 0, '2')
          else changePrice(p, text, at, 2, value)
          fireEvent.focusOut(p)
        }
        applyRest(action, 0, 1)
        const both = !!join || path === '原价'
        const label = both ? '原价2' : reverse ? '原价' : '原价2为'
        expect([p.textContent, publish.proofreadAppliedCount]).toEqual([label + value + '元', both ? 2 : 1])
        undoPage()
        if (both && action === 'fix') undoPage()
        expect(body.innerHTML).toBe(html.replace('10元', value + '元'))
      })
    }
  }
}

for (const mode of ['只追加', '选删重输', '选删后撤回删除', '直接替换撤回'] as const) {
  it('转载去掉相邻数字后' + mode + '再单撤', async () => {
    const html = '<p>原价2<strong>10元</strong></p>'
    const { body } = await open(html, [fix('原价2', '原价')])
    applyRest('fix', 0)
    editPrice(body.firstElementChild!, mode)
    act(() => publish.checkActions!.undo(0))
    const allowed = mode !== '选删重输'
    expect(body.innerHTML).toBe((allowed ? html : html.replace('2', '')).replace('元', '元' + extraPrice))
    expect(publish.proofreadAppliedCount).toBe(allowed ? 0 : 1)
  })
}

for (const action of ['fix', 'fixAll'] as const) {
  for (const edit of ['手改', '重填', '分行', '未改', '撤回旁段']) {
    it('转载' + edit + '再' + action + '不能让手填价多一位', async () => {
      const br = edit === '分行' ? '<br>' : ''
      const html = '<p>原价' + br + '<strong>10元</strong></p><p>旁段</p>'
      const { body } = await open(html, [fix('原价', '原价1', '原价'), absentFix])
      const p = body.querySelector('p')!
      const price = edit === '重填' || edit === '未改' ? '10' : '15'
      if (edit !== '未改') {
        changePrice(p, p.querySelector('strong')!.firstChild as Text, 0, 2, price)
        fireEvent.focusOut(p)
      }
      if (edit === '撤回旁段') {
        editParagraph(body, 1, '新字')
        undoPage()
      }
      applyRest(action, 0)
      const allowed = edit === '分行' || edit === '未改'
      expect(body.innerHTML).toBe((allowed ? html.replace('原价', '原价1') : html).replace('10元', price + '元'))
      expect(publish.proofreadAppliedCount).toBe(allowed ? 1 : 0)
    })
  }
}

// 按实际正文核对单撤。另一项校对可能补了数字，也可能删掉了两段数字之间的字。
const addDigit = fix('原价', '原价2')
const dropGap = fix('为', '')
for (const [line, fixes, fixed, undone, joined] of [
  ['原价<strong>10元</strong>', [addDigit], '原价210元', '原价10元', true],
  ['原价<strong>为10元</strong>', [dropGap, addDigit], '原价210元', '原价10元', true],
  ['原价<strong>为10元</strong>', [addDigit, dropGap], '原价210元', '原价2为10元', true],
  ['原价2<strong>为10元</strong>', [dropGap, fix('原价2', '原价')], '原价10元', '原价210元', true],
  ['原价<strong>.10元</strong>', [addDigit], '原价2.10元', '原价.10元', true],
  ['原价<br><strong>10元</strong>', [addDigit], '原价210元', '原价10元', false],
] as const) {
  for (const mode of ['选删重输', '只追加', '选删后撤回删除', '直接替换撤回'] as const) {
    it('转载' + line + ' ' + mode + '再单撤' + fixes[fixes.length - 1].wrong, async () => {
      const html = '<p>' + line + '</p>'
      const { body } = await open(html, [...fixes])
      if (fixes.length === 1) applyRest('fix', 0)
      else applyRest('fixAll', 0)
      expect(body.textContent).toBe(fixed)
      const snapshot = body.innerHTML
      editPrice(body.firstElementChild!, mode)
      if (fixes.length === 1) act(() => publish.checkActions!.undo(0))
      else act(() => publish.checkActions!.undo(1))
      const blocked = joined && mode === '选删重输'
      expect(body.textContent).toBe((blocked ? fixed : undone) + extraPrice)
      expect(publish.proofreadAppliedCount).toBe(fixes.length - (blocked ? 0 : 1))
      if (!blocked) undoPage()
      undoPage()
      expect(body.innerHTML).toBe(snapshot)
      undoPage()
      expect(body.innerHTML).toBe(html)
      expect(publish.canUndo).toBe(false)
    })
  }
}

function erasePriceDigit(p: Element, node: Text, at: number) {
  expect(at).toBeGreaterThanOrEqual(0)
  fireEvent.click(p)
  const selection = window.getSelection()!
  selection.collapse(node, at + 1)
  const input = { inputType: 'deleteContentBackward', bubbles: true }
  fireEvent.keyDown(p, { key: 'Backspace' })
  fireEvent(p, new InputEvent('beforeinput', { ...input, cancelable: true }))
  node.deleteData(at, 1)
  fireEvent.input(p, input)
  selection.removeAllRanges()
  fireEvent.focusOut(p)
}


// 手动减位时，剩余数字的字面和端点可能都没变。逐条改正、全部改正和单撤都要保护整笔数值。
for (const [price, deleted, gap, protect] of [
  ['150', '0', '', true], ['１５０', '０', '', true], ['15.0', '0', '', true],
  ['1,500', '0', '', true], ['150', '0', '<br>', false], ['15元，原有30', '0', '', false],
] as const) {
  for (const reverse of [false, true]) {
    for (const action of ['fix', 'fixAll', 'undo'] as const) {
      it('转载手删末位保留整笔价格 ' + price + gap + ' ' + action + reverse, async () => {
        const fixes = [addDigit, dropGap]
        const html = '<p>原价<strong>为' + gap + price + '元</strong></p>'
        const { body } = await open(html, reverse ? fixes.reverse() : fixes)
        if (action === 'undo') {
          applyRest('fixAll', 0, 1)
          expect(publish.proofreadAppliedCount).toBe(2)
        }
        const p = body.firstElementChild!
        const node = p.querySelector('strong')!.lastChild as Text
        const at = node.data.lastIndexOf(deleted)
        erasePriceDigit(p, node, at)
        if (action === 'undo') act(() => publish.checkActions!.undo(1))
        else applyRest(action, 0, 1)
        const both = action === 'undo' ? protect : !protect
        const expected = both ? '原价2' : reverse ? '原价' : '原价2为'
        expect([p.textContent, publish.proofreadAppliedCount]).toEqual([expected + price.slice(0, -1) + '元', both ? 2 : 1])
      })
    }
  }
}

// 校对项本身的数字虽没变，用户删除相邻末位后，整笔金额已经是手填价。
for (const [word, digits, tail, gap] of [
  ['为15', '15', '0', ''], ['为一', '15', '0', ''], ['为１５', '１５', '０', ''],
  ['为15', '15', '0', '<br>'], ['为15', '15', '0', '元，另有'],
] as const) {
  for (const remove of [false, true]) {
    for (const action of ['fix', 'fixAll', 'undo'] as const) {
      it('转载校对数字后手删末位 ' + word + gap + action + remove, async () => {
        const html = '<p>原价<strong>' + word + gap + tail + '元</strong></p>'
        const { body } = await open(html, [fix(word, digits), addDigit])
        applyRest('fix', 0)
        expect(publish.proofreadAppliedCount).toBe(1)
        if (action === 'undo') {
          applyRest('fix', 1)
          expect(publish.proofreadAppliedCount).toBe(2)
        }
        const p = body.firstElementChild!
        if (remove) {
          const node = p.querySelector('strong')!.lastChild as Text
          erasePriceDigit(p, node, node.data.lastIndexOf(tail))
        }
        if (action === 'undo') act(() => publish.checkActions!.undo(1))
        else applyRest(action, 1)
        const protect = remove && !gap
        const both = action === 'undo' ? protect : !protect
        const expected = (both ? '原价2' : '原价') + digits + gap.replace('<br>', '') + (remove ? '' : tail) + '元'
        expect([p.textContent, publish.proofreadAppliedCount]).toEqual([expected, both ? 2 : 1])
      })
    }
  }
}

// 校对仅删标点也会合成一笔新金额。保护其中任意手改，包括整撤旁段后字面相同的重输。
for (const [original, first, edit, protect] of [
  ['15，0元', fix('，', ''), '删位', true],
  ['１５，０元', fix('，', ''), '删位', true],
  ['15，0元', fix('，', ''), '保留', false],
  ['15，元，另有0元', fix('，元，', '元，'), '删位', false],
  ['为一元', fix('为一', '15'), '重输', true],
  ['为一元', fix('为一', '15'), '保留', false],
] as const) {
  for (const viaPage of [false, true]) {
    for (const action of ['fix', 'fixAll', 'undo'] as const) {
      it('转载数值重放 ' + original + edit + action + viaPage, async () => {
        const html = '<p>原价<strong>' + original + '</strong></p><p>旁段</p>'
        const { body } = await open(html, [first, addDigit])
        applyRest('fix', 0)
        expect(publish.proofreadAppliedCount).toBe(1)
        if (action === 'undo') {
          applyRest('fix', 1)
          expect(publish.proofreadAppliedCount).toBe(2)
        }
        const p = body.firstElementChild!
        const price = p.querySelector('strong')!
        if (edit === '删位') {
          const node = price.lastChild as Text
          erasePriceDigit(p, node, node.data.search(/[0０]/))
        } else if (edit === '重输') {
          changePrice(p, price.firstChild as Text, 0, 2, '15')
          fireEvent.focusOut(p)
        }
        const saved = price.textContent
        if (viaPage) {
          editParagraph(body, 1, '新字')
          undoPage()
          expect(body.lastElementChild!.textContent).toBe('旁段')
        }
        if (action === 'undo') act(() => publish.checkActions!.undo(1))
        else applyRest(action, 1)
        const both = action === 'undo' ? protect || viaPage : !protect
        expect([body.firstElementChild!.textContent, publish.proofreadAppliedCount])
          .toEqual([(both ? '原价2' : '原价') + saved, both ? 2 : 1])
      })
    }
  }
}


for (const remove of [false, true]) {
  it('校对删掉分隔符后，单撤前缀时核对整笔数字 ' + remove, async () => {
    const { body } = await open('<p>商品2为<strong>15，0元</strong></p>', [fix('，', ''), dropGap])
    applyRest('fix', 0)
    applyRest('fix', 1)
    const p = body.firstElementChild!
    expect(p.textContent).toBe('商品2150元')
    if (remove) erasePriceDigit(p, p.querySelector('strong')!.lastChild as Text, 0)
    act(() => publish.checkActions!.undo(1))
    expect([p.textContent, publish.proofreadAppliedCount])
      .toEqual(remove ? ['商品215元', 2] : ['商品2为150元', 1])
  })
}

// 一次手改会改变整页历史的恢复路径。前后夹着无关修改时，也要保留同文重输的事实。
for (const action of ['fix', 'fixAll'] as const) {
  for (const history of ['手改', '手改再整撤', '连续整撤', '先校对再手改', '多次重建']) {
    for (const mode of ['重填末位', '重输', '逐字退格重输', '原生撤销', '续写后重输', '未重输']) {
      it('混合历史保护已校对价格 ' + history + mode + action, async () => {
        const { body } = await open('<p>原价<strong>为一元</strong></p><p>旁段</p>', [fix('为一', '12'), addDigit])
        if (history === '手改') editParagraph(body, 1, '甲')
        applyRest('fix', 0)
        if (history !== '手改') editParagraph(body, 1, '甲')
        const undoAside = () => {
          editParagraph(body, 1, '乙')
          undoPage()
          expect(body.lastElementChild!.textContent).toBe('甲')
        }
        if (history === '连续整撤' || history === '多次重建') undoAside()
        const p = body.firstElementChild!
        const append = mode === '续写后重输'
        if (mode === '重填末位') {
          const digits = p.querySelector('strong')!.firstChild as Text
          changePrice(p, digits, 1, 1, '2')
          fireEvent.focusOut(p)
        } else if (mode !== '未重输') {
          const input = mode === '原生撤销' ? '退格后撤回删除'
            : mode === '逐字退格重输' ? mode : append ? '先续写再选删重输' : '选删重输'
          editPrice(p, input, !append)
          if (!append) fireEvent.focusOut(p)
        }
        if (history !== '先校对再手改') undoAside()
        if (history === '多次重建') undoAside()
        applyRest(action, 1)
        const allow = mode === '未重输' || mode === '原生撤销'
        expect([body.firstElementChild!.textContent, publish.proofreadAppliedCount])
          .toEqual([(allow ? '原价212元' : '原价12元') + (append ? extraPrice : ''), allow ? 2 : 1])
      })
    }
  }
}

for (const nested of [false, true]) {
  for (const aside of [false, true]) {
    for (const [price, suffix, retype, restored] of [
      ['15', '元', false, true],
      ['１５', '元，另收3元', false, true],
      ['15', '0元', false, false],
      ['15', '元', true, false],
    ] as const) {
      it('同一节点价格纯续写和重填的单撤 ' + [nested, aside, price, suffix, retype].join('/'), async () => {
        const markup = nested ? '<strong>10</strong>' : '10'
        const { body } = await open('<p>原价' + markup + '</p><p>旁段</p>', [fix('10', price)])
        applyRest('fix', 0)
        const p = body.firstElementChild!
        const parent = p.querySelector('strong') ?? p
        const digits = Array.from(parent.childNodes).find(node => node.nodeValue === price) as Text
        expect(digits).toBeDefined()
        if (retype) changePrice(p, digits, 0, price.length, price)
        changePrice(p, digits, price.length, 0, suffix)
        fireEvent.focusOut(p)
        if (aside) editParagraph(body, 1, '新旁段')
        act(() => publish.checkActions!.undo(0))
        expect([p.textContent, publish.proofreadAppliedCount])
          .toEqual(['原价' + (restored ? '10' : price) + suffix, restored ? 0 : 1])
        expect(body.lastElementChild!.textContent).toBe(aside ? '新旁段' : '旁段')
      })
    }
  }
}

for (const action of ['fix', 'fixAll'] as const) {
  for (const retype of [false, true]) {
    for (const scripted of ['²', '₂']) {
      it('上下标分段校对后保留手填金额 ' + [action, retype, scripted].join('/'), async () => {
        const { body } = await open('<p><strong>每平米售价15</strong>元</p><p>旁段</p>', [
          fix('每平米售价15', '每m' + scripted + '售价15'), fix('元', '0元'),
        ])
        applyRest('fix', 0)
        const p = body.firstElementChild!
        const price = p.querySelector('strong')!
        expect(price.childNodes.length).toBe(3)
        if (retype) {
          const node = price.lastChild as Text
          changePrice(p, node, node.length - 2, 2, '15')
          fireEvent.focusOut(p)
        }
        editParagraph(body, 1, '另段')
        undoPage()
        expect(body.lastElementChild!.textContent).toBe('旁段')
        applyRest(action, 1)
        expect([body.firstElementChild!.textContent, publish.proofreadAppliedCount])
          .toEqual(retype ? ['每m2售价15元', 1] : ['每m2售价150元', 2])
      })
    }
  }
}
