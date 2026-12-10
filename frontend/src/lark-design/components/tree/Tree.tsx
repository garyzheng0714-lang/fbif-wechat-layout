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
import { VirtualRows } from '../list/VirtualRows'
import { Checkbox } from '../checkbox/Checkbox'
import { iconNode } from '../icon/icon'
import { conduct, indexTree, pickChecked, toggleCheck, type CheckedStrategy } from './conduct'
import { highlight } from './highlight'

export interface TreeNodeData {
  key: string
  title: ReactNode
  text?: string
  children?: TreeNodeData[]
  disabled?: boolean
  disableCheckbox?: boolean
  selectable?: boolean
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
  halfCheckedKeys: string[]
}

export interface TreeNav {
  key: (e: KeyboardEvent) => boolean
}

export interface TreeProps {
  treeData: TreeNodeData[]
  expandedKeys?: string[]
  defaultExpandedKeys?: string[]
  defaultExpandAll?: boolean
  onExpand?: (keys: string[], info: TreeExpandInfo) => void
  selectable?: boolean
  multiple?: boolean
  selectedKeys?: string[]
  defaultSelectedKeys?: string[]
  onSelect?: (keys: string[], info: TreeSelectInfo) => void
  checkable?: boolean
  checkStrictly?: boolean
  checkedKeys?: string[]
  defaultCheckedKeys?: string[]
  onCheck?: (keys: string[], info: TreeCheckInfo) => void
  checkedStrategy?: CheckedStrategy
  searchValue?: string
  disabled?: boolean
  showLine?: boolean
  height?: number | string
  notFound?: ReactNode
  showSelectedMark?: boolean
  focusable?: boolean
  navRef?: Ref<TreeNav>
  onActiveIdChange?: (id: string | undefined) => void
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
  onActiveIdChange,
  className,
  style,
}: TreeProps) {
  const index = useMemo(() => indexTree(treeData), [treeData])
  const initialExpanded = useMemo(() => defaultExpandedKeys ?? (defaultExpandAll ? index.order.filter(key => index.nodes.get(key)?.children?.length) : []), [defaultExpandedKeys, defaultExpandAll, index])
  const [expanded, setExpanded] = useControlled(expandedKeys, initialExpanded)
  const [selected, setSelected] = useControlled(selectedKeys, defaultSelectedKeys)
  const [checkedRaw, setCheckedRaw] = useControlled(checkedKeys, defaultCheckedKeys)

  const state = useMemo(
    () => (checkStrictly ? { checked: new Set(checkedRaw), half: new Set<string>() } : conduct(index, checkedRaw)),
    [checkStrictly, index, checkedRaw],
  )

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

  const selectedSet = useMemo(() => new Set(selected), [selected])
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

  const activate = (row: Row) => {
    const node = row.node
    if (isDisabled(node)) return
    if (selectable && node.selectable !== false) select(node)
    else if (checkable && !node.disableCheckbox) check(node)
    else toggleExpand(row)
  }

  const [active, setActive] = useState<string | undefined>(undefined)
  const [focused, setFocused] = useState(false)
  const hovered = useRef<string>(undefined)
  const baseId = useId()
  const activeIndex = rows.findIndex(row => row.node.key === active)
  const rowKeys = useMemo(() => rows.map(row => row.node.key), [rows])
  const activeId = (focused || !focusable) && activeIndex >= 0 ? `${baseId}-${activeIndex}` : undefined
  useLayoutEffect(() => {
    onActiveIdChange?.(activeId)
  }, [activeId, onActiveIdChange])
  const onKey = (e: KeyboardEvent): boolean => {
    if (!rows.length) return false
    const at = hovered.current !== undefined ? rows.findIndex(r => r.node.key === hovered.current) : activeIndex
    hovered.current = undefined
    const row = rows[at]
    const step = (from: number, dir: 1 | -1) => {
      for (let i = from + dir; i >= 0 && i < rows.length; i += dir) if (!isDisabled(rows[i].node)) return rows[i].node.key
      return undefined
    }
    switch (e.key) {
      case 'ArrowDown':
        setActive(step(at, 1) ?? row?.node.key ?? step(-1, 1))
        break
      case 'ArrowUp':
        setActive(at < 0 ? step(rows.length, -1) : step(at, -1) ?? row?.node.key)
        break
      case 'Home':
        setActive(step(-1, 1))
        break
      case 'End':
        setActive(step(rows.length, -1))
        break
      case 'ArrowRight':
        if (!row?.hasChildren) return false
        if (!row.expanded) toggleExpand(row)
        else setActive(rows[at + 1]?.node.key)
        break
      case 'ArrowLeft':
        if (!row) return false
        if (row.expanded) toggleExpand(row)
        else if (row.parent !== undefined) setActive(row.parent)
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
      aria-activedescendant={activeId}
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
        <VirtualRows items={rows} rowKeys={rowKeys} activeIndex={activeId ? activeIndex : -1} viewport={typeof height === 'number' ? height : undefined} className="lark-tree__list" style={height ? { maxHeight: height, overflowY: 'auto' } : undefined}>
          {(row, i) => {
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
                style={isActive && !isSelected ? { background: 'var(--lark-fill-hover)' } : undefined}
                onClick={() => activate(row)}
                onMouseEnter={() => { hovered.current = off ? undefined : node.key }}
              >
                {Array.from({ length: level }, (_, k) => (
                  <span
                    key={k}
                    className="lark-tree__node__indent"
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
          }}
        </VirtualRows>
      ) : (
        <div className="lark-tree__empty" style={{ padding: '13px 11px' }}>
          {notFound}
        </div>
      )}
    </div>
  )
}
