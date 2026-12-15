// 规则后台给 FBIF 新建规则时的作者默认方案（rule-data.ts）和 Go 内置规则还不一样（用户裁定先不统一）：
// 差别记在 api/testdata/rule-defaults-drift.json 的 article_footer_defaults，这里核网页今天的值，
// 并核把 go 值套上去后与 Go 规则快照（api/testdata/rule-presets/default.json）再无别的差别。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { defaultArticleFooterDefaultsData } from '../src/admin/rule-data'

type Diff = { path: (string | number)[]; go: unknown; js: unknown }
type Json = Record<string | number, unknown>

const readJSON = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const exam = readJSON('../../api/testdata/rule-defaults-drift.json') as { items: { id: string; diffs: Diff[] }[] }
const snapshot = readJSON('../../api/testdata/rule-presets/default.json')
const item = exam.items.find(entry => entry.id === 'article_footer_defaults')

function valueAt(value: unknown, path: (string | number)[]): unknown {
  let current = value
  for (const step of path) {
    if (current == null || typeof current !== 'object' || !(step in (current as Json))) return null
    current = (current as Json)[step]
  }
  return current === undefined ? null : current
}

function setAt(value: Json, path: (string | number)[], next: unknown) {
  let current = value
  for (const step of path.slice(0, -1)) current = current[step] as Json
  const last = path[path.length - 1]
  if (next === null) delete current[last]
  else current[last] = next
}

describe('规则默认值差别考卷：article_footer_defaults', () => {
  it('网页今天的值与考卷一致，套上 Go 值后与 Go 规则快照再无别的差别', () => {
    expect(item?.diffs.length).toBeGreaterThan(0)
    const js = defaultArticleFooterDefaultsData() as Json
    const go = snapshot.config.modules.article_footer_defaults
    const patched = JSON.parse(JSON.stringify(js)) as Json
    for (const d of item!.diffs) {
      expect(valueAt(js, d.path), JSON.stringify(d.path)).toEqual(d.js)
      expect(valueAt(go, d.path), JSON.stringify(d.path)).toEqual(d.go)
      setAt(patched, d.path, d.go)
    }
    expect(patched).toEqual(go)
  })
})
