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

// 单独执行组件的 patchDraft、settle 和 save；状态更新可延后至同一批处理。
const source = readFileSync(new URL('../src/distribute/DistributePage.tsx', import.meta.url), 'utf8')
const callbacks = between(source, '  const patchDraft =', '  const load =') +
  between(source, '  const settle =', '  const upload =')
const build = Function('useCallback', 'draftsRef', 'setDrafts', 'saveDraft', 'setView',
  'const link = {}, polls = { current: 1 }, showsSummary = () => true, openToast = () => {}, outcomeText = () => "", errorText = () => "failed", LINK_ERRORS = {};\n' +
  stripTypeScriptTypes(callbacks) + '\nreturn { patchDraft, save }')

function page(initial, fields = {}) {
  const platform = { account: 'a', title: '原题', summary: '原摘要', cover: { url: '原封面' }, editable: true, ...fields }
  const draftsRef = { current: { a: initial, b: { title: '其他账号' } } }
  const pending = Promise.withResolvers()
  const updates = []
  let body, view
  const { patchDraft, save } = build(fn => fn, draftsRef, fn => updates.push(fn), (_, submitted) => {
    body = submitted
    return pending.promise
  }, next => { view = next })
  function flush() {
    for (const update of updates.splice(0)) draftsRef.current = update(draftsRef.current)
    return draftsRef.current
  }
  const saving = save(platform)
  assert.equal(flush().a.saving, true)
  return {
    patchDraft, body, flush,
    async finish(response) {
      if (response instanceof Error) pending.reject(response)
      else pending.resolve({ platforms: [{ ...platform, ...response }] })
      await saving
      const drafts = flush()
      if (!(response instanceof Error)) assert.equal(view.platforms[0].account, 'a')
      return drafts
    },
  }
}

test('未提交的清空操作、摘要、改回原封面和另一个账号的修改在同批回包后保留', async () => {
  const p = page({ title: '提交题', summary: '提交摘要', coverURL: '提交封面' })
  assert.deepEqual(p.body, { account: 'a', title: '提交题', summary: '提交摘要', cover_url: '提交封面' })
  p.patchDraft('a', { title: '' })
  p.patchDraft('b', { summary: '另改' })
  p.patchDraft('a', { summary: '后改', coverURL: '原封面' })
  const drafts = await p.finish({ title: '提交题', summary: '提交摘要', cover: { url: '提交封面' } })
  assert.deepEqual(drafts.b, { title: '其他账号', summary: '另改' })
  assert.deepEqual(drafts.a, { title: '', summary: '后改', coverURL: '原封面' })
})

test('已提交字段取服务端规范值，等于回包的字段不留下脏标记', async () => {
  const p = page({ title: ' 题 ', coverURL: '提交封面' })
  p.patchDraft('a', { summary: '相同', coverURL: '后选' })
  p.flush()
  const drafts = await p.finish({ title: '题', summary: '相同', cover: { url: '提交封面' } })
  assert.deepEqual(drafts.a, { coverURL: '后选' })
})

test('只读回包清理草稿，失败保留最新输入并允许重试', async () => {
  const locked = page({})
  locked.patchDraft('a', { title: '修改' })
  assert.equal((await locked.finish({ editable: false })).a, undefined)
  const failed = page({})
  failed.patchDraft('a', { title: '修改' })
  assert.deepEqual((await failed.finish(new Error('retry'))).a, { title: '修改', error: 'failed', saving: false })
})

test('保存时改回实际提交的值，接受服务端规范化的标题或摘要', async () => {
  for (const field of ['title', 'summary']) {
    const p = page(field === 'title' ? { summary: '新摘要' } : { title: '新题' }, { [field]: ' 原文 ' })
    assert.equal(p.body[field], ' 原文 ')
    p.patchDraft('a', { [field]: '中途修改' })
    p.patchDraft('a', { [field]: ' 原文 ' })
    assert.equal((await p.finish({ ...p.body, [field]: '原文' })).a, undefined)
  }
})

test('已提交新标题，保存期间撤回为页面原题仍算待保存', async () => {
  const p = page({ title: '提交题' })
  p.patchDraft('a', { title: '原题' })
  assert.deepEqual((await p.finish({ title: '提交题' })).a, { title: '原题' })
})
