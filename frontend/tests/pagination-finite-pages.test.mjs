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

// 只执行页码、键盘激活和页长切换逻辑，不装载 JSX。
const source = readFileSync(new URL('../src/lark-design/components/pagination/Pagination.tsx', import.meta.url), 'utf8')
const logic = between(source, 'const BUFFER =', 'function PageInput(') +
  between(source, 'const onActivate =', '  const step =').replace('export function Pagination', 'function Pagination') +
  between(source, '  const changeSize =', '  const range:') +
  between(source, '  const range:', '\n') +
  '\n  return { page, pages, pageSize, pageSizeOptions, range, list, changeSize, go, onActivate }\n}'
const build = Function('useControlled', stripTypeScriptTypes(logic) + '\nreturn Pagination')

function mount(props) {
  const values = []
  let index = 0
  const render = build((current, initial, onChange) => {
    const slot = index++
    if (!(slot in values)) values[slot] = initial
    return [current === undefined ? values[slot] : current, value => {
      if (current === undefined) values[slot] = value
      onChange?.(value)
    }]
  })
  return () => { index = 0; return render(props) }
}

test('非受控零页长下用 Enter 激活末页，页码必须能自增', () => {
  let requested
  const draw = mount({ total: 103, defaultPageSize: 0, onChange: n => { requested = n } })
  const first = draw()
  const last = first.list.at(-1)
  let prevented = false
  first.onActivate(() => first.go(last))({ key: 'Enter', preventDefault: () => { prevented = true } })
  assert.ok(prevented)
  // 有限性断言必须先于二次渲染，防止旧版进入无法推进的循环。
  assert.equal(requested, 11)
  assert.ok(requested + 1 > requested)
  const end = draw()
  assert.equal(end.page, 11)
  assert.deepEqual(end.range, [101, 103])
  assert.deepEqual(end.list, [1, 'jump-prev', 7, 8, 9, 10, 11])
})

test('无效选项、切换回调和受控页长共用校验，正常切换仍收敛到末页', () => {
  const changed = []
  const draw = mount({ total: 41, pageSize: 0, current: 5, pageSizeOptions: [0, 1.5, 10, 20],
    onChange: n => changed.push(['page', n]), onPageSizeChange: n => changed.push(['size', n]) })
  const p = draw()
  assert.deepEqual(p.pageSizeOptions, [10, 20])
  p.changeSize('0')
  p.changeSize('-1')
  p.go(NaN)
  assert.deepEqual(changed, [])
  p.changeSize('20')
  assert.deepEqual(changed, [['size', 20], ['page', 3]])
  assert.equal(draw().page, 5)
})

test('超出安全范围的总数需回退，最大安全页数的末页仍可遍历', () => {
  const invalid = mount({ total: Infinity, pageSize: 1 })()
  assert.deepEqual(invalid.range, [0, 0])
  assert.equal(invalid.pages, 1)
  const max = Number.MAX_SAFE_INTEGER
  const boundary = mount({ total: max, pageSize: 1, current: max })()
  assert.equal(boundary.list.at(-1), max)
  assert.deepEqual(boundary.range, [max, max])
})
