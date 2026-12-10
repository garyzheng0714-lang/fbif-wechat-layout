// 树形勾选的父子联动：勾上一个节点连带勾上它下面没禁用的全部节点；下面没禁用的孩子全勾上了，它自己也算勾上，勾了一部分就是半选。
// 树形控件、树形下拉选择、级联选择的多选共用这一份，各自只把自己的数据换成 { key, disabled, children } 交进来。

export interface ConductNode {
  key: string
  /** 勾不动：自己点不了，父节点整体勾选时也跳过它，它的勾选状态保持原样。 */
  disabled?: boolean
  disableCheckbox?: boolean
  children?: ConductNode[]
}

export interface TreeIndex {
  nodes: Map<string, ConductNode>
  parent: Map<string, string | undefined>
  /** 先根后子的顺序，从下往上算半选时倒着走。 */
  order: string[]
}

export function indexTree(roots: ConductNode[]): TreeIndex {
  const nodes = new Map<string, ConductNode>()
  const parent = new Map<string, string | undefined>()
  const order: string[] = []
  const walk = (list: ConductNode[] | undefined, up: string | undefined) => {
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

export interface Conducted {
  checked: Set<string>
  half: Set<string>
}

/** 往下：勾上的节点把下面没禁用的都勾上（禁用的节点不往下传）。 */
function spreadDown(index: TreeIndex, checked: Set<string>, key: string, on: boolean) {
  const node = index.nodes.get(key)
  for (const child of node?.children ?? []) {
    if (child.disabled || child.disableCheckbox) continue
    if (on) checked.add(child.key)
    else checked.delete(child.key)
    spreadDown(index, checked, child.key, on)
  }
}

/** 往上：从最深的节点往上，孩子里没禁用的全勾上就勾上父节点，否则去掉父节点的勾、看要不要半选。 */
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

/** 外面给的一组勾选（可能只给了父节点，也可能只给了叶子）整理成联动后的完整状态。 */
export function conduct(index: TreeIndex, keys: Iterable<string>): Conducted {
  const checked = new Set<string>()
  for (const k of keys) if (index.nodes.has(k)) checked.add(k)
  for (const k of [...checked]) if (!index.nodes.get(k)?.disabled && !index.nodes.get(k)?.disableCheckbox) spreadDown(index, checked, k, true)
  return settleUp(index, checked)
}

/** 点一个节点的勾选框：勾上或去掉它和它下面没禁用的全部节点，再往上重新算。 */
export function toggleCheck(index: TreeIndex, current: Set<string>, key: string, on: boolean): Conducted {
  const checked = new Set(current)
  if (on) checked.add(key)
  else checked.delete(key)
  spreadDown(index, checked, key, on)
  // settleUp 自底向上重算所有可联动的父节点，禁用节点的状态始终保留。
  return settleUp(index, checked)
}

/**
 * 交给外面的值用哪些节点：
 * all 全部勾上的；parent 整枝勾上时只给最上面那个（选了整个部门就只记部门）；child 只给叶子。
 */
export type CheckedStrategy = 'all' | 'parent' | 'child'

export function pickChecked(index: TreeIndex, checked: Set<string>, strategy: CheckedStrategy): string[] {
  return index.order.filter((key) => {
    if (!checked.has(key)) return false
    if (strategy === 'all') return true
    const node = index.nodes.get(key)!
    if (node.disabled || node.disableCheckbox) return true
    if (strategy === 'child') return !node.children?.some(child => !child.disabled && !child.disableCheckbox)
    const up = index.parent.get(key)
    const parent = up === undefined ? undefined : index.nodes.get(up)
    return !parent || !checked.has(parent.key) || !!(parent.disabled || parent.disableCheckbox)
  })
}

/** 从已选栏移除一个节点，按左侧树的同一套联动规则算出新值。 */
export function uncheckKey(index: TreeIndex, keys: string[], key: string, strategy: CheckedStrategy) {
  const state = conduct(index, keys)
  const next = toggleCheck(index, state.checked, key, false)
  return [...pickChecked(index, next.checked, strategy), ...keys.filter(k => k !== key && !index.nodes.has(k))]
}
