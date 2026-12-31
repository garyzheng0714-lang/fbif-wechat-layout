import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { createVersionRefreshController } from '../src/editor/version-refresh.ts'

function between(source, start, end) {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  assert.ok(from >= 0 && to > from, `Missing source boundary ${start} … ${end}`)
  return source.slice(from, to)
}

// 复用真实接线，替代内核、事件源和 reload，整个测试不调用浏览器。
const source = readFileSync(new URL('../src/editor/controller.ts', import.meta.url), 'utf8')
const wiring = between(source, '  const isPublishJobPage =', '\n') + '\n' +
  between(source, '  function wireVersion(', '  function dispose(')
const wire = Function('createVersionRefreshController', 'channel', 'location', 'k', 'engine', 'loadVersionInfo', 'store', 'toast', 'waiting',
  'let version; const cleanups = [];\n' + stripTypeScriptTypes(wiring) +
  '\nwireVersion("a", false); return version')

function editor({ search = '', dirty = true, waiting = null, capture } = {}) {
  const calls = []
  const store = { set: ({ update }) => { calls.push('prompt'); store.refresh = update } }
  const engine = { dirty, hasUnsavedWork: () => engine.dirty }
  const kernel = { captureChannel(channel) { calls.push('save-' + channel); return capture?.() } }
  const controller = wire(options => createVersionRefreshController({
    ...options, win: new EventTarget(), doc: new EventTarget(), reload: () => calls.push('reload'),
  }), 'ft', { search }, kernel, engine, async () => ({ build: 'b' }), store, (_, type) => calls.push(type), waiting)
  return { calls, store, engine, controller }
}

test('明确保存失败时留在原页，同一构建号再次检查可提示并重试', async () => {
  let ok = false
  const { controller, store, calls } = editor({ capture: () => ok })
  assert.equal(await controller.checkNow(), 'prompt')
  store.refresh()
  assert.deepEqual(calls, ['prompt', 'save-ft', 'error'])
  ok = true
  await controller.checkNow()
  store.refresh()
  assert.deepEqual(calls, ['prompt', 'save-ft', 'error', 'prompt', 'save-ft', 'reload'])
})

test('快照异常不会刷新，原提示的回调仍可重试', async () => {
  let failed = true
  const { controller, store, calls } = editor({ capture() {
    if (failed) throw new Error('snapshot')
    return true
  } })
  await controller.checkNow()
  store.refresh()
  assert.deepEqual(calls, ['prompt', 'save-ft', 'error'])
  failed = false
  store.refresh()
  assert.deepEqual(calls.slice(-2), ['save-ft', 'reload'])
})

test('先提示后清稿按点击时状态处理，空态可直接更新，转载不写手动草稿', async () => {
  const cleared = editor({ capture: () => false })
  await cleared.controller.checkNow()
  cleared.engine.dirty = false
  cleared.store.refresh()
  assert.deepEqual(cleared.calls, ['prompt', 'save-ft', 'reload'])
  const empty = editor({ dirty: false, capture: () => false })
  assert.equal(await empty.controller.checkNow(), 'reload')
  assert.deepEqual(empty.calls, ['save-ft', 'reload'])
  // 规则还没到，传进来的新稿等着没导：预览是空的，也不能刷掉。
  const queued = editor({ dirty: false, waiting() {}, capture: () => false })
  assert.equal(await queued.controller.checkNow(), 'prompt')
  queued.store.refresh()
  assert.deepEqual(queued.calls, ['prompt', 'save-ft', 'error'])
  const reprint = editor({ search: '?publish_job=17', capture: () => false })
  await reprint.controller.checkNow()
  reprint.store.refresh()
  assert.deepEqual(reprint.calls, ['prompt', 'reload'])
})
