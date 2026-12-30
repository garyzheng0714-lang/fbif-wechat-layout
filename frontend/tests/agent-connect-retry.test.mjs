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

// 在不挂载弹窗的情况下运行组件的状态与 effect，逐项比较依赖并调用清理函数。
const source = readFileSync(new URL('../src/app/AgentConnect.tsx', import.meta.url), 'utf8')
const hooks = between(source, '  const [state, setState]', '\n  return (')
const render = Function('useState', 'useEffect', 'loadAgentConnect', 'open',
  stripTypeScriptTypes(hooks) + '\nreturn { state, ready }')

function modal() {
  const requests = []
  let state = null, deps, cleanup
  function useEffect(start, next) {
    if (deps && next.length === deps.length && next.every((v, i) => Object.is(v, deps[i]))) return
    cleanup?.()
    deps = next
    cleanup = start()
  }
  function load() {
    const pending = Promise.withResolvers()
    requests.push(pending)
    return pending.promise
  }
  const draw = open => render(() => [state, value => { state = value }], useEffect, load, open)
  return { requests, draw }
}

test('加载失败停在错误态，重开时重试，成功后复用', async () => {
  const { requests, draw } = modal()
  draw(false)
  assert.equal(requests.length, 0)
  draw(true)
  requests[0].reject(new Error('模块不可用'))
  await Promise.resolve()
  assert.equal(draw(true).state.error, '模块不可用')
  draw(true)
  assert.equal(requests.length, 1)
  draw(false)
  draw(true)
  assert.equal(requests.length, 2)
  const value = { prompt: 'ok', url: 'local', copyText: async () => true }
  requests[1].resolve(value)
  await Promise.resolve()
  assert.equal(draw(true).ready, value)
  draw(false)
  draw(true)
  assert.equal(requests.length, 2)
})

test('已关闭弹窗的失败不能覆盖重开后成功的结果', async () => {
  const { requests, draw } = modal()
  draw(true)
  draw(false)
  draw(true)
  const current = { prompt: 'new', url: 'local', copyText: async () => true }
  requests[1].resolve(current)
  await Promise.resolve()
  draw(true)
  requests[0].reject(new Error('late'))
  await Promise.resolve()
  assert.equal(draw(true).ready, current)
  assert.equal(requests.length, 2)
})
