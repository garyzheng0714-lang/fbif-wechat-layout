export interface ConductNode {
  key: string
  disabled?: boolean
  disableCheckbox?: boolean
  children?: this[]
}

interface TreeIndex<T extends ConductNode = ConductNode> {
  nodes: Map<string, T>
  parent: Map<string, string | undefined>
  order: string[]
}

export function indexTree<T extends ConductNode>(roots: T[]): TreeIndex<T> {
  const nodes = new Map<string, T>()
  const parent = new Map<string, string | undefined>()
  const order: string[] = []
  const walk = (list: T[] | undefined, up: string | undefined) => {
    for (const n of list ?? []) {
      nodes.set(n.key, n)
      parent.set(n.key, up)
      order.push(n.key)
      walk(n.children, n.key)
    }
  }
  walk(roots, undefined)
  return { nodes, parent, order }
}

interface Conducted {
  checked: Set<string>
  half: Set<string>
}

function spreadDown(index: TreeIndex, checked: Set<string>, key: string, on: boolean) {
  const node = index.nodes.get(key)
  for (const child of node?.children ?? []) {
    if (child.disabled || child.disableCheckbox) continue
    if (on) checked.add(child.key)
    else checked.delete(child.key)
    spreadDown(index, checked, child.key, on)
  }
}

function settleUp(index: TreeIndex, checked: Set<string>): Conducted {
  const half = new Set<string>()
  for (let i = index.order.length - 1; i >= 0; i--) {
    const key = index.order[i]
    const node = index.nodes.get(key)!
    const kids = (node.children ?? []).filter((c) => !c.disabled && !c.disableCheckbox)
    if (!kids.length || node.disabled || node.disableCheckbox) continue
    const all = kids.every((c) => checked.has(c.key))
    const some = kids.some((c) => checked.has(c.key) || half.has(c.key))
    if (all) checked.add(key)
    else {
      checked.delete(key)
      if (some) half.add(key)
    }
  }
  return { checked, half }
}

export function conduct(index: TreeIndex, keys: Iterable<string>): Conducted {
  const checked = new Set(keys)
  for (const key of index.order) {
    const node = index.nodes.get(key)!
    if (!checked.has(key) || node.disabled || node.disableCheckbox) continue
    for (const child of node.children ?? []) {
      if (!child.disabled && !child.disableCheckbox) checked.add(child.key)
    }
  }
  return settleUp(index, checked)
}

export function toggleCheck(index: TreeIndex, current: Set<string>, key: string, on: boolean): Conducted {
  const checked = new Set(current)
  if (on) checked.add(key)
  else checked.delete(key)
  spreadDown(index, checked, key, on)
  return settleUp(index, checked)
}

export type CheckedStrategy = 'all' | 'parent' | 'child'

export function pickChecked(index: TreeIndex, checked: Set<string>, strategy: CheckedStrategy): string[] {
  const loaded = index.order.filter((key) => {
    if (!checked.has(key)) return false
    if (strategy === 'all') return true
    const node = index.nodes.get(key)!
    if (node.disabled || node.disableCheckbox) return true
    if (strategy === 'child') return !node.children?.some(child => !child.disabled && !child.disableCheckbox)
    const up = index.parent.get(key)
    const parent = up === undefined ? undefined : index.nodes.get(up)
    return !parent || !checked.has(parent.key) || !!(parent.disabled || parent.disableCheckbox)
  })
  return [...loaded, ...[...checked].filter(key => !index.nodes.has(key))]
}

export function clearEditable(index: TreeIndex, keys: string[], checkable = true) {
  return keys.filter(key => {
    const node = index.nodes.get(key)
    return !node || node.disabled || (checkable && node.disableCheckbox)
  })
}

export function uncheckKey(index: TreeIndex, keys: string[], key: string, strategy: CheckedStrategy) {
  const state = conduct(index, keys)
  const next = toggleCheck(index, state.checked, key, false)
  return pickChecked(index, next.checked, strategy)
}
