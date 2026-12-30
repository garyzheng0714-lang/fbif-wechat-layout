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

for (const mismatch of [false, true]) {
  test('启动等待规则期间已开始导入，不能再恢复旧快照或挂起旧提示，版本差异=' + mismatch, async () => {
    const window = new EventTarget()
    window._activeRulePack = { id: 'a' }
    window.__APP_BUILD_INFO = { build: 'one' }
    const entries = new Map()
    const sessionStorage = {
      getItem: key => entries.get(key) ?? null,
      setItem: (key, value) => entries.set(key, value),
      removeItem: key => entries.delete(key),
    }
    const drafts = load({ window, sessionStorage }, () => ({ channel: 'ft' }), { inputStarted: 'input', cleared: 'clear' })
    const restored = []
    const notices = []
    drafts.connectSessionRestore({
      capture: () => ({
        schema_version: 1, dom: { preview_visible: true, content_area_html: '旧稿' },
        closure_state: { article_session: { articleId: 1 } },
      }),
      restore: snap => { restored.push(snap.dom.content_area_html); return true },
      onNotice: notice => { if (notice) notices.push(notice) },
    })
    drafts.bindChannelSwitcher()
    assert.equal(drafts.captureChannel('ft'), true)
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
