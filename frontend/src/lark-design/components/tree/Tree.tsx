import { Check, ChevronRight } from 'lucide-react'
import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { scrollIntoContainer } from '../../useListNav'
import { Checkbox } from '../checkbox/Checkbox'
import { iconNode } from '../icon/icon'
import { conduct, indexTree, pickChecked, toggleCheck, type CheckedStrategy } from './conduct'
import { highlight } from './highlight'

// 结构是照飞书样式表的选择器推的，量过的后台页面里没找到实例：
// div.ud__tree > div.ud__tree__list > div.ud__tree__node（每个看得见的节点一行，平铺，不嵌套），
// 行里依次是 span.__indent（每深一层一个）、span.__expandIcon、span.__checkbox（可勾选时）、span.__label、span.__checker（下拉里选中的对勾）。
// 关键词高亮是 label 里的 span.ud__tree__node-highlight。展开箭头用线条的 ChevronRight，展开时转 90 度。

export interface TreeNodeData {
  /** 整棵树里唯一。 */
  key: string
  title: ReactNode
  /** title 不是纯文字（比如带头像）时给：搜索按它比、高亮也按它显示。 */
  text?: string
  children?: TreeNodeData[]
  /** 整行变灰：不能选、不能勾。 */
  disabled?: boolean
  /** 只是勾选框不能勾。 */
  disableCheckbox?: boolean
  /** false：点这一行不选中（可勾选的树里点行就是勾）。 */
  selectable?: boolean
  /** 文字前面的图标。 */
  icon?: ReactNode
}

export interface TreeExpandInfo {
  node: TreeNodeData
  expanded: boolean
}
export interface TreeSelectInfo {
  node: TreeNodeData
  selected: boolean
}
export interface TreeCheckInfo {
  node: TreeNodeData
  checked: boolean
  /** 半选的节点。 */
  halfCheckedKeys: string[]
}

/** 键盘交给树处理：树形下拉选择里焦点在输入框上，按键转给树。返回 true 表示树用掉了这个键。 */
export interface TreeNav {
  key: (e: KeyboardEvent) => boolean
}

export interface TreeProps {
  treeData: TreeNodeData[]
  /** 展开着的节点。不写就自己管。 */
  expandedKeys?: string[]
  defaultExpandedKeys?: string[]
  /** 一开始全部展开（不写 defaultExpandedKeys 时才看）。 */
  defaultExpandAll?: boolean
  onExpand?: (keys: string[], info: TreeExpandInfo) => void
  /** 点一行能选中，默认能；可勾选的树默认不能（点行就是勾）。 */
  selectable?: boolean
  /** 能选中多行。 */
  multiple?: boolean
  selectedKeys?: string[]
  defaultSelectedKeys?: string[]
  onSelect?: (keys: string[], info: TreeSelectInfo) => void
  /** 每行前面带勾选框，父子联动：勾父节点连带勾上下面的，下面勾了一部分父节点半选。 */
  checkable?: boolean
  /** 父子不联动，各勾各的。 */
  checkStrictly?: boolean
  checkedKeys?: string[]
  defaultCheckedKeys?: string[]
  /** 勾选变了：keys 按 checkedStrategy 给，默认联动后全部勾上的节点。 */
  onCheck?: (keys: string[], info: TreeCheckInfo) => void
  /** 交给 onCheck 的节点：all 全部勾上的（默认）；parent 整枝勾上只给最上面那个；child 只给叶子。 */
  checkedStrategy?: CheckedStrategy
  /** 按关键词筛：只留下文字里有它的节点和它们的上级，上级自动展开，关键词标蓝。 */
  searchValue?: string
  /** 整棵树不能点。 */
  disabled?: boolean
  /** 每一层画一条竖的引导线。 */
  showLine?: boolean
  /** 最高多高（像素数或 CSS 长度），超出在树里滚动。 */
  height?: number | string
  /** 没有节点（或搜不到）时显示的字。 */
  notFound?: ReactNode
  /** 选中的行右边打一个蓝色对勾（下拉里那种）。 */
  showSelectedMark?: boolean
  /** 能用 Tab 走到树上、用方向键走（默认能）。树形下拉选择里焦点在输入框上，它传 false 再把按键通过 navRef 转进来。 */
  focusable?: boolean
  navRef?: Ref<TreeNav>
  className?: string
  style?: CSSProperties
}

interface Row {
  node: TreeNodeData
  level: number
  parent?: string
  hasChildren: boolean
  expanded: boolean
}

const textOf = (n: TreeNodeData) => n.text ?? (typeof n.title === 'string' || typeof n.title === 'number' ? String(n.title) : '')
const allParents = (list: TreeNodeData[], out: string[] = []): string[] => {
  for (const n of list) if (n.children?.length) out.push(n.key, ...allParents(n.children))
  return out
}

/** 搜索时留下的节点：自己对得上、或者下面有对得上的；对得上的节点的上级都要展开。 */
function searchTree(list: TreeNodeData[], needle: string) {
  const keep = new Set<string>()
  const open = new Set<string>()
  const walk = (nodes: TreeNodeData[]): boolean => {
    let any = false
    for (const n of nodes) {
      const below = n.children?.length ? walk(n.children) : false
      if (below) open.add(n.key)
      if (below || textOf(n).toLowerCase().includes(needle)) {
        keep.add(n.key)
        any = true
      }
    }
    return any
  }
  walk(list)
  return { keep, open }
}

/**
 * 树形控件：一层层展开收起的节点，能选中、能勾选（父子联动、半选）、能按关键词筛。
 * 键盘：上下走、右展开或进第一个孩子、左收起或回到父节点、回车或空格选中（可勾选时是勾）。
 */
export function Tree({
  treeData,
  expandedKeys,
  defaultExpandedKeys,
  defaultExpandAll = false,
  onExpand,
  checkable = false,
  selectable = !checkable,
  multiple = false,
  selectedKeys,
  defaultSelectedKeys = [],
  onSelect,
  checkStrictly = false,
  checkedKeys,
  defaultCheckedKeys = [],
  onCheck,
  checkedStrategy = 'all',
  searchValue = '',
  disabled = false,
  showLine = false,
  height,
  notFound = '暂无数据',
  showSelectedMark = false,
  focusable = true,
  navRef,
  className,
  style,
}: TreeProps) {
  const [expanded, setExpanded] = useControlled(expandedKeys, defaultExpandedKeys ?? (defaultExpandAll ? allParents(treeData) : []))
  const [selected, setSelected] = useControlled(selectedKeys, defaultSelectedKeys)
  const [checkedRaw, setCheckedRaw] = useControlled(checkedKeys, defaultCheckedKeys)

  const index = useMemo(() => indexTree(treeData), [treeData])
  const state = useMemo(
    () => (checkStrictly ? { checked: new Set(checkedRaw), half: new Set<string>() } : conduct(index, checkedRaw)),
    [checkStrictly, index, checkedRaw],
  )

  // 搜索时的展开另记一份：关键词一变就换成“对得上的节点的上级全展开”，搜索中手动开合只改这一份，清掉关键词回到原来的展开
  const needle = searchValue.trim().toLowerCase()
  const found = useMemo(() => (needle ? searchTree(treeData, needle) : null), [treeData, needle])
  const [searchOpen, setSearchOpen] = useState<{ needle: string; keys: Set<string> }>({ needle: '', keys: new Set() })
  if (found && searchOpen.needle !== needle) setSearchOpen({ needle, keys: new Set(found.open) })
  const expandedSet = useMemo(() => new Set(expanded), [expanded])
  const openSet = found ? searchOpen.keys : expandedSet

  const rows = useMemo(() => {
    const out: Row[] = []
    const walk = (list: TreeNodeData[], level: number, parent?: string) => {
      for (const node of list) {
        if (found && !found.keep.has(node.key)) continue
        const hasChildren = !!node.children?.length
        const isOpen = hasChildren && openSet.has(node.key)
        out.push({ node, level, parent, hasChildren, expanded: isOpen })
        if (isOpen) walk(node.children!, level + 1, node.key)
      }
    }
    walk(treeData, 0)
    return out
  }, [treeData, found, openSet])

  const selectedSet = new Set(selected)
  const isDisabled = (n: TreeNodeData) => disabled || !!n.disabled

  const toggleExpand = (row: Row) => {
    if (!row.hasChildren) return
    const next = !row.expanded
    if (found) {
      const keys = new Set(searchOpen.keys)
      if (next) keys.add(row.node.key)
      else keys.delete(row.node.key)
      setSearchOpen({ needle, keys })
      return
    }
    const keys = next ? [...expanded, row.node.key] : expanded.filter((k) => k !== row.node.key)
    setExpanded(keys)
    onExpand?.(keys, { node: row.node, expanded: next })
  }

  const check = (node: TreeNodeData) => {
    if (isDisabled(node) || node.disableCheckbox) return
    const on = !state.checked.has(node.key)
    let next: { checked: Set<string>; half: Set<string> }
    if (checkStrictly) {
      const checked = new Set(state.checked)
      if (on) checked.add(node.key)
      else checked.delete(node.key)
      next = { checked, half: new Set() }
    } else next = toggleCheck(index, state.checked, node.key, on)
    setCheckedRaw(pickChecked(index, next.checked, 'all'))
    onCheck?.(pickChecked(index, next.checked, checkStrictly ? 'all' : checkedStrategy), {
      node,
      checked: on,
      halfCheckedKeys: index.order.filter((k) => next.half.has(k)),
    })
  }

  const select = (node: TreeNodeData) => {
    if (isDisabled(node) || node.selectable === false) return
    const on = !selectedSet.has(node.key)
    const keys = multiple ? (on ? [...selected, node.key] : selected.filter((k) => k !== node.key)) : on ? [node.key] : []
    setSelected(keys)
    onSelect?.(keys, { node, selected: on })
  }

  // 点一行：能选就选；可勾选又不能选的就勾；都不行（父节点）就开合
  const activate = (row: Row) => {
    const node = row.node
    if (isDisabled(node)) return
    if (selectable && node.selectable !== false) select(node)
    else if (checkable && !node.disableCheckbox) check(node)
    else toggleExpand(row)
  }

  // 键盘走到的那一行
  const [active, setActive] = useState<string | undefined>(undefined)
  const [focused, setFocused] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const scrollTo = useRef<string | undefined>(undefined)
  const baseId = useId()
  const rowId = (key: string) => `${baseId}-${rows.findIndex((r) => r.node.key === key)}`

  useLayoutEffect(() => {
    const key = scrollTo.current
    scrollTo.current = undefined
    if (key === undefined || !listRef.current) return
    const i = rows.findIndex((r) => r.node.key === key)
    scrollIntoContainer(listRef.current, listRef.current.querySelectorAll<HTMLElement>('.lark-tree__node')[i] ?? null)
  })

  const move = (key: string | undefined) => {
    setActive(key)
    scrollTo.current = key
  }
  const onKey = (e: KeyboardEvent): boolean => {
    if (!rows.length) return false
    const at = rows.findIndex((r) => r.node.key === active)
    const row = rows[at]
    const step = (from: number, dir: 1 | -1) => {
      for (let i = from + dir; i >= 0 && i < rows.length; i += dir) if (!isDisabled(rows[i].node)) return rows[i].node.key
      return undefined
    }
    switch (e.key) {
      case 'ArrowDown':
        move(step(at, 1) ?? row?.node.key ?? step(-1, 1))
        break
      case 'ArrowUp':
        move(at < 0 ? step(rows.length, -1) : step(at, -1) ?? row?.node.key)
        break
      case 'Home':
        move(step(-1, 1))
        break
      case 'End':
        move(step(rows.length, -1))
        break
      case 'ArrowRight':
        if (!row?.hasChildren) return false
        if (!row.expanded) toggleExpand(row)
        else move(rows[at + 1]?.node.key)
        break
      case 'ArrowLeft':
        if (!row) return false
        if (row.expanded) toggleExpand(row)
        else if (row.parent !== undefined) move(row.parent)
        else return false
        break
      case 'Enter':
      case ' ':
        if (!row) return false
        activate(row)
        break
      default:
        return false
    }
    e.preventDefault()
    return true
  }
  useImperativeHandle(navRef, () => ({ key: onKey }))

  const showActive = (focused || !focusable) && active !== undefined

  return (
    <div
      className={cx('lark-tree', className)}
      style={style}
      role="tree"
      aria-multiselectable={multiple || undefined}
      aria-disabled={disabled || undefined}
      tabIndex={focusable && !disabled ? 0 : undefined}
      aria-activedescendant={showActive && rows.some((r) => r.node.key === active) ? rowId(active!) : undefined}
      onKeyDown={focusable ? (e) => void onKey(e) : undefined}
      onFocus={(e) => {
        if (e.target !== e.currentTarget) return
        setFocused(true)
        if (active === undefined || !rows.some((r) => r.node.key === active)) {
          setActive(rows.find((r) => selectedSet.has(r.node.key) && !isDisabled(r.node))?.node.key ?? rows.find((r) => !isDisabled(r.node))?.node.key)
        }
      }}
      onBlur={() => setFocused(false)}
    >
      {rows.length ? (
        <div ref={listRef} className="lark-tree__list" style={height ? { maxHeight: height, overflowY: 'auto' } : undefined}>
          {rows.map((row, i) => {
            const { node, level } = row
            const off = isDisabled(node)
            const isSelected = selectedSet.has(node.key)
            const isActive = showActive && active === node.key
            const checked = state.checked.has(node.key)
            const half = !checked && state.half.has(node.key)
            const label = textOf(node)
            return (
              <div
                key={node.key}
                id={`${baseId}-${i}`}
                role="treeitem"
                aria-level={level + 1}
                aria-expanded={row.hasChildren ? row.expanded : undefined}
                aria-selected={selectable ? isSelected : undefined}
                aria-checked={checkable ? (half ? 'mixed' : checked) : undefined}
                aria-disabled={off || undefined}
                className={cx('lark-tree__node', isSelected && 'lark-tree__node-selected', off && 'lark-tree__node-disabled')}
                // 键盘走到的那行：和鼠标移上去一样的灰底（飞书样式表里没有这一态，写在元素上）
                style={isActive && !isSelected ? { background: 'var(--lark-fill-hover)' } : undefined}
                onClick={() => activate(row)}
                onMouseEnter={() => !off && setActive(node.key)}
              >
                {Array.from({ length: level }, (_, k) => (
                  <span
                    key={k}
                    className="lark-tree__node__indent"
                    // 引导线：竖线对着上一层展开箭头的中线，上下伸进行与行之间的空隙，连成一条
                    style={
                      showLine
                        ? {
                            alignSelf: 'stretch',
                            margin: '-5px 0',
                            background: 'linear-gradient(var(--lark-line-divider-default), var(--lark-line-divider-default)) no-repeat 7px 0 / 1px 100%',
                          }
                        : undefined
                    }
                  />
                ))}
                <span
                  className="lark-tree__node__expandIcon"
                  onClick={(e) => {
                    if (!row.hasChildren) return
                    e.stopPropagation()
                    toggleExpand(row)
                  }}
                >
                  {iconNode(<ChevronRight />, undefined, {
                    style: {
                      display: 'inline-flex',
                      color: off ? 'var(--lark-text-disabled)' : 'var(--lark-icon-n2)',
                      transform: row.expanded ? 'rotate(90deg)' : undefined,
                      transition: 'transform .2s cubic-bezier(.34,.69,.1,1)',
                      visibility: row.hasChildren ? undefined : 'hidden',
                    },
                  })}
                </span>
                {checkable && (
                  <span className="lark-tree__node__checkbox" onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={checked}
                      indeterminate={half}
                      disabled={off || node.disableCheckbox}
                      tabIndex={-1}
                      aria-label={label || undefined}
                      onChange={() => check(node)}
                    />
                  </span>
                )}
                {node.icon != null && iconNode(node.icon, undefined, { style: { marginRight: 6 } })}
                <span className="lark-tree__node__label" title={label || undefined}>
                  {needle && label ? highlight(label, needle, 'lark-tree__node-highlight') : node.title}
                </span>
                {showSelectedMark && isSelected && <span className="lark-tree__node__checker">{iconNode(<Check />)}</span>}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="lark-tree__empty" style={{ padding: '13px 11px' }}>
          {notFound}
        </div>
      )}
    </div>
  )
}
