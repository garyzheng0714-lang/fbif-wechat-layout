import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// 独立模块状态和内存存储。跳过路由与事件名的动态导入，保留实际保存、校验、等待及恢复逻辑。
const source = readFileSync(new URL('../../public/js/session-restore.js', import.meta.url), 'utf8')
const start = source.indexOf('const DRAFT_KEY_PREFIX')
assert.ok(start > 0)
const load = Function('globalThis', 'parsePath', 'EDITOR_EVENTS',
  source.slice(start).replace(/^export /gm, '') +
  '\nreturn { connectSessionRestore, bindChannelSwitcher, captureChannel, restoreCurrentChannel, restorePending }')

function openEditor(entries, html = '') {
  const window = new EventTarget()
  window._activeRulePack = { id: 'a' }
  window.__APP_BUILD_INFO = { build: 'one' }
  const sessionStorage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
  }
  const drafts = load({ window, sessionStorage }, () => ({ channel: 'ft' }), {
    inputStarted: 'input', inputFailed: 'failure', sessionActivated: 'activated', cleared: 'clear',
  })
  const restored = []
  const notices = []
  drafts.connectSessionRestore({
    capture: () => ({
      schema_version: 1, dom: { preview_visible: !!html, content_area_html: html },
      closure_state: { article_session: html ? { articleId: 1 } : null },
    }),
    restore: snap => { html = snap.dom.content_area_html; restored.push(html); return true },
    onNotice: notice => { if (notice) notices.push(notice) },
  })
  drafts.bindChannelSwitcher()
  return { drafts, window, restored, notices }
}

function savedDraft() {
  const entries = new Map()
  assert.equal(openEditor(entries, '旧稿').drafts.captureChannel('ft'), true)
  return entries
}

for (const mismatch of [false, true]) {
  test('启动等待规则期间已开始导入，不能再恢复旧快照或挂起旧提示，版本差异=' + mismatch, async () => {
    const { window, drafts, restored, notices } = openEditor(savedDraft())
    if (mismatch) window.__APP_BUILD_INFO.build = 'two'
    let ready
    window._activeRuleReadyPromise = new Promise(resolve => { ready = resolve })
    const pending = drafts.restoreCurrentChannel()
    window.dispatchEvent(new Event('input'))
    ready()
    const result = await pending
    const confirmed = await drafts.restorePending()
    assert.deepEqual({ result, confirmed, restored, notices }, { result: false, confirmed: false, restored: [], notices: [] })
    // 取消的是先前启动的那次恢复，未删除保存的草稿。
    window.__APP_BUILD_INFO.build = 'one'
    assert.equal(await drafts.restoreCurrentChannel(), true)
    assert.deepEqual(restored, ['旧稿'])
  })
}

for (const early of [true, false]) {
  for (const unload of [true, false]) {
    const when = early ? '规则就绪前' : '规则就绪后'
    const how = unload ? '刷新' : '直接保存空预览'
    test('等规则时开始导入，' + when + '失败，' + how + '仍可重新打开原草稿', async () => {
      const entries = savedDraft()
      const saved = new Map(entries)
      const { window, drafts, restored, notices } = openEditor(entries)
      const rules = Promise.withResolvers()
      window._activeRuleReadyPromise = rules.promise
      const pending = drafts.restoreCurrentChannel()
      window.dispatchEvent(new Event('input'))
      if (early) window.dispatchEvent(new Event('failure'))
      rules.resolve()
      assert.equal(await pending, false)
      if (!early) window.dispatchEvent(new Event('failure'))
      assert.deepEqual([restored, notices], [[], []])
      if (unload) window.dispatchEvent(new Event('beforeunload'))
      else assert.equal(drafts.captureChannel('ft'), false)
      assert.deepEqual(entries, saved, '空预览不能删除或改写原稿及索引')
      const reopened = openEditor(entries)
      assert.equal(await reopened.drafts.restoreCurrentChannel(), true)
      assert.deepEqual(reopened.restored, ['旧稿'])
    })
  }
}

test('导入尚未完成时保存空预览保留旧稿，随后主动清稿仍删除旧稿', async () => {
  const entries = savedDraft()
  const saved = new Map(entries)
  const { window, drafts } = openEditor(entries)
  window.dispatchEvent(new Event('input'))
  assert.equal(drafts.captureChannel('ft'), false)
  assert.deepEqual(entries, saved, '导入开始不等于清稿')
  window.dispatchEvent(new Event('clear'))
  window.dispatchEvent(new Event('beforeunload'))
  assert.equal(entries.size, 0)
  assert.equal(await openEditor(entries).drafts.restoreCurrentChannel(), false)
})
