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
const anchor = '  }, [ctl, publishJobId])'
const core = between(source, 'const SUPERSCRIPT_MAP', 'const REJECT_NOTE_MAX_RUNES') +
  between(source, 'function escapeHtml(', 'const FOOTER_MARKER').replace('export function', 'function') +
  between(source, 'function stripInternalSiteFooterMarker(', 'function isTemplateFooterImageUrl(') +
  between(source, 'function replaceTextInContent(', 'function readPublishJobParam(') +
  between(source, anchor, '  // 全局 Cmd').slice(anchor.length) +
  between(source, '  const reprintCheckState:', '  const hasBlockRisk =') +
  between(source, '  const buildDraftPayload =', '  // 9. ')
const hooks = stripTypeScriptTypes(core) + '\nreturn { checkState, checkActions, undoInlineEdit, buildDraftPayload }'

function editor(html, fixes) {
  const root = new Part('div')
  root.innerHTML = html
  const model = { undoStack: [], reprintFixesDone: {} }
  const set = key => update => { model[key] = typeof update === 'function' ? update(model[key]) : update }
  const warnings = []
  const deps = {
    document, NodeFilter: { SHOW_TEXT: 4 }, contentRef: { current: root }, scrollRef: { current: null },
    reprint: { can_edit: true, article_check: { status: 'done', fixes } }, publishJobId: 17, hasArticle: true,
    useMemo: fn => fn(), useCallback: fn => fn, setUndoStack: set('undoStack'), setReprintFixesDone: set('reprintFixesDone'),
    ctl: null, state: {}, setHasBodyEdited() {}, flushInlineEdit() {}, scrubTransientMarksAfterUndo() {},
    toast: (text, type) => { if (type === 'warning') warnings.push(text) },
    hasInlineDomEditRef: { current: false }, localBodyEditedRef: { current: false },
    restoredBodyEditedRef: { current: false }, evictedInlineEditRef: { current: false },
    companyDirtyRef: { current: false }, blocksRemoved: 0, coverUrl: '', sourceName: '', categoryKey: '',
    confirmTags: null, sanitizePublishTags: t => t,
  }
  const render = Function(...Object.keys(deps), 'undoStack', 'reprintFixesDone', hooks)
  const draw = () => render(...Object.values(deps), model.undoStack, model.reprintFixesDone)
  function snapshot() {
    const { checkState, buildDraftPayload } = draw()
    const { content_html, proofread_applied } = buildDraftPayload()
    return [content_html, proofread_applied, checkState.fixes.map(f => f.done)]
  }
  return { root, warnings, snapshot, draw }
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
