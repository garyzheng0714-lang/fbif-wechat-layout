import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'

function between(source, start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, `Missing source boundary ${start} … ${end}`)
  return source.slice(from, to)
}

// 最小合成 DOM，支持这些用例要求的文本、段落、上下标、节点身份及整棵子树重建。
class Part {
  constructor(tag, text = null) {
    this.tag = tag
    this.nodeValue = text
    this.childNodes = []
    this.parentNode = null
  }
  get firstChild() { return this.childNodes[0] ?? null }
  get nextSibling() {
    const all = this.parentNode?.childNodes ?? []
    return all[all.indexOf(this) + 1] ?? null
  }
  removeChild(child) {
    assert.equal(child.parentNode, this)
    this.childNodes.splice(this.childNodes.indexOf(child), 1)
    child.parentNode = null
    return child
  }
  appendChild(child) {
    child.parentNode?.removeChild(child)
    this.childNodes.push(child)
    child.parentNode = this
    return child
  }
  replaceChild(next, old) {
    const i = this.childNodes.indexOf(old)
    this.removeChild(old)
    const parts = next.tag === '#fragment' ? [...next.childNodes] : [next]
    for (const child of parts) {
      child.parentNode?.removeChild(child)
      child.parentNode = this
    }
    this.childNodes.splice(i, 0, ...parts)
    return old
  }
  get innerHTML() {
    return this.childNodes.map(n => n.nodeValue ?? ('<' + n.tag + '>' + n.innerHTML + '</' + n.tag + '>')).join('')
  }
  set innerHTML(value) {
    while (this.firstChild) this.removeChild(this.firstChild)
    let current = this
    for (const token of value.match(/<\/?(?:p|sub|sup)>|[^<]+/g) ?? []) {
      if (token.startsWith('</')) current = current.parentNode
      else if (token.startsWith('<')) current = current.appendChild(new Part(token.slice(1, -1)))
      else current.appendChild(new Part('#text', token))
    }
    assert.equal(current, this)
  }
  cloneNode(deep) {
    const clone = new Part(this.tag, this.nodeValue)
    if (deep) for (const child of this.childNodes) clone.appendChild(child.cloneNode(true))
    return clone
  }
  isEqualNode(other) {
    return this.tag === other.tag && this.nodeValue === other.nodeValue && this.innerHTML === other.innerHTML
  }
}

const document = {
  createElement: tag => new Part(tag),
  createDocumentFragment: () => new Part('#fragment'),
  createTextNode: t => new Part('#text', t),
  createTreeWalker(root, filter) {
    const walk = part => part.childNodes.flatMap(n => [n, ...walk(n)])
    const list = walk(root).filter(n => filter !== 4 || n.tag === '#text')
    return { nextNode: () => list.shift() ?? null }
  },
}

const source = readFileSync(new URL('../src/editor/site-publish.ts', import.meta.url), 'utf8')
const inline = between(source, '  // 6. 轻编辑撤销栈', '  // 全局 Cmd')
const editName = inline.match(/const (\w+) = useCallback\(\(prevHtml: string, kind: 'text' \| 'delete'\)/)[1]
const core = between(source, 'const SUPERSCRIPT_MAP', 'const REJECT_NOTE_MAX_RUNES') +
  between(source, 'function escapeHtml(', 'const FOOTER_MARKER').replace('export function', 'function') +
  between(source, 'function stripInternalSiteFooterMarker(', 'function isTemplateFooterImageUrl(') +
  between(source, 'function replaceTextInContent(', 'function readPublishJobParam(') +
  between(source, '  // 自动转载校对状态', '  // 弹窗状态') + inline +
  between(source, '  const reprintCheckState:', '  const hasBlockRisk =') +
  between(source, '  const buildDraftPayload =', '  // 9. ') +
  between(source, '  const transferRef =', '  // 13. ')
const hooks = stripTypeScriptTypes(core) +
  '\nreturn { checkState, checkActions, undoInlineEdit, buildDraftPayload, undoStack, onEdit: ' + editName + ' }'

function editor(html, fixes) {
  const root = new Part('div')
  root.innerHTML = html
  // 状态更新等下次渲染才生效，同一轮的事件共享 ref。
  const slots = []
  const pending = []
  let cursor, provider
  function useState(initial) {
    const i = cursor++
    if (i === slots.length) slots.push(initial)
    return [slots[i], update => pending.push(() => {
      slots[i] = typeof update === 'function' ? update(slots[i]) : update
    })]
  }
  const warnings = []
  const deps = {
    document, NodeFilter: { SHOW_TEXT: 4 }, contentRef: { current: root }, scrollRef: { current: null },
    reprint: { can_edit: true, blocks: [{ html }], article_check: { status: 'done', fixes } },
    publishJobId: 17, hasArticle: true, channel: 'ft', state: {},
    useState, useRef: current => useState({ current })[0], useMemo: fn => fn(), useCallback: fn => fn, useEffect: fn => fn(),
    ctl: { setExternalArticleSource: fn => { provider = fn }, currentArticleUrl: () => '' },
    extractBlocksFromSiteContent: el => [{ html: el.innerHTML }],
    flushInlineEdit() {}, scrubTransientMarksAfterUndo() {},
    toast: (text, type) => { if (type === 'warning') warnings.push(text) },
    companyDirtyRef: { current: false }, coverUrl: '', sourceName: '', categoryKey: '',
    confirmTags: null, sanitizePublishTags: t => t,
  }
  const render = Function(...Object.keys(deps), hooks)
  function draw() {
    for (const apply of pending.splice(0)) apply()
    cursor = 0
    return render(...Object.values(deps))
  }
  function edit(next, kind) {
    const { onEdit } = draw()
    const prev = root.innerHTML
    root.innerHTML = next
    onEdit(prev, kind)
  }
  function transfer() {
    const state = provider()
    const { input } = state.buildInput()
    return [state.hasBodyEdited, input.payload.blocks[0].html, input.textFixes?.length ?? 0]
  }
  function snapshot() {
    const { checkState, buildDraftPayload } = draw()
    const { content_html, proofread_applied } = buildDraftPayload()
    return [content_html, proofread_applied, checkState.fixes.map(f => f.done)]
  }
  return { root, warnings, snapshot, draw, edit, transfer }
}

test('批量修正上下标后仅撤首项，保留重复内容、第二项和后来追加的正文', () => {
  const html = '<p>H<sub>2</sub>O</p><p>H2O 与 10^7</p>'
  const e = editor(html, [{ wrong: 'H2O', correct: 'H₂O' }, { wrong: '10^7', correct: '10⁷' }])
  e.draw().checkActions.fixAll()
  e.root.appendChild(document.createTextNode('续写'))
  const both = '<p>H<sub>2</sub>O</p><p>H<sub>2</sub>O 与 10<sup>7</sup></p>续写'
  assert.deepEqual(e.snapshot(), [both, 2, [true, true]])
  e.draw().checkActions.undo(0)
  assert.deepEqual(e.snapshot(), ['<p>H<sub>2</sub>O</p><p>H2O 与 10<sup>7</sup></p>续写', 1, [false, true]])
  assert.equal(e.draw().undoInlineEdit(), true)
  assert.deepEqual(e.snapshot(), [both, 2, [true, true]])
  // 整体恢复会换掉实际节点。不能在同文异处猜测位置。
  e.draw().checkActions.undo(1)
  assert.equal(e.warnings.length, 1)
  assert.deepEqual(e.snapshot(), [both, 2, [true, true]])
})

test('全局撤销整批时只清掉本批的完成项，未命中项不计数', () => {
  const e = editor('甲乙丙', [{ wrong: '甲', correct: 'A' }, { wrong: '乙', correct: 'B' }, { wrong: '丁', correct: 'D' }])
  e.draw().checkActions.fix(0)
  e.draw().checkActions.fixAll()
  assert.deepEqual(e.snapshot(), ['AB丙', 2, [true, true, false]])
  assert.ok(e.draw().undoInlineEdit())
  assert.deepEqual(e.snapshot(), ['A乙丙', 1, [true, false, false]])
  assert.ok(e.draw().undoInlineEdit())
  assert.deepEqual(e.snapshot(), ['甲乙丙', 0, [false, false, false]])
})

test('删除型改法可精确还原，改动过的下标不允许被整篇回退覆盖', () => {
  const e = editor('删水', [{ wrong: '删', correct: '' }, { wrong: '水', correct: 'H₂O' }])
  e.draw().checkActions.fix(0)
  e.draw().checkActions.fix(1)
  e.draw().checkActions.undo(0)
  assert.deepEqual(e.snapshot(), ['删H<sub>2</sub>O', 1, [false, true]])
  e.root.childNodes.find(n => n.tag === 'sub').firstChild.nodeValue = '3'
  e.draw().checkActions.undo(1)
  assert.deepEqual(e.snapshot(), ['删H<sub>3</sub>O', 1, [false, true]])
  assert.equal(e.warnings.length, 1)
})

const pair = [{ wrong: '甲', correct: 'A' }, { wrong: '乙', correct: 'B' }]

test('同一轮连续修正两处，全局撤销只退回第二处及其计数', () => {
  const e = editor('甲乙', pair)
  const { checkActions } = e.draw()
  checkActions.fix(0)
  checkActions.fix(1)
  assert.deepEqual(e.snapshot(), ['AB', 2, [true, true]])
  assert.ok(e.draw().undoInlineEdit())
  assert.deepEqual(e.snapshot(), ['A乙', 1, [true, false]])
})

test('同轮重复修正和批改跳过已完成项，逐项撤销和连续全局撤销读取最新记录', () => {
  const e = editor('甲甲乙', pair)
  const { checkActions, undoInlineEdit } = e.draw()
  checkActions.fix(0)
  checkActions.fix(0)
  checkActions.fixAll()
  assert.equal(e.root.innerHTML, 'A甲B')
  checkActions.undo(0)
  assert.equal(e.root.innerHTML, '甲甲B')
  assert.ok(undoInlineEdit())
  assert.equal(e.root.innerHTML, 'A甲B')
  assert.ok(undoInlineEdit())
  assert.deepEqual(e.snapshot(), ['A甲乙', 1, [true, false]])
})

test('重绘前删段和校对，草稿与转稿同步读取完成表和撤销结果', () => {
  const html = '<p>旧段</p>甲乙'
  const e = editor(html, pair)
  const { onEdit, checkActions, buildDraftPayload, undoInlineEdit } = e.draw()
  e.root.innerHTML = '甲乙'
  onEdit(html, 'delete')
  checkActions.fix(0)
  const draft = buildDraftPayload()
  assert.deepEqual([draft.content_html, draft.blocks_removed, draft.proofread_applied], ['A乙', 1, 1])
  assert.deepEqual(e.transfer(), [true, 'A乙', 0])
  assert.ok(undoInlineEdit())
  assert.ok(undoInlineEdit())
  checkActions.fix(1)
  assert.deepEqual(e.transfer(), [false, html, 1])
  assert.deepEqual(e.snapshot(), ['<p>旧段</p>甲B', 1, [false, true]])
})

for (const action of ['fix', 'fixAll', 'undo']) {
  test('第 31 步 ' + action + ' 挤出删段记录，全局撤销后转稿仍保留删段', () => {
    const n = action === 'undo' ? 29 : 30
    const body = '<p>' + '甲'.repeat(n) + '</p>'
    const e = editor('<p>旧段</p>' + body, Array(n).fill(pair[0]))
    e.edit(body, 'delete')
    for (let i = 0; i < 29; i++) e.draw().checkActions.fix(i)
    assert.equal(e.draw().undoStack[0].kind, 'delete')
    const { checkActions } = e.draw()
    if (action === 'fixAll') checkActions.fixAll()
    else if (action === 'fix') checkActions.fix(29)
    else checkActions.undo(28)
    assert.equal(e.draw().undoStack.length, 30)
    assert.ok(e.draw().undoInlineEdit())
    const expected = '<p>' + 'A'.repeat(29) + (n === 30 ? '甲' : '') + '</p>'
    const draft = e.draw().buildDraftPayload()
    assert.deepEqual([draft.content_html, draft.blocks_removed, draft.proofread_applied], [expected, 1, 29])
    assert.deepEqual(e.transfer(), [true, expected, 0])
  })
}

test('15 对修正和逐项撤销挤出手改文字，撤完 30 步转稿也不能退回原稿', () => {
  const e = editor('旧文甲', [pair[0]])
  e.edit('手改甲', 'text')
  for (let i = 0; i < 15; i++) {
    e.draw().checkActions.fix(0)
    e.draw().checkActions.undo(0)
  }
  for (let i = 0; i < 30; i++) {
    assert.ok(e.draw().undoInlineEdit())
    if (i === 1) assert.deepEqual(e.transfer(), [true, '手改甲', 0])
  }
  assert.equal(e.draw().undoInlineEdit(), false)
  assert.deepEqual(e.snapshot(), ['手改甲', 0, [false]])
  assert.deepEqual(e.transfer(), [true, '手改甲', 0])
})

test('手编仅挤出校对记录，撤销手编后仍用原始块与校对列表转稿', () => {
  const html = '甲'.repeat(30)
  const e = editor(html, Array(30).fill(pair[0]))
  for (let i = 0; i < 30; i++) e.draw().checkActions.fix(i)
  e.edit(e.root.innerHTML + '续写', 'text')
  assert.ok(e.draw().undoInlineEdit())
  assert.deepEqual(e.transfer(), [false, html, 30])
})
