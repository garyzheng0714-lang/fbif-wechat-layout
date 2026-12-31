import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixHtmlLines, locate } from '../../public/js/text-fixes.js'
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
    this.style = { outline: '', outlineOffset: '' }
    this.childNodes = []
    this.parentNode = null
  }
  get nodeName() { return this.tag.startsWith('#') ? this.tag : this.tag.split(' ')[0].toUpperCase() }
  get textContent() { return this.nodeValue ?? this.childNodes.map(n => n.textContent).join('') }
  scrollIntoView() {}
  getAttribute(key) { return key === 'class' ? this.classes ?? null : null }
  setAttribute(key, value) { assert.equal(key, 'class'); this.classes = value }
  removeAttribute(key) { if (key === 'class') delete this.classes }
  get classList() {
    const values = (this.classes || '').split(/\s+/).filter(Boolean)
    return {
      add: name => { this.classes = [...new Set([...values, name])].join(' ') },
      remove: (...names) => { this.classes = values.filter(value => !names.includes(value)).join(' ') },
    }
  }
  querySelectorAll(selector) {
    const selectors = selector.split(/,\s*/)
    return this.childNodes.flatMap(n => {
      const match = selectors.includes(n.nodeName.toLowerCase()) ||
        (n.classes || '').split(' ').some(name => selectors.includes('.' + name))
      return [...(match ? [n] : []), ...n.querySelectorAll(selector)]
    })
  }
  get firstChild() { return this.childNodes[0] ?? null }
  get previousSibling() {
    const all = this.parentNode?.childNodes ?? []
    return all[all.indexOf(this) - 1] ?? null
  }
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
    return this.childNodes.map(n => {
      if (n.tag === 'br' || n.tag.startsWith('img ')) return '<' + n.tag + '>'
      const cls = n.classes == null ? '' : ' class="' + n.classes + '"'
      return n.nodeValue ?? ('<' + n.tag + cls + '>' + n.innerHTML + '</' + n.tag + '>')
    }).join('')
  }
  set innerHTML(value) {
    while (this.firstChild) this.removeChild(this.firstChild)
    let current = this
    for (const token of value.match(/<\/?(?:p|sub|sup|video|table|tbody|tr|th|td)(?: class="[^"]*")?>|<br>|<img [^>]+>|[^<]+/g) ?? []) {
      if (token === '<br>' || token.startsWith('<img ')) current.appendChild(new Part(token.slice(1, -1)))
      else if (token.startsWith('</')) current = current.parentNode
      else if (token.startsWith('<')) {
        const [, tag, classes] = token.match(/^<(\w+)(?: class="([^"]*)")?>$/)
        current = current.appendChild(new Part(tag))
        current.classes = classes
      } else current.appendChild(new Part('#text', token))
    }
    assert.equal(current, this)
  }
  normalize() {
    let last
    for (const child of this.childNodes.slice()) {
      if (child.tag === '#text' && (!child.nodeValue || last?.tag === '#text')) {
        if (child.nodeValue) last.nodeValue += child.nodeValue
        this.removeChild(child)
      } else {
        child.normalize()
        last = child
      }
    }
  }
  cloneNode(deep) {
    const clone = new Part(this.tag, this.nodeValue)
    clone.classes = this.classes
    if (deep) for (const child of this.childNodes) clone.appendChild(child.cloneNode(true))
    return clone
  }
  isEqualNode(other) {
    return this.tag === other.tag && this.nodeValue === other.nodeValue && this.innerHTML === other.innerHTML
  }
}

const document = {
  createElement(tag) {
    if (tag !== 'template') return new Part(tag)
    const content = new Part('#fragment')
    return {
      content,
      get innerHTML() { return content.innerHTML },
      set innerHTML(value) { content.innerHTML = value },
    }
  },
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
  between(source, 'function scrollAndFlashText(', 'function readPublishJobParam(') +
  between(source, 'function scrubTransientMarksAfterUndo(', 'export function useSitePublish(') +
  between(source, '  // 自动转载校对状态', '  // 弹窗状态') + inline +
  between(source, '  const reprintCheckState:', '  const hasBlockRisk =') +
  between(source, '  const buildDraftPayload =', '  // 9. ') +
  between(source, '  const transferRef =', '  // 13. ')
// 在宿主加载转载正文的位置建立初始绑定。旧实现没有该步骤。
const initialize = source.includes('reprintOriginsRef.current = bindReprintSource(contentRef.current)')
  ? '\nif (!reprintOriginsRef.current) reprintOriginsRef.current = bindReprintSource(contentRef.current)\n'
  : ''
const hooks = stripTypeScriptTypes(core + initialize) +
  '\nreturn { checkState, checkActions, undoInlineEdit, buildDraftPayload, undoStack, hasBodyEdited, onEdit: ' + editName + ' }'

function editor(html, fixes, blocks = [{ html }], extract = el => [{ html: el.innerHTML }]) {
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
  const timers = []
  const deps = {
    window: { setTimeout(fn, ms) { assert.equal(ms, 1800); timers.push(fn) } },
    document, NodeFilter: { SHOW_TEXT: 4 }, contentRef: { current: root }, scrollRef: { current: null },
    reprint: { job_id: 17, review_version: 'v1', can_edit: true, content_html: html, blocks, article_check: { status: 'done', fixes } },
    publishJobId: 17, hasArticle: true, stateArticleId: 0, channel: 'ft', state: {},
    useState, useRef: current => useState({ current })[0], useMemo: fn => fn(), useCallback: fn => fn, useEffect: fn => fn(),
    ctl: { fixHtmlLines, locateTextFix: locate, setExternalArticleSource: fn => { provider = fn }, currentArticleUrl: () => '' },
    extractBlocksFromSiteContent: extract,
    flushInlineEdit() {},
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
    const state = provider(deps.state)
    const { input } = state.buildInput()
    return [state.hasBodyEdited, input.payload.blocks[0].html, input.textFixes?.length ?? 0]
  }
  function snapshot() {
    const { checkState, buildDraftPayload } = draw()
    const { content_html, proofread_applied } = buildDraftPayload()
    return [content_html, proofread_applied, checkState.fixes.map(f => f.done)]
  }
  return { root, warnings, timers, snapshot, draw, edit, transfer, contentRef: deps.contentRef, provide: () => provider(deps.state) }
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

for (const action of ['fix', 'fixAll']) {
  const other = '<p>乙款净重100g</p>'
  const breaks = { LF: '\n', CRLF: '\r\n', CR: '\r', LS: '\u2028', PS: '\u2029' }
  for (const [kind, html, line = '\n'] of [
    ['段内换行', '<p>甲款净重\n100g</p>' + other],
    ['br', '<p>甲款净重<br>100g</p>' + other],
    ['分段', '<p>甲款净重</p><p>100g</p>' + other],
    ['表格', '<table><tbody><tr><th>甲款净重</th></tr><tr><td>100g</td></tr></tbody></table>' + other],
    ...Object.entries(breaks).map(([name, sep]) => [name, '<p>甲款净重' + sep + '100g，乙款净重１００g。</p>', sep]),
  ]) {
    test('甲款跨行证据与乙款单行证据重复时跳过 ' + kind + ' ' + action, () => {
      for (const evidence of ['净重' + line + '100g', '净重100g']) {
        for (const show of [false, true]) {
          const e = editor(html, [{ wrong: '100g', correct: '120g', evidence }])
          if (show) {
            e.draw().checkActions.show('fixes', 0)
            assert.equal(e.root.querySelectorAll('.ed-site-flash').length, 1)
          }
          e.draw().checkActions[action](0)
          assert.deepEqual(e.snapshot(), [html, 0, [false]])
          assert.equal(e.warnings.length, 1)
          assert.equal(e.draw().undoInlineEdit(), false)
          assert.equal(e.provide().hasBodyEdited, false)
          for (const expire of e.timers) expire()
          assert.equal(e.root.innerHTML, html)
        }
      }
    })
  }

  for (const [before, after] of [['净重', '含量'], ['含量', '净重']]) {
    test('原稿与手编稿各自核对跨行证据 ' + before + '→' + after + ' ' + action, () => {
      const html = '<p>甲款' + before + '</p><p>100g</p>' + other
      const e = editor(html, [{ wrong: '100g', correct: '120g', evidence: '净重100g' }])
      const state = e.draw()
      e.root.firstChild.firstChild.nodeValue = '甲款' + after
      state.onEdit(html, 'text')
      const edited = e.root.innerHTML
      e.draw().checkActions[action](0)
      assert.deepEqual(e.snapshot(), [edited, 0, [false]])
      assert.ok(e.draw().undoInlineEdit())
      assert.deepEqual(e.snapshot(), [html, 0, [false]])
    })
  }

  test('跳过歧义项，仍可修正和撤回有明确证据的单行项 ' + action, () => {
    const html = '<p>甲款净重\n100g，乙款净重１００g。</p>'
    const e = editor(html, [
      { wrong: '100g', correct: '120g', evidence: '净重\n100g' },
      { wrong: '100g', correct: '130g', evidence: '乙款净重100g' },
    ])
    applyPair(e, action)
    const once = [html.replace('１００g', '130g'), 1, [false, true]]
    assert.deepEqual(e.snapshot(), once)
    assert.equal(e.draw().undoStack.length, 1)
    e.draw().checkActions.undo(1)
    assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
    assert.ok(e.draw().undoInlineEdit())
    assert.deepEqual(e.snapshot(), once)
    assert.ok(e.draw().undoInlineEdit())
    assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
  })
}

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
  assert.deepEqual(e.transfer(), [true, html, 1])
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
  const html = Array.from({ length: 30 }, (_, i) => String.fromCharCode(0x4e30 + i)).join('')
  const e = editor(html, [...html].map(wrong => ({ wrong, correct: 'A' })))
  for (let i = 0; i < 30; i++) e.draw().checkActions.fix(i)
  e.edit(e.root.innerHTML + '续写', 'text')
  assert.ok(e.draw().undoInlineEdit())
  assert.deepEqual(e.transfer(), [true, html, 30])
})

function assertCurrentBlocks(e, html, applied) {
  const ext = e.provide()
  // 切号控制器只优先选取标记了正文变化的外部源。
  const handoff = ext?.hasBodyEdited && ext.buildInput()
  assert.ok(handoff)
  assert.deepEqual(handoff.input.payload.blocks, [{ html }])
  assert.deepEqual(handoff.rawUrlBlocks, [{ html }])
  assert.equal(handoff.input.textFixes, undefined)
  const draft = e.draw().buildDraftPayload()
  assert.deepEqual([draft.content_html, draft.proofread_applied, draft.blocks_removed], [html, applied, 0])
}

test('第 31 步手改挤出校对再撤销，两种修正顺序都要保留实际删字位置', () => {
  const extra = Array.from({ length: 28 }, (_, i) => ({ wrong: String.fromCharCode(0x4e30 + i), correct: 'x' }))
  const html = '<p>甲|乙</p><p>' + extra.map(f => f.wrong).join('') + '</p>'
  for (const [order, text] of [[[0, 1], '乙|'], [[1, 0], '乙|']]) {
    const e = editor(html, [{ wrong: '甲', correct: '乙' }, { wrong: '乙', correct: '' }, ...extra])
    const { checkActions, undoInlineEdit } = e.draw()
    for (const i of [...order, ...extra.map((_, j) => j + 2)]) checkActions.fix(i)
    const expected = '<p>' + text + '</p><p>' + 'x'.repeat(28) + '</p>'
    e.edit(expected + '续写', 'text')
    assert.equal(e.draw().undoStack.length, 30)
    assert.ok(undoInlineEdit())
    assertCurrentBlocks(e, expected, 30)
    for (let i = 0; i < 29; i++) assert.ok(undoInlineEdit())
    assert.equal(undoInlineEdit(), false)
    assert.equal(e.draw().buildDraftPayload().proofread_applied, 1)
    assert.equal(e.draw().hasBodyEdited, true)
    assert.equal(e.provide().hasBodyEdited, true)
  }
})

for (const [text, first, wrong, left, right] of [
  ['删甲删', { wrong: '删', correct: '' }, '删', '删甲', '甲删'],
  ['太早|太晚', { wrong: '太早', correct: '早' }, '太', '太早|晚', '早|太晚'],
]) {
  test('单撤首项与只改第二项应分别交接正确的中文删除位置 ' + text, () => {
    for (const undoFirst of [true, false]) {
      const e = editor('<p>' + text + '</p>', [first, { wrong, correct: '' }])
      const { checkActions } = e.draw()
      if (undoFirst) {
        checkActions.fixAll()
        checkActions.undo(0)
      } else checkActions.fix(1)
      assertCurrentBlocks(e, '<p>' + (undoFirst ? left : right) + '</p>', 1)
      assert.deepEqual(e.draw().checkState.fixes.map(f => f.done), [false, true])
    }
  })
}

test('无歧义时优先交接原块和已命中规则，保留媒体信息且不改动正文节点', () => {
  const html = '<p>饮用水和浓度</p><img alt="饮用水"><video></video>'
  const fixes = [
    { wrong: '饮用水', correct: 'H₂O', evidence: '水' },
    { wrong: '不存在', correct: '未命中', evidence: '' },
    { wrong: '浓度', correct: '10⁷', evidence: '浓度' },
  ]
  const blocks = [{ type: 'paragraph', text: '饮用水和浓度' }, { type: 'image', id: 'a' }, { type: 'video', id: 'b' }]
  const e = editor(html, fixes, blocks)
  const { checkActions, undoInlineEdit } = e.draw()
  assert.equal(e.provide().hasBodyEdited, false)
  checkActions.fix(2)
  checkActions.fixAll()
  const paragraph = e.root.firstChild
  const ext = e.provide()
  assert.ok(ext.hasBodyEdited)
  const { input, rawUrlBlocks } = ext.buildInput()
  assert.deepEqual(input.payload.blocks, blocks)
  assert.deepEqual(rawUrlBlocks, blocks)
  assert.deepEqual(input.textFixes, [fixes[0], fixes[2]])
  assert.equal(e.root.firstChild, paragraph)
  assert.equal(e.root.innerHTML, '<p>H<sub>2</sub>O和10<sup>7</sup></p><img alt="饮用水"><video></video>')
  assert.ok(undoInlineEdit())
  assert.deepEqual(ext.buildInput().input.textFixes, [fixes[2]])
  assert.ok(undoInlineEdit())
  assert.equal(e.provide().hasBodyEdited, false)
  assert.equal(ext.buildInput().input.textFixes, undefined)
})

test('位置有歧义时保留当前段落与媒体，提取不到块时不退回原稿', () => {
  const html = '<p>太早</p><video></video><p>太晚</p>'
  const fixes = [{ wrong: '太早', correct: '早' }, { wrong: '太', correct: '' }]
  const e = editor(html, fixes)
  const { checkActions } = e.draw()
  checkActions.fixAll()
  checkActions.undo(0)
  assertCurrentBlocks(e, '<p>太早</p><video></video><p>晚</p>', 1)
  const empty = editor(html, fixes, [{ html }], () => [])
  empty.draw().checkActions.fix(1)
  assert.equal(empty.provide().buildInput(), null)
})

test('中文重叠命中、原稿无法重放或当前内容另有变化时不猜位置', () => {
  const repeated = editor('哈哈哈', [{ wrong: '哈哈', correct: '好' }])
  repeated.draw().checkActions.fix(0)
  assertCurrentBlocks(repeated, '好哈', 1)
  const missing = editor('甲', pair, [])
  missing.draw().checkActions.fix(0)
  assertCurrentBlocks(missing, 'A', 1)
  const changed = editor('<p>甲</p><p>乙</p>', pair)
  changed.draw().checkActions.fix(0)
  changed.root.appendChild(document.createTextNode('续写'))
  assertCurrentBlocks(changed, '<p>A</p><p>乙</p>续写', 1)
})

test('删除让相邻中文拼出另一个候选时保留实际命中，不跨节点猜位置', () => {
  const e = editor('太过早|太早', [{ wrong: '过', correct: '' }, { wrong: '太早', correct: '早' }])
  e.draw().checkActions.fixAll()
  assertCurrentBlocks(e, '太早|早', 2)
})

test('撤完唯一校对后取消编辑标记，全局撤销该动作后恢复完成状态', () => {
  const e = editor('甲乙', pair)
  const { checkActions, undoInlineEdit } = e.draw()
  checkActions.fix(0)
  checkActions.undo(0)
  assert.equal(e.provide().hasBodyEdited, false)
  assert.equal(e.draw().hasBodyEdited, false)
  assert.ok(undoInlineEdit())
  assert.equal(e.provide().hasBodyEdited, true)
  assert.equal(e.draw().hasBodyEdited, true)
  assert.deepEqual(e.transfer(), [true, '甲乙', 1])
})

test('建议已换或正文已卸载时不发送错误的校对列表', () => {
  const fixes = [{ wrong: '甲', correct: 'A' }]
  const e = editor('甲', fixes)
  e.draw().checkActions.fix(0)
  fixes[0] = { wrong: '甲', correct: 'B' }
  assertCurrentBlocks(e, 'A', 1)
  e.contentRef.current = null
  assert.equal(e.provide().buildInput(), null)
})

for (const suffix of ['', '<p>乙太早</p>']) {
  test('单撤短词后再改长词，不能漏改或跳到下一段 ' + suffix, () => {
    const e = editor('<p>甲太早</p>' + suffix, [
      { wrong: '太', correct: '过', evidence: '甲太早' },
      { wrong: '太早', correct: '早', evidence: '甲太早' },
    ])
    e.draw().checkActions.fix(0)
    e.draw().checkActions.undo(0)
    e.draw().checkActions.fix(1)
    assert.deepEqual(e.snapshot(), ['<p>甲早</p>' + suffix, 1, [false, true]])
    assert.deepEqual(e.warnings, [])
  })
}

test('同段交错撤销不能吞掉另一处删除的定位节点', () => {
  for (const order of [[0, 1], [1, 0]]) {
    const e = editor('甲太早晚乙', [
      { wrong: '太', correct: '过' }, { wrong: '晚', correct: '' },
      { wrong: '太早晚', correct: '早' },
    ])
    const { checkActions } = e.draw()
    checkActions.fix(0)
    checkActions.fix(1)
    for (const i of order) checkActions.undo(i)
    assert.deepEqual(e.snapshot(), ['甲太早晚乙', 0, [false, false, false]])
    checkActions.fix(2)
    assert.deepEqual(e.snapshot(), ['甲早乙', 1, [false, false, true]])
  }
})

test('原块引擎会把相同校对定位到同一处，不能把漏改的稿件转出', () => {
  const html = '甲'.repeat(30)
  const e = editor(html, Array(30).fill(pair[0]))
  e.draw().checkActions.fixAll()
  e.edit(e.root.innerHTML + '续写', 'text')
  assert.ok(e.draw().undoInlineEdit())
  const { input } = e.provide().buildInput()
  assert.deepEqual(fixHtmlLines([html], Array(30).fill(pair[0])).lines, ['A' + '甲'.repeat(29)])
  assert.deepEqual(fixHtmlLines([input.payload.blocks[0].html], input.textFixes).lines, ['A'.repeat(30)])
  assertCurrentBlocks(e, 'A'.repeat(30), 30)
})

test('原块引擎跨标签、忽略空白和全半角时，不能把第二段校对错套到第一段', () => {
  for (const alias of ['CO<sub>2</sub>', 'ＣＯ２', 'CO 2']) {
    const html = '<p>' + alias + '</p><p>CO2</p>'
    const fixes = [{ wrong: 'CO2', correct: '二氧化碳' }]
    const e = editor(html, fixes)
    e.draw().checkActions.fix(0)
    assert.notEqual(fixHtmlLines([html], fixes).lines[0], e.root.innerHTML)
    assertCurrentBlocks(e, '<p>' + alias + '</p><p>二氧化碳</p>', 1)
  }
})

test('撤完校对仍有未登记的续写时交接当前正文', () => {
  const e = editor('甲乙', pair)
  e.draw().checkActions.fix(0)
  e.root.appendChild(document.createTextNode('续写'))
  e.draw().checkActions.undo(0)
  assertCurrentBlocks(e, '甲乙续写', 0)
})

for (const suffix of ['', '<p>产品价格过高影响销量</p>']) {
  test('单撤后再次校对跨过保留的词尾，只修改证据段内的差异 ' + suffix, () => {
    const html = '<p>原料价格过高拉升成本</p>' + suffix
    const e = editor(html, [
      { wrong: '原料价格', correct: '原材料价格', evidence: '原料价格过高' },
      { wrong: '过', correct: '偏', evidence: '价格过高拉升成本' },
      { wrong: '价格过高', correct: '价格较高', evidence: '价格过高拉升成本' },
    ])
    const { checkActions } = e.draw()
    checkActions.fix(0)
    checkActions.fix(1)
    checkActions.undo(1)
    checkActions.fix(2)
    assert.deepEqual(e.snapshot(), ['<p>原材料价格较高拉升成本</p>' + suffix, 2, [true, false, true]])
    checkActions.undo(0)
    assert.deepEqual(e.snapshot(), ['<p>原料价格较高拉升成本</p>' + suffix, 1, [false, false, true]])
    checkActions.undo(2)
    assert.deepEqual(e.snapshot(), [html, 0, [false, false, false]])
  })
}

test('不同段落的同词扩写按证据分别命中，不能再次扩写刚插入的文字', () => {
  const html = '<p>甲配料</p><p>乙配料</p>'
  for (const evidence of [['甲配料', '乙配料'], ['乙配料', '甲配料']]) {
    const e = editor(html, evidence.map(text => ({ wrong: '配料', correct: '配料表', evidence: text })))
    e.draw().checkActions.fixAll()
    assertCurrentBlocks(e, '<p>甲配料表</p><p>乙配料表</p>', 2)
    e.draw().checkActions.undo(0)
    e.draw().checkActions.undo(1)
    assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
  }
})

test('证据段有交叠且改动无法落在单个原文片段时，不能改到别段', () => {
  const e = editor('<p>甲乙同段</p><p>丙乙另段</p>', [
    { wrong: '甲', correct: '丙' },
    { wrong: '丙乙', correct: '丁', evidence: '丙乙同段' },
  ])
  e.draw().checkActions.fixAll()
  assert.deepEqual(e.snapshot(), ['<p>丙乙同段</p><p>丙乙另段</p>', 1, [true, false]])
})

for (const [html, rows, expected] of [
  ['<p>100g</p>', [['100', '1000', '100g'], ['g', '克', '100g']], '<p>1000克</p>'],
  ['<p>“营养”</p>', [['“营养”', '“健康”']], '<p>“健康”</p>'],
  ['<p>北\n京</p>', [['北\n京', '北京']], '<p>北京</p>'],
  ['<p>CAFE\u0301</p><p>Cafe</p>', [['Cafe', '咖啡']], '<p>CAFE\u0301</p><p>咖啡</p>'],
]) {
  test('用转稿引擎核对正文，避免相邻插入和归一化偏移 ' + JSON.stringify(html), () => {
    const e = editor(html, rows.map(([wrong, correct, evidence]) => ({ wrong, correct, evidence })))
    e.draw().checkActions.fixAll()
    assert.equal(e.root.innerHTML, expected)
    const { input } = e.provide().buildInput()
    assert.deepEqual(fixHtmlLines([input.payload.blocks[0].html], input.textFixes).lines, [expected])
  })
}

test('单撤时发现的续写在下一次校对与全局撤销后仍须交接', () => {
  const e = editor('<p>甲乙</p>', pair)
  e.draw().checkActions.fix(0)
  e.root.appendChild(document.createTextNode('续写'))
  e.draw().checkActions.undo(0)
  assertCurrentBlocks(e, '<p>甲乙</p>续写', 0)
  e.draw().checkActions.fix(1)
  assert.ok(e.draw().undoInlineEdit())
  assertCurrentBlocks(e, '<p>甲乙</p>续写', 0)
})

for (const action of ['fixAll', 'fix']) {
  test('原句证据被前两次校对移到另一段，仍只改原段 ' + action, () => {
    const html = '<p>2023年产量为10吨。</p><p>2022年产量为10吨。</p>'
    const rows = [
      { wrong: '2023', correct: '2024', evidence: '2023年产量' },
      { wrong: '2022', correct: '2023', evidence: '2022年产量' },
      { wrong: '10吨', correct: '12吨', evidence: '2023年产量为10吨' },
    ]
    const e = editor(html, rows)
    if (action === 'fixAll') e.draw().checkActions.fixAll()
    else rows.forEach((_, i) => e.draw().checkActions.fix(i))
    const expected = '<p>2024年产量为12吨。</p><p>2023年产量为10吨。</p>'
    assert.deepEqual(e.snapshot(), [expected, 3, [true, true, true]])
    assertCurrentBlocks(e, expected, 3)
    e.draw().checkActions.undo(1)
    assert.equal(e.root.innerHTML, '<p>2024年产量为12吨。</p><p>2022年产量为10吨。</p>')
  })
}

test('前项新拼成的词不抢走原文唯一的候选', () => {
  const e = editor('<p>原料价格偏低</p><p>产品售价偏低</p>', [
    { wrong: '原料价格', correct: '原料售价', evidence: '原料价格偏低' },
    { wrong: '售价偏低', correct: '售价较低' },
  ])
  e.draw().checkActions.fixAll()
  assert.deepEqual(e.snapshot(), ['<p>原料售价偏低</p><p>产品售价较低</p>', 2, [true, true]])
})

for (const kind of ['text', 'delete']) {
  test('单撤保留的未登记续写在手编全撤后也转稿 ' + kind, () => {
    const e = editor('<p>甲乙</p>', pair)
    e.draw().checkActions.fix(0)
    e.root.appendChild(document.createTextNode('续写'))
    e.draw().checkActions.undo(0)
    e.edit(kind === 'delete' ? '续写' : '<p>改乙</p>续写', kind)
    assert.ok(e.draw().undoInlineEdit())
    assertCurrentBlocks(e, '<p>甲乙</p>续写', 0)
  })
}

test('原始行和预览差一个空格也不能在原始行盲目重放校对', () => {
  const rows = [{ wrong: '100', correct: '1000' }, { wrong: 'g', correct: '克' }]
  const e = editor('<p>100 g</p>', rows, [{ html: '<p>100g</p>' }])
  e.draw().checkActions.fixAll()
  assertCurrentBlocks(e, '<p>1000 克</p>', 2)
})

test('转稿前保留纯文本的空白、分段和上下标边界', () => {
  const pair = [{ wrong: '100', correct: '1000' }, { wrong: 'g', correct: '克' }]
  for (const [html, texts, fixes, expected] of [
    ['<p>100 g</p>', ['100g'], pair, '<p>1000 克</p>'],
    ['<p>100</p><p>g</p>', ['100g'], pair, '<p>1000</p><p>克</p>'],
    ['<p>100g</p>', ['100', 'g'], [{ wrong: '100g', correct: '100克' }], '<p>100克</p>'],
    ['<p>10<sup>2</sup>克</p>', ['10²克'], [{ wrong: '2', correct: '3' }], '<p>10<sup>3</sup>克</p>'],
  ]) {
    const e = editor(html, fixes, texts.map(text => ({ type: 'paragraph', text })))
    e.draw().checkActions.fixAll()
    assertCurrentBlocks(e, expected, fixes.length)
  }
})

test('原始文本块同样需要逐字吻合，转载来源提示不应挤掉原图', () => {
  const html = '<p>出处</p><p>100 g</p>'
  const blocks = text => [{ k: 'txt', runs: [{ type: 'txt', text }] }, { k: 'img', dataW: '1000' }]
  const fixes = [{ wrong: '100', correct: '1000' }, { wrong: 'g', correct: '克' }]
  const bad = editor(html, fixes, blocks('100g'))
  bad.draw().checkActions.fixAll()
  assertCurrentBlocks(bad, '<p>出处</p><p>1000 克</p>', 2)
  const good = editor(html, fixes, blocks('100 g'))
  good.draw().checkActions.fixAll()
  assert.deepEqual(good.provide().buildInput().input.payload.blocks, blocks('100 g'))
})

test('撤到历史下限后仍可改下一段，单撤原段不影响下一段', () => {
  const html = '<p>甲厂</p><p>乙厂</p>'
  const e = editor(html, [{ wrong: '甲', correct: '丙', evidence: '甲厂' }, { wrong: '乙', correct: '丁', evidence: '乙厂' }])
  e.draw().checkActions.fix(0)
  for (let i = 0; i < 30; i++) e.edit(e.root.innerHTML + '续', 'text')
  for (let i = 0; i < 30; i++) assert.ok(e.draw().undoInlineEdit())
  e.draw().checkActions.fix(1)
  e.draw().checkActions.undo(0)
  assert.deepEqual(e.snapshot(), ['<p>甲厂</p><p>丁厂</p>', 1, [false, true]])
})

for (const action of ['fix', 'fixAll']) {
  test('两条同处加字的建议只修一次，正反顺序都保留 11 瓶 ' + action, () => {
    const html = '<p>每箱装1瓶。</p>'
    const evidence = '每箱装1瓶'
    const rows = [{ wrong: '装1', correct: '装11', evidence }, { wrong: '1瓶', correct: '11瓶', evidence }]
    for (const fixes of [rows, [...rows].reverse()]) {
      const e = editor(html, fixes)
      const { checkActions } = e.draw()
      if (action === 'fix') {
        checkActions.fix(0)
        checkActions.fix(1)
      } else checkActions.fixAll()
      assert.deepEqual(e.snapshot(), ['<p>每箱装11瓶。</p>', 1, [true, false]])
      checkActions.undo(0)
      assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
    }
  })

  test('手改年份后，不能把甲厂的产量改给乙厂 ' + action, () => {
    const html = '<p>甲厂2023年产量为10吨。</p><p>乙厂2022年产量为10吨。</p>'
    const e = editor(html, [{ wrong: '10吨', correct: '12吨', evidence: '2023年产量为10吨' }])
    const event = e.draw()
    e.root.firstChild.firstChild.nodeValue = '甲厂2024年产量为10吨。'
    e.root.firstChild.nextSibling.firstChild.nodeValue = '乙厂2023年产量为10吨。'
    event.onEdit(html, 'text')
    const changed = e.root.innerHTML
    e.draw().checkActions[action](0)
    assert.deepEqual(e.snapshot(), [changed, 0, [false]])
    assert.ok(e.draw().undoInlineEdit())
    e.draw().checkActions[action](0)
    assert.deepEqual(e.snapshot(), [html.replace('10吨', '12吨'), 1, [true]])
  })

  test('根据整句和空白位置只修改甲款，单撤逐字还原 ' + action, () => {
    const html = '<p>甲款100 g</p><p>乙款100g</p>'
    const e = editor(html, [{ wrong: '100g', correct: '120g', evidence: '甲款100 g' }])
    e.draw().checkActions[action](0)
    assert.deepEqual(e.snapshot(), [html.replace('100 g', '120g'), 1, [true]])
    e.draw().checkActions.undo(0)
    assert.deepEqual(e.snapshot(), [html, 0, [false]])
  })
}

test('最早一次校对被挤出后，全撤手编仍可逐项撤销校对', () => {
  const html = '<p>原料每箱1瓶</p>'
  const e = editor(html, [{ wrong: '1瓶', correct: '11瓶', evidence: '每箱1瓶' }])
  e.draw().checkActions.fix(0)
  for (let i = 0; i < 30; i++) e.edit(e.root.innerHTML + '续', 'text')
  for (let i = 0; i < 30; i++) assert.ok(e.draw().undoInlineEdit())
  assert.deepEqual(e.snapshot(), [html.replace('1瓶', '11瓶'), 1, [true]])
  e.draw().checkActions.undo(0)
  assert.deepEqual(e.snapshot(), [html, 0, [false]])
})

test('首次校对前未登记的续写也要转交，撤销不丢失它', () => {
  const html = '<p>甲乙</p>'
  const e = editor(html, [{ wrong: '甲', correct: 'A', evidence: '甲乙' }])
  const event = e.draw()
  e.root.appendChild(document.createTextNode('续写'))
  assert.deepEqual(e.transfer(), [true, html + '续写', 0])
  event.checkActions.fix(0)
  event.checkActions.undo(0)
  assert.deepEqual(e.transfer(), [true, html + '续写', 0])
})

function applyPair(e, action) {
  const { checkActions } = e.draw()
  if (action === 'fixAll') checkActions.fixAll()
  else {
    checkActions.fix(0)
    checkActions.fix(1)
  }
}

for (const action of ['fix', 'fixAll']) {
  for (const [text, left, right] of [
    ['每箱装 1瓶', ['装1', '装 11'], ['1瓶', '11瓶']],
    ['每箱装 1 瓶', ['装 1', '装11'], ['1 瓶', '11瓶']],
    ['每箱装1瓶', ['装1', '装 11'], ['1瓶', '11 瓶']],
  ]) {
    test('按原稿完整命中范围拦住重复补字 ' + text + ' ' + action, () => {
      const html = '<p>' + text + '。</p>'
      for (const pair of [[left, right], [right, left]]) {
        const fixes = pair.map(([wrong, correct]) => ({ wrong, correct, evidence: text }))
        const expected = fixHtmlLines([html], fixes)
        assert.deepEqual(expected.applied, [true, false])
        assert.equal(expected.lines[0].replace(/\s/g, ''), '<p>每箱装11瓶。</p>')
        const e = editor(html, fixes)
        applyPair(e, action)
        const once = [expected.lines[0], 1, [true, false]]
        assert.deepEqual(e.snapshot(), once)
        e.draw().checkActions.fix(1)
        assert.deepEqual(e.snapshot(), once)
        assert.equal(e.draw().undoStack.length, 1)
        const { input } = e.provide().buildInput()
        assert.deepEqual(fixHtmlLines([input.payload.blocks[0].html], input.textFixes).lines, expected.lines)
        e.draw().checkActions.undo(0)
        assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
      }
    })
  }

  for (const [wrong, correct] of [['100G', '100g'], ['１００g', '100g'], ['净重100G', '净含量100g']]) {
    test('整句证据含大小写或全角差异，不能改到乙款 ' + wrong + ' ' + action, () => {
      const evidence = '甲款' + wrong
      const html = '<p>' + evidence + '</p><img alt="图"><p>乙款100g</p>'
      const fixes = [{ wrong, correct, evidence }, { wrong: '100g', correct: '120g', evidence }]
      const e = editor(html, fixes)
      applyPair(e, action)
      const first = html.replace(wrong, correct)
      assert.deepEqual(e.snapshot(), [first, 1, [true, false]])
      e.draw().checkActions.fix(1)
      assert.deepEqual(e.snapshot(), [first, 1, [true, false]])
      e.draw().checkActions.undo(0)
      e.draw().checkActions.fix(1)
      const [only] = fixHtmlLines([html], [fixes[1]]).lines
      assert.deepEqual(e.snapshot(), [only, 1, [false, true]])
      assertCurrentBlocks(e, only, 1)
      e.draw().checkActions.undo(1)
      assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
    })
  }
}

test('借用词头后仍按含空格的完整原词检查下一处重叠', () => {
  const evidence = '甲装 1瓶'
  const html = '<p>' + evidence + '</p>'
  const e = editor(html, [
    { wrong: '甲装', correct: '乙装', evidence },
    { wrong: '装1', correct: '装 11', evidence },
    { wrong: '1瓶', correct: '11瓶', evidence },
  ])
  e.draw().checkActions.fixAll()
  assert.deepEqual(e.snapshot(), ['<p>乙装 11瓶</p>', 2, [true, true, false]])
  e.draw().checkActions.undo(0)
  e.draw().checkActions.fix(2)
  assert.deepEqual(e.snapshot(), ['<p>甲装 11瓶</p>', 1, [false, true, false]])
  e.draw().checkActions.undo(1)
  assert.deepEqual(e.snapshot(), [html, 0, [false, false, false]])
})

test('非字面命中仅共用未改的价格二字，两种次序都可分别撤销', () => {
  const evidence = '原料 价格过高'
  const html = '<p>' + evidence + '</p>'
  const a = { wrong: '原料价格', correct: '原材料 价格', evidence }
  const b = { wrong: '价格过高', correct: '价格较高', evidence }
  for (const fixes of [[a, b], [b, a]]) {
    const e = editor(html, fixes)
    e.draw().checkActions.fixAll()
    assert.deepEqual(e.snapshot(), ['<p>原材料 价格较高</p>', 2, [true, true]])
    e.draw().checkActions.undo(0)
    assert.deepEqual(e.snapshot(), [fixHtmlLines([html], [fixes[1]]).lines[0], 1, [false, true]])
    e.draw().checkActions.undo(1)
    assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
  }
})

test('定位中修正，撤空三十步仍可继续校对并单撤首项', () => {
  const html = '<p>甲厂</p><p class="copy">乙厂</p><img alt="图">'
  const e = editor(html, [{ wrong: '甲', correct: '丙', evidence: '甲厂' }, { wrong: '乙', correct: '丁', evidence: '乙厂' }])
  e.draw().checkActions.fix(0)
  e.draw().checkActions.show('fixes', 1)
  assert.match(e.root.innerHTML, /class="copy ed-site-flash"/)
  e.draw().checkActions.fix(1)
  for (const expire of e.timers) expire()
  for (let i = 0; i < 29; i++) e.edit(e.root.innerHTML + '续', 'text')
  for (let i = 0; i < 30; i++) assert.ok(e.draw().undoInlineEdit())
  assert.equal(e.draw().undoInlineEdit(), false)
  assert.deepEqual(e.snapshot(), [html.replace('甲', '丙'), 1, [true, false]])
  e.draw().checkActions.fix(1)
  e.draw().checkActions.undo(0)
  assert.deepEqual(e.snapshot(), [html.replace('乙', '丁'), 1, [false, true]])
  assert.deepEqual(e.warnings, [])
})

test('定位和高亮到期不算手编，原块、图片属性及真实续写都保留', () => {
  const html = '<p>甲厂</p><img alt="图">'
  const blocks = [{ k: 'txt', runs: [{ type: 'txt', text: '甲厂' }] }, { k: 'img', dataW: '1000' }]
  const fixes = [{ wrong: '甲', correct: '丙', evidence: '甲厂' }]
  const e = editor(html, fixes, blocks)
  e.draw().checkActions.show('fixes', 0)
  assert.equal(e.provide().hasBodyEdited, false)
  assert.deepEqual(e.snapshot(), [html, 0, [false]])
  assert.match(e.root.innerHTML, /class="ed-site-flash"/)
  e.draw().checkActions.fix(0)
  const { input, rawUrlBlocks } = e.provide().buildInput()
  assert.deepEqual(rawUrlBlocks, blocks)
  assert.deepEqual(input.textFixes, fixes)
  e.draw().checkActions.undo(0)
  assert.equal(e.draw().hasBodyEdited, false)
  assert.equal(e.provide().hasBodyEdited, false)
  for (const expire of e.timers) expire()
  assert.equal(e.root.innerHTML, html)
  assert.equal(e.provide().hasBodyEdited, false)
  e.draw().checkActions.show('fixes', 0)
  e.root.appendChild(document.createTextNode('续写'))
  assert.equal(e.provide().hasBodyEdited, true)
  assert.deepEqual(e.snapshot(), [html + '续写', 0, [false]])
})

for (const action of ['fix', 'fixAll']) {
  for (const [text, left, right] of [
    ['每箱装1瓶', ['装1', '装11'], ['1瓶', '10瓶']],
    ['每箱装1瓶', ['装1', '装01'], ['1瓶', '11瓶']],
    ['每箱装1瓶', ['装１', '装11'], ['瓶', '1瓶']],
    ['每箱装1瓶', ['装1', '装11'], ['瓶', '1瓶']],
    ['每箱装12瓶', ['装12', '装112'], ['12瓶', '122瓶']],
  ]) {
    test('同一原位置补字只采首项 ' + left.join('→') + ' / ' + right.join('→') + ' ' + action, () => {
      const html = '<p>' + text + '。</p>'
      for (const order of [[left, right], [right, left]]) {
        const fixes = order.map(([wrong, correct]) => ({ wrong, correct, evidence: text }))
        const e = editor(html, fixes)
        applyPair(e, action)
        const [once] = fixHtmlLines([html], [fixes[0]]).lines
        assert.equal(e.root.innerHTML, once)
        assert.deepEqual(e.snapshot(), [once, 1, [true, false]])
        const { input } = e.provide().buildInput()
        assert.deepEqual(fixHtmlLines([input.payload.blocks[0].html], input.textFixes).lines, [once])
        e.draw().checkActions.fix(1)
        assert.equal(e.draw().undoStack.length, 1)
        e.draw().checkActions.undo(0)
        assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
      }
    })
  }

  for (const [source, other, evidence, wrong, correct] of [
    ['甲款每粒维生素B<sub>12</sub>含量100μg', '乙款每粒维生素B12含量１００μg', '每粒维生素B12含量100μg', '100μg', '120μg'],
    ['甲款每m<sup>2</sup>用量100g', '乙款每m2用量100G', '每m2用量100g', '100g', '120g'],
    ['甲款净重100\nG，净重100g', '乙款净重１００Ｇ', '净重100g', '100g', '120g'],
  ]) {
    test('跨标签或换行后仍有候选，不能把甲款建议改到乙款 ' + evidence + ' ' + action, () => {
      for (const rows of [[source, other], [other, source]]) {
        const html = '<p>' + rows.join('</p><p>') + '</p>'
        const e = editor(html, [{ wrong, correct, evidence }])
        e.draw().checkActions[action](0)
        assert.deepEqual(e.snapshot(), [html, 0, [false]])
        assert.equal(e.draw().undoStack.length, 0)
        assert.equal(e.provide().hasBodyEdited, false)
      }
    })
  }

  for (const [evidence, wrong, correct] of [['每箱1*10瓶', '110瓶', '120瓶'], ['甲款“100”克', '100克', '120克']]) {
    test('非字面命中不得吞符号 ' + evidence + ' ' + action, () => {
      const html = '<p>' + evidence + '</p>'
      const e = editor(html, [{ wrong, correct, evidence }])
      e.draw().checkActions[action](0)
      assert.deepEqual(e.snapshot(), [html, 0, [false]])
      assert.equal(e.draw().undoStack.length, 0)
      assert.equal(e.warnings.length, 1)
    })
  }
}

for (const [before, after] of [['2', '3'], ['3', '2']]) {
  test('原稿与手编稿分别检查跨下标的第二处证据 ' + before + '→' + after, () => {
    const html = '<p>甲款B<sub>' + before + '</sub>净重100g</p><p>乙款B2净重１００g</p>'
    const e = editor(html, [{ wrong: '100g', correct: '120g', evidence: 'B2净重100g' }])
    const event = e.draw()
    e.root.firstChild.childNodes[1].firstChild.nodeValue = after
    event.onEdit(html, 'text')
    const edited = e.root.innerHTML
    e.draw().checkActions.fix(0)
    assert.deepEqual(e.snapshot(), [edited, 0, [false]])
    assert.equal(e.draw().undoStack.length, 1)
  })
}

for (const classes of ['', 'copy  large']) {
  const html = '<p>甲厂</p><p class="' + classes + '">乙厂</p>'
  const fixes = [{ wrong: '甲', correct: '丙', evidence: '甲厂' }, { wrong: '乙', correct: '丁', evidence: '乙厂' }]
  test('重复定位及到期后逐字保留原有类属性 ' + JSON.stringify(classes), () => {
    const e = editor(html, fixes)
    e.draw().checkActions.show('fixes', 1)
    e.draw().checkActions.show('fixes', 1)
    assert.match(e.root.innerHTML, /ed-site-flash/)
    assert.equal(e.provide().hasBodyEdited, false)
    assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
    for (const expire of e.timers) expire()
    assert.equal(e.root.innerHTML, html)
    assert.equal(e.provide().hasBodyEdited, false)
    e.draw().checkActions.show('fixes', 1)
    e.draw().checkActions.fix(1)
    assert.ok(e.draw().undoInlineEdit())
    assert.equal(e.root.innerHTML, html)
    assert.equal(e.provide().hasBodyEdited, false)
  })

  test('带高亮的快照撤到历史下限仍可继续校对和单撤 ' + JSON.stringify(classes), () => {
    const e = editor(html, fixes)
    e.draw().checkActions.fix(0)
    e.draw().checkActions.show('fixes', 1)
    e.draw().checkActions.fix(1)
    for (const expire of e.timers) expire()
    for (let i = 0; i < 29; i++) e.edit(e.root.innerHTML + '续', 'text')
    for (let i = 0; i < 30; i++) assert.ok(e.draw().undoInlineEdit())
    assert.deepEqual(e.snapshot(), [html.replace('甲', '丙'), 1, [true, false]])
    e.draw().checkActions.fix(1)
    e.draw().checkActions.undo(0)
    assert.deepEqual(e.snapshot(), [html.replace('乙', '丁'), 1, [false, true]])
    assert.deepEqual(e.warnings, [])
  })
}

for (const action of ['fix', 'fixAll']) {
  for (const [text, left, right] of [
    ['净含量1克', ['净含量1', '净重11'], ['1克', '10克']],
    ['每箱装1瓶', ['装1', '装21'], ['1瓶', '10瓶']],
    ['净含量1克', ['净含量1', '净重1 1'], ['1克', '10克']],
    ['每箱装123瓶', ['装1', '装31'], ['3瓶', '30瓶']],
    ['每箱装１２瓶', ['装', '装３'], ['瓶', '０瓶']],
    ['每瓶1.2克', ['瓶1', '瓶3'], ['2克', '4克']],
  ]) {
    for (const order of [[left, right], [right, left]]) {
      test('同一数值只改一次 ' + text + ' ' + order.map(pair => pair.join('→')).join(' / ') + ' ' + action, () => {
        const html = '<p>' + text + '。</p>'
        const fixes = order.map(([wrong, correct]) => ({ wrong, correct, evidence: text }))
        const once = html.replace(...order[0])
        const original = [html, 0, [false, false]]
        const e = editor(html, fixes)
        applyPair(e, action)
        assert.equal(e.root.innerHTML, once)
        assert.deepEqual(e.snapshot(), [once, 1, [true, false]])
        const { input } = e.provide().buildInput()
        assert.deepEqual(fixHtmlLines([input.payload.blocks[0].html], input.textFixes).lines, [once])
        e.draw().checkActions.undo(1)
        e.draw().checkActions.fix(1)
        assert.equal(e.draw().undoStack.length, 1)
        assert.deepEqual(e.snapshot(), [once, 1, [true, false]])
        e.draw().checkActions.undo(0)
        assert.deepEqual(e.snapshot(), original)
        e.draw().checkActions.fix(1)
        assert.deepEqual(e.snapshot(), [html.replace(...order[1]), 1, [false, true]])
        assert.ok(e.draw().undoInlineEdit())
        assert.deepEqual(e.snapshot(), original)

        const rollback = editor(html, fixes)
        applyPair(rollback, action)
        assert.ok(rollback.draw().undoInlineEdit())
        assert.deepEqual(rollback.snapshot(), original)
      })
    }
  }

  test('仅共用未改的数值或词尾时仍可分别更正和撤销 ' + action, () => {
    for (const [text, left, right, expected] of [
      ['净含量1克', ['净含量1', '净重1'], ['1克', '10克'], '净重10克'],
      ['批次1 2袋', ['批次1 2', '批次3 2'], ['2袋', '20袋'], '批次3 20袋'],
      ['甲1瓶装2袋', ['甲1瓶装', '甲11瓶装'], ['瓶装2袋', '瓶装20袋'], '甲11瓶装20袋'],
    ]) {
      const html = '<p>' + text + '。</p>'
      for (const order of [[left, right], [right, left]]) {
        const e = editor(html, order.map(([wrong, correct]) => ({ wrong, correct, evidence: text })))
        applyPair(e, action)
        assert.deepEqual(e.snapshot(), ['<p>' + expected + '。</p>', 2, [true, true]])
        e.draw().checkActions.undo(0)
        assert.deepEqual(e.snapshot(), [html.replace(...order[1]), 1, [false, true]])
        e.draw().checkActions.undo(1)
        assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
      }
    }
  })
}

for (const action of ['fix', 'fixAll']) {
  for (const [text, a, b, both] of [
    ['每瓶12.5克', ['12', '32', '每瓶12.5'], ['2.', '2', '12.5克']],
    ['每瓶1.23克', ['23', '24', '每瓶1.23'], ['.2', '2', '1.23克']],
    ['每瓶12.5克', ['12', '32'], ['2.5', '25', '12.5克']],
    ['每瓶1.23克', ['23', '24'], ['1.2', '12', '1.23克']],
    ['每瓶１２．５克', ['瓶１２', '瓶３２'], ['２．', '２']],
    ['每瓶１．２３克', ['２３克', '２４克'], ['．２', '２']],
    ['每瓶12.5克', ['瓶', '瓶3'], ['2.', '2']],
    ['每瓶1.23克', ['克', '4克'], ['.2', '2']],
    ['每瓶12.5克', ['瓶1', '瓶'], ['.', '']],
    ['每瓶1.23克', ['23克', '2克'], ['.2', '2']],
    ['维生素B（12） 100毫克', ['维生素B（12）', '维生素B12'], ['100毫克', '120毫克'], '维生素B12 120毫克'],
    ['型号A\u30002.5克', ['型号A', '型号A3'], ['2.5克', '3.5克'], '型号A3\u30003.5克'],
    ['型号A\u00a0100克', ['型号A\u00a01', '型号A3\u00a01'], ['100克', '120克'], '型号A3\u00a0120克'],
  ]) {
    const rule = both ? '原有空白分隔的标签与重量可分别修改' : '改数字和删小数点时，同一数值只改一次'
    test(rule + ' ' + a[0] + ' / ' + b[0] + ' ' + action, () => {
      const html = '<p>' + text + '。</p>'
      for (const pair of [[a, b], [b, a]]) {
        const fixes = pair.map(([wrong, correct, evidence = wrong]) => ({ wrong, correct, evidence }))
        const single = fixes.map(f => html.replace(f.wrong, f.correct))
        const want = both ? ['<p>' + both + '。</p>', 2, [true, true]] : [single[0], 1, [true, false]]
        const e = editor(html, fixes)
        applyPair(e, action)
        assert.deepEqual(e.snapshot(), want)
        assert.equal(e.root.innerHTML, want[0])
        const { input } = e.provide().buildInput()
        assert.deepEqual(fixHtmlLines([input.payload.blocks[0].html], input.textFixes).lines, [want[0]])
        e.draw().checkActions.fix(1)
        assert.equal(e.draw().undoStack.length, both && action === 'fix' ? 2 : 1)
        e.draw().checkActions.undo(0)
        if (!both) {
          assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
          e.draw().checkActions.fix(1)
        }
        assert.deepEqual(e.snapshot(), [single[1], 1, [false, true]])
        e.draw().checkActions.undo(1)
        assert.deepEqual(e.snapshot(), [html, 0, [false, false]])
      }
    })
  }
}
