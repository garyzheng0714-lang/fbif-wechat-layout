import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'

// 组件库只在弹层套在提示外面时，弹层开着自动收起提示（usePopup 的 Scope）；
// 提示套在外面就会浮在二次确认、下拉、气泡上，盖住按钮（真用检查 2026-12-10：提示盖住了取消、盖住了复制 HTML）。
const SRC = join(__dirname, '../src')
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (name === 'lark-design') return []
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.tsx') ? [path] : []
  })

it('提示不套在二次确认、下拉、气泡外面', () => {
  const wrong: string[] = []
  for (const file of files(SRC)) {
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/<Tooltip\b[^>]*>([\s\S]*?)<\/Tooltip>/g)) {
      if (/<(Popconfirm|Dropdown|Popover)\b/.test(m[1])) wrong.push(`${relative(SRC, file)}:${text.slice(0, m.index).split('\n').length}`)
    }
  }
  expect(wrong).toEqual([])
})
