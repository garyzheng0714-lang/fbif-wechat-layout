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
const anchor = '  }, [ctl, publishJobId])'
const undo = between(source, anchor, '  // 7. AI').slice(anchor.length)
const transfer = between(source, '  const transferRef = useRef({', '  // 13. ')
const api = between(source, '    undoInlineEdit,', '    proofreadAppliedCount:')
const body = stripTypeScriptTypes(emptyEffect + undo + transfer) + '\nreturn {\n' + api + '}'

function mounted({ view = 'empty', publishJobId = null, node = true } = {}) {
  const noop = () => {}
  const ref = current => ({ current })
  const state = { stack: [{ html: '旧稿', kind: 'delete' }], edited: true, removed: 1 }
  const set = key => next => { state[key] = typeof next === 'function' ? next(state[key]) : next }
  const contentRef = ref(node ? { innerHTML: view === 'article' ? '当前稿' : '' } : null)
  const dirty = {
    hasInlineDomEditRef: ref(true), localBodyEditedRef: ref(true),
    restoredBodyEditedRef: ref(false), evictedInlineEditRef: ref(false),
  }
  let listener, provide
  const effects = []
  const deps = {
    ...dirty, contentRef, publishJobId, enabled: true, channel: 'ft', state: { chrome: { view } },
    useCallback: fn => fn, useRef: ref, useEffect: fn => effects.push(fn), toast: noop,
    document: { addEventListener: (_, fn) => { listener = fn }, removeEventListener: noop },
    ctl: { site: () => null, setExternalArticleSource: fn => { provide = fn } },
    lastManualKeyRef: ref('id:9'), articleEpochRef: ref(1), coverOpSeqRef: ref(0),
    coverUploadAbortRef: ref(null), enrichAbortRef: ref(null), manualCompanyContextRef: ref(null),
    resetProgress: noop, resetCompanySelection: noop, setCoverUploading: noop,
    setConfirmOpen: noop, setPrecheck: noop, setConfirmTags: noop, setLockedTags: noop,
    setSubmitOutcome: noop, setMediaVersion: noop, scrubTransientMarksAfterUndo: noop,
    reprint: null, reprintFixesDone: {}, coverUrl: '', sourceName: '', flushInlineEdit: noop,
    setUndoStack: set('stack'), setHasBodyEdited: set('edited'), setBlocksRemoved: set('removed'),
  }
  const render = Function(...Object.keys(deps), 'undoStack', 'hasBodyEdited', body)
  function draw() {
    listener = undefined
    const api = render(...Object.values(deps), state.stack, state.edited)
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
})

test('清稿后没有正文节点，仍要清空删除计数、脏标记和跨渠道轻编辑标志', () => {
  const editor = mounted({ node: false })
  editor.draw()
  const next = editor.draw()
  assert.deepEqual(editor.state, { stack: [], edited: false, removed: 0 })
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
  assert.ok(job.draw().undoInlineEdit())
  assert.equal(job.contentRef.current.innerHTML, '旧稿')
})
