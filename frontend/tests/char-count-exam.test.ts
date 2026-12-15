// 分发编辑页数标题字数的网页一半：与 Go titleLength 读同一份考卷（api/testdata/twin-exams/char-count.json，
// Go 那一半见 api/twin_exam_test.go）。两边不一样的照实记在 drift 里，谁再变就红。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { charCount } from '../src/distribute/rules'

interface Row { in: { text: string, half: boolean }, out: Record<string, number> }
// 路径放进变量：字面量的 new URL(…, import.meta.url) 会被 Vite 当静态资源改写成 http 地址。
const EXAM_PATH = '../../api/testdata/twin-exams/char-count.json'
const exam = JSON.parse(readFileSync(new URL(EXAM_PATH, import.meta.url), 'utf8')) as {
  impls: Record<string, string>
  cases: Row[]
}

describe('charCount 与服务端 titleLength 同一份考卷', () => {
  it('网页只接了 js.charCount', () => {
    expect(Object.keys(exam.impls).filter(k => k.startsWith('js.'))).toEqual(['js.charCount'])
  })
  it.each(exam.cases.map((row, i) => [i + 1, row] as const))('第 %i 行', (_, row) => {
    expect(charCount(row.in.text, row.in.half)).toBe(row.out['js.charCount'])
  })
})
