// 界面和排版内核之间的桥（lib/kernel-bridge.ts）：编辑页、后台写下的内核导出，每一个都真在内核模块里；
// 几个模块摊成一个对象时，同一个名字只能是同一个东西（后取的盖掉先取的就会悄悄换了函数）。
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { EDITOR_ASSEMBLED } from '../src/editor/kernel'
import { ADMIN_KERNEL, EDITOR_KERNEL } from '../src/lib/kernel-roots'
import { kernelFromPublic } from './admin-harness'

/** 源文件里某个 interface 写下的成员名。 */
function interfaceMembers(file: string, name: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const found = source.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === name)
  if (!found) throw new Error(`${file} 里没有 interface ${name}`)
  return found.members.map(member => (member.name && ts.isIdentifier(member.name) ? member.name.text : '')).filter(Boolean)
}

async function loadRoots(paths: readonly string[]) {
  return Promise.all(paths.map(async path => [path, await kernelFromPublic<Record<string, unknown>>(path)] as const))
}

function collisions(mods: (readonly [string, Record<string, unknown>])[]): string[] {
  const owner = new Map<string, string>()
  const out: string[] = []
  for (const [path, mod] of mods) {
    for (const [name, value] of Object.entries(mod)) {
      const first = owner.get(name)
      if (first === undefined) owner.set(name, path)
      else if (mods.find(([p]) => p === first)![1][name] !== value) out.push(`${name}：${first} 和 ${path}`)
    }
  }
  return out
}

describe('内核桥', () => {
  it('编辑页写下的内核导出都在 EDITOR_KERNEL 的模块里，同名导出是同一个东西', async () => {
    const mods = await loadRoots(EDITOR_KERNEL)
    const exported = new Set(mods.flatMap(([, mod]) => Object.keys(mod)))
    const assembled = new Set<string>(EDITOR_ASSEMBLED)
    const missing = interfaceMembers('../src/editor/kernel.ts', 'EditorKernel').filter(name => !assembled.has(name) && !exported.has(name))
    expect(missing).toEqual([])
    expect(collisions(mods)).toEqual([])
  })

  it('后台写下的内核导出都在 ADMIN_KERNEL 的模块里，同名导出是同一个东西', async () => {
    const mods = await loadRoots(ADMIN_KERNEL)
    const exported = new Set(mods.flatMap(([, mod]) => Object.keys(mod)))
    const missing = interfaceMembers('../src/admin/kernel.ts', 'AdminKernel').filter(name => !exported.has(name))
    expect(missing).toEqual([])
    expect(collisions(mods)).toEqual([])
  })

  it('编辑页事件名只在内核 events.js 写一份', async () => {
    const { EDITOR_EVENTS } = await kernelFromPublic<{ EDITOR_EVENTS: Record<string, string> }>('events.js')
    expect(Object.keys(EDITOR_EVENTS).sort()).toEqual(interfaceMembers('../src/editor/kernel.ts', 'EditorEvents').sort())
    expect(Object.values(EDITOR_EVENTS).every(name => name.startsWith('fbif:'))).toBe(true)
  })
})
