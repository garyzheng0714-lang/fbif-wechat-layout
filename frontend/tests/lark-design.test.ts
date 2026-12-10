import { expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fingerprint } from '../scripts/lark-design-fingerprint.mjs'

const frontendDir = resolve(__dirname, '..')
const larkDir = resolve(frontendDir, 'src/lark-design')

it('抄来的组件库没被手改：指纹和来源.json 记的一样', () => {
  const metaPath = resolve(larkDir, '来源.json')
  expect(existsSync(metaPath)).toBe(true)
  const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { 指纹: string; 版本: string }
  expect(meta.版本).toMatch(/^[0-9a-f]{40}$/)
  expect(fingerprint(larkDir)).toBe(meta.指纹)
})

it('组件库巡检全过（退出码 0）', () => {
  const run = spawnSync(process.execPath, [resolve(frontendDir, 'scripts/lark-design-inspect.mjs'), frontendDir], { encoding: 'utf8' })
  expect(run.status, run.stdout + run.stderr).toBe(0)
}, 60_000)
