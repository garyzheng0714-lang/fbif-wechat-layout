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

const source = readFileSync(new URL('../src/editor/site-publish.ts', import.meta.url), 'utf8')
// 只截取手动稿空态分支；有稿对照从已挂载、已初始化的编辑状态开始。
const emptyEffect = between(source, '  const hasArticle =', '    const session = ctl.articleSession()') + '\n  })\n'
// 复用统一历史的 ref 和提交逻辑，撤销入口与快捷键一起取出。
const history = between(source, '  const { undoStack,', '  const hasInlineDomEditRef =')
const originCheck = between(source, 'function hasLostReprintOrigin(', 'function reprintParents(')
const compare = between(source, 'function withoutSiteFlash(', 'function replayReprintSnapshot(')
const undo = between(source, '  // 6. 轻编辑撤销栈', '  // 7. AI')
const transfer = between(source, '  const transferRef = useRef({', '  // 13. ')
const api = between(source, '    undoInlineEdit,', '    proofreadAppliedCount:')
const body = stripTypeScriptTypes(originCheck + compare + history + emptyEffect + undo + transfer) + '\nreturn {\n' + api + '}'

function mounted({ view = 'empty', publishJobId = null, node = true } = {}) {
  const noop = () => {}
  const ref = current => ({ current })
  const state = {
    history: { undoStack: [{ html: '旧稿', kind: 'delete' }], reprintFixesDone: {}, blocksRemoved: 1 },
    edited: true,
  }
  const set = key => next => { state[key] = typeof next === 'function' ? next(state[key]) : next }
  const contentRef = ref(node ? { innerHTML: view === 'article' ? '当前稿' : '', closest: () => null } : null)
  const dirty = {
    hasInlineDomEditRef: ref(true), localBodyEditedRef: ref(true),
    restoredBodyEditedRef: ref(false), evictedInlineEditRef: ref(false),
  }
  const refs = []
  let cursor, listener, provide
  const effects = []
  const deps = {
    ...dirty, contentRef, publishJobId, enabled: true, channel: 'ft', state: { chrome: { view } },
    useCallback: fn => fn, useRef: value => refs[cursor++] ??= ref(value),
    useEffect: fn => effects.push(fn), toast: noop,
    document: { addEventListener: (_, fn) => { listener = fn }, removeEventListener: noop },
    ctl: { site: () => null, setExternalArticleSource: fn => { provide = fn } },
    lastManualKeyRef: ref('id:9'), articleEpochRef: ref(1), coverOpSeqRef: ref(0),
    coverUploadAbortRef: ref(null), enrichAbortRef: ref(null), manualCompanyContextRef: ref(null),
    resetProgress: noop, resetCompanySelection: noop, setCoverUploading: noop,
    setConfirmOpen: noop, setPrecheck: noop, setConfirmTags: noop, setLockedTags: noop,
    setSubmitOutcome: noop, setMediaVersion: noop, scrubTransientMarksAfterUndo: noop,
    reprint: null, coverUrl: '', sourceName: '', flushInlineEdit: noop,
    setEditHistory: set('history'), setHasBodyEdited: set('edited'),
  }
  const render = Function(...Object.keys(deps), 'editHistory', 'hasBodyEdited', body)
  function draw(beforeEffects) {
    cursor = 0
    listener = undefined
    const api = render(...Object.values(deps), state.history, state.edited)
    beforeEffects?.(api)
    for (const effect of effects.splice(0)) effect()
    return api
  }
  function press() {
    let intercepted = false
    listener?.({ key: 'z', metaKey: true, preventDefault() { intercepted = true } })
    return intercepted
  }
  return { draw, press, state, dirty, contentRef, external: () => provide() }
}

test('空态首次渲染时禁止按钮和快捷键写回已清空的正文', () => {
  const editor = mounted()
  const first = editor.draw()
  const intercepted = editor.press()
  const result = first.undoInlineEdit()
  assert.deepEqual([first.canUndo, intercepted, result, editor.contentRef.current.innerHTML], [false, false, false, ''])
  // 首次空态渲染到清栈 effect 之间，按钮也不能读出仍在 ref 中的旧稿。
  mounted().draw(api => assert.equal(api.undoInlineEdit(), false))
})

test('清稿后没有正文节点，仍要清空删除计数、脏标记和跨渠道轻编辑标志', () => {
  const editor = mounted({ node: false })
  for (const flag of Object.values(editor.dirty)) flag.current = true
  editor.draw()
  assert.equal(editor.external().hasBodyEdited, false)
  const next = editor.draw()
  assert.deepEqual(editor.state, {
    history: { undoStack: [], reprintFixesDone: {}, blocksRemoved: 0 },
    edited: false,
  })
  assert.ok(Object.values(editor.dirty).every(r => !r.current))
  assert.equal(next.canUndo, false)
  assert.equal(editor.press(), false)
  assert.equal(editor.external().hasBodyEdited, false)
})

test('手动有稿和转载路径仍允许撤销', () => {
  const manual = mounted({ view: 'article' })
  assert.ok(manual.draw().canUndo)
  assert.ok(manual.press())
  assert.equal(manual.contentRef.current.innerHTML, '旧稿')
  const job = mounted({ publishJobId: 17 })
  const jobApi = job.draw()
  assert.ok(jobApi.canUndo)
  assert.ok(jobApi.undoInlineEdit())
  assert.equal(job.contentRef.current.innerHTML, '旧稿')
  assert.equal(job.draw().canUndo, false)
})
