import { ChevronDown } from '../../icons'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { useVirtual } from '../../useVirtual'
import { useControlled } from '../../useControlled'
import { useReducedMotion } from '../../useMediaQuery'
import { Checkbox } from '../checkbox/Checkbox'
import { ExpandButton } from '../expandButton/ExpandButton'
import { iconNode } from '../icon/icon'
import { Loading } from '../loading/Loading'
import { Pagination } from '../pagination/Pagination'
import { ScrollThumbs } from '../scrollThumb/ScrollThumbs'

export type TableKey = string | number

export interface TableColumn<T> {
  key?: string
  title: ReactNode
  dataIndex?: keyof T & string
  render?: (value: any, record: T, index: number) => ReactNode
  width?: number | string
  align?: 'left' | 'center' | 'right'
  fixed?: 'left' | 'right'
  ellipsis?: boolean
  className?: string
}

export interface TableRowSelection<T> {
  selectedRowKeys?: TableKey[]
  defaultSelectedRowKeys?: TableKey[]
  onChange?: (keys: TableKey[], rows: T[]) => void
  getCheckboxProps?: (record: T) => { disabled?: boolean }
}

export interface TablePagination {
  pageSize?: number
  current?: number
  defaultCurrent?: number
  onChange?: (page: number) => void
  total?: number
  align?: 'left' | 'center' | 'right'
}

export interface TableExpandable<T> {
  expandedRowRender: (record: T, index: number) => ReactNode
  expandedRowKeys?: TableKey[]
  defaultExpandedRowKeys?: TableKey[]
  onExpandedRowsChange?: (keys: TableKey[]) => void
  onExpand?: (expanded: boolean, record: T) => void
  rowExpandable?: (record: T) => boolean
  columnWidth?: number
}

export interface TableProps<T> {
  columns: TableColumn<T>[]
  data: T[]
  rowKey?: (keyof T & string) | ((record: T) => TableKey)
  rowSelection?: TableRowSelection<T>
  expandable?: TableExpandable<T>
  groupBy?: (record: T) => string | readonly string[]
  groupTitle?: (group: string, records: T[], level: number) => ReactNode
  collapsedGroups?: ReadonlySet<string>
  defaultCollapsedGroups?: ReadonlySet<string>
  onCollapsedGroupsChange?: (collapsed: ReadonlySet<string>) => void
  pagination?: TablePagination
  scroll?: { x?: number | 'max-content'; y?: number }
  stretch?: boolean
  size?: 'sm' | 'md' | 'lg'
  bordered?: boolean
  highlightHeader?: boolean
  rowHoverable?: boolean
  tableLayout?: 'auto' | 'fixed'
  loading?: boolean
  empty?: ReactNode
  onRow?: (record: T, index: number) => HTMLAttributes<HTMLTableRowElement>
  activeRowKey?: TableKey
  onRowClick?: (record: T, event: MouseEvent<HTMLTableRowElement> | KeyboardEvent<HTMLTableRowElement>) => void
  className?: string
  style?: CSSProperties
}

const SELECTION_WIDTH = 40
const ROW_HEIGHT = { sm: 32, md: 46, lg: 54 }
const ROW_GAP = 4

type GroupNode<T> = { id: string; name: string; level: number; records: T[]; own: T[]; children: Map<string, GroupNode<T>> }
const groupNode = <T,>(id: string, name: string, level: number): GroupNode<T> => ({ id, name, level, records: [], own: [], children: new Map() })
const DEFAULT_COL_MIN = 112
const MIN_SCROLL_VIEW = 160
const MAX_FIX_RATIO = 0.55
const INTERACTIVE = 'a, button, input, select, textarea, label, summary, [contenteditable], [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=combobox], [role=listbox], [role=option], [role=menuitem], [role=tab], .lark-select, .lark-table-selection-column, .lark-table-row-expand-icon-cell'

type Col<T> = { key: string; width?: number | string; fixed?: 'left' | 'right'; align?: TableColumn<T>['align']; ellipsis?: boolean; className?: string; column?: TableColumn<T> }
type Fix = { className?: string; style?: CSSProperties; edge?: boolean }

const px = (w: number | string | undefined) => (typeof w === 'number' ? `${w}px` : w)
const hasStyle = (s: CSSProperties) => (Object.values(s).some((v) => v !== undefined) ? s : undefined)

function ColGroup({ widths, selectionIndex }: { widths: (number | string | undefined)[]; selectionIndex: number }) {
  return (
    <colgroup>
      {widths.map((w, i) => (
        <col key={i} className={selectionIndex >= 0 && i === selectionIndex ? 'lark-table-selection-col' : undefined} style={w === undefined ? undefined : { width: px(w), minWidth: px(w) }} />
      ))}
    </colgroup>
  )
}

function cellClass<T>(c: Col<T>, fix: Fix) {
  return cx('lark-table-cell', c.className, c.column?.className, c.ellipsis && 'lark-table-cell-ellipsis', fix.className)
}
function wrap<T>(c: Col<T>, fix: Fix, node: ReactNode) {
  return c.ellipsis && fix.edge ? <span className="lark-table-cell-content">{node}</span> : node
}

type CellSpec<T> = { key: string; dataIndex?: keyof T & string; render?: TableColumn<T>['render']; className: string; style?: CSSProperties; wrap: boolean; ellipsis?: boolean }
function rowClickLands(event: MouseEvent<HTMLTableRowElement>) {
  if (event.defaultPrevented || event.button !== 0) return false
  const row = event.currentTarget
  const target = event.target as Node
  if (!row.contains(target)) return false
  const picked = window.getSelection()
  if (picked && !picked.isCollapsed && picked.toString() !== '') return false
  const hit = (target.nodeType === 1 ? (target as Element) : target.parentElement)?.closest(INTERACTIVE)
  return !hit || !row.contains(hit)
}

function markSolo(body: HTMLTableSectionElement) {
  const markCell = (td: HTMLTableCellElement) => {
    const only = td.childNodes.length === 1 && td.firstChild!.nodeType === 1 && !td.classList.contains('lark-table-cell-ellipsis')
    td.toggleAttribute('data-lark-solo', only)
  }
  const ownRow = (node: Node | null): node is HTMLTableRowElement => node?.parentNode === body && (node as Element).classList.contains('lark-table-row')
  const markRow = (tr: HTMLTableRowElement) => Array.from(tr.cells, markCell)
  for (const tr of Array.from(body.children)) if (ownRow(tr)) markRow(tr)
  if (typeof MutationObserver === 'undefined') return undefined
  const mo = new MutationObserver((records) => {
    for (const r of records) {
      const t = r.target
      if (t === body) r.addedNodes.forEach((n) => ownRow(n) && markRow(n))
      else if (ownRow(t)) markRow(t)
      else if (ownRow(t.parentNode) && (t as Element).tagName === 'TD') markCell(t as HTMLTableCellElement)
    }
  })
  mo.observe(body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
  return () => mo.disconnect()
}

const RowCells = memo(function RowCells<T>({ record, index, cells }: { record: T; index: number; cells: CellSpec<T>[] }) {
  return (
    <>
      {cells.map((c) => {
        const value = c.dataIndex === undefined ? undefined : record[c.dataIndex]
        const content = c.render ? c.render(value, record, index) : (value as ReactNode)
        return (
          <td key={c.key} className={c.className} style={c.style} title={c.ellipsis && (typeof content === 'string' || typeof content === 'number') ? String(content) : undefined}>
            {c.wrap ? <span className="lark-table-cell-content">{content}</span> : content}
          </td>
        )
      })}
    </>
  )
}) as <T>(props: { record: T; index: number; cells: CellSpec<T>[] }) => ReactNode

const SelectionCheckbox = memo(function SelectionCheckbox({
  rowKey,
  checked,
  disabled,
  toggle,
}: {
  rowKey: TableKey
  checked: boolean
  disabled: boolean
  toggle: (key: TableKey, checked: boolean) => void
}) {
  return <Checkbox aria-label="选中这一行" checked={checked} disabled={disabled} onChange={(next) => toggle(rowKey, next)} />
})

export function Table<T extends object>({
  columns,
  data,
  rowKey = 'key' as keyof T & string,
  rowSelection,
  expandable,
  groupBy,
  groupTitle,
  collapsedGroups,
  defaultCollapsedGroups,
  onCollapsedGroupsChange,
  pagination,
  scroll,
  stretch = false,
  size = 'md',
  bordered = false,
  highlightHeader = true,
  rowHoverable = true,
  tableLayout,
  loading = false,
  empty = '暂无数据',
  onRow,
  activeRowKey,
  onRowClick,
  className,
  style,
}: TableProps<T>) {
  const fixHeader = stretch || scroll?.y !== undefined
  const horizontal = scroll?.x !== undefined
  const keyOf = useMemo(() => {
    let fallback: Map<T, number> | undefined
    return (record: T): TableKey => {
      const key = typeof rowKey === 'function' ? rowKey(record) : (record[rowKey] as TableKey | undefined)
      if (key != null) return key
      fallback ??= new Map(data.map((item, i) => [item, i]))
      return fallback.get(record)!
    }
  }, [data, rowKey])

  const cols = useMemo(() => {
    const list: Col<T>[] = columns.map((c, i) => ({
      key: c.key ?? c.dataIndex ?? String(i),
      width: c.width,
      fixed: c.fixed,
      align: c.align,
      ellipsis: c.ellipsis,
      className: c.className,
      column: c,
    }))
    const leftFix = columns[0]?.fixed === 'left' ? 'left' : undefined
    if (rowSelection) list.unshift({ key: '__selection', width: SELECTION_WIDTH, fixed: leftFix, className: 'lark-table-selection-column' })
    if (expandable) list.unshift({ key: '__expand', width: expandable.columnWidth ?? 40, fixed: leftFix, className: 'lark-table-row-expand-icon-cell' })
    return list
  }, [columns, !!rowSelection, !!expandable, expandable?.columnWidth])
  const fixColumn = horizontal && cols.some((c) => c.fixed)

  const [measuredCells, setMeasured] = useState<number[] | null>(null)
  const measured = measuredCells?.length === cols.length ? measuredCells : null
  const [viewWidth, setViewWidth] = useState(0)
  const [pingLeft, setPingLeft] = useState(false)
  const [pingRight, setPingRight] = useState(false)
  const [scrollY, setScrollY] = useState(false)
  const measureRef = useRef<HTMLTableRowElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  const syncScrollRef = useRef<(() => void) | undefined>(undefined)
  const measuring = fixHeader || horizontal
  const colSignature = JSON.stringify(cols.map((c) => c.key))

  useLayoutEffect(() => {
    const row = measureRef.current
    if (!row) return
    const read = () => {
      const next = Array.from(row.cells, (td) => boxSize(td).width)
      if (next.every((w) => w === 0)) return
      setMeasured((prev) => (prev && prev.length === next.length && prev.every((w, i) => w === next[i]) ? prev : next))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    for (const td of Array.from(row.cells)) ro.observe(td)
    return () => ro.disconnect()
  }, [measuring, colSignature, fixHeader])

  useLayoutEffect(() => {
    const el = scrollRef.current
    const root = rootRef.current
    if (!el || !root) return
    const head = headerRef.current
    const fromBody = () => {
      if (head && head.scrollLeft !== el.scrollLeft) head.scrollLeft = el.scrollLeft
      const table = tableRef.current
      const tableW = table ? boxSize(table).width : 0
      const padRight = typeof getComputedStyle === 'function' ? parseFloat(getComputedStyle(el).paddingRight) || 0 : 0
      const contentW = tableW > 0 ? Math.max(tableW, table!.scrollWidth) + padRight : el.scrollWidth
      const max = contentW - el.clientWidth
      setPingLeft(max > 1 && el.scrollLeft > 0)
      setPingRight(max > 1 && Math.ceil(el.scrollLeft) < max)
    }
    const fromHead = () => {
      if (head && el.scrollLeft !== head.scrollLeft) el.scrollLeft = head.scrollLeft
    }
    const readSize = () => {
      const cw = el.clientWidth
      root.style.setProperty('--lark-table-view', `${cw}px`)
      setViewWidth((prev) => (prev === cw ? prev : cw))
      fromBody()
    }
    syncScrollRef.current = fromBody
    readSize()
    el.addEventListener('scroll', fromBody, { passive: true })
    head?.addEventListener('scroll', fromHead, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(readSize)
    ro?.observe(el)
    if (tableRef.current) ro?.observe(tableRef.current)
    return () => {
      syncScrollRef.current = undefined
      ro?.disconnect()
      el.removeEventListener('scroll', fromBody)
      head?.removeEventListener('scroll', fromHead)
    }
  }, [fixHeader])

  useLayoutEffect(() => {
    const body = tableRef.current?.tBodies[0]
    return body ? markSolo(body) : undefined
  }, [fixHeader])

  const fixes = useMemo(() => {
    const widthAt = (i: number) => measured?.[i] ?? (typeof cols[i].width === 'number' ? (cols[i].width as number) : cols[i].column ? 0 : SELECTION_WIDTH)
    const left: number[] = []
    const right: number[] = []
    const leftTotal = cols.reduce((sum, c, i) => ((left[i] = sum), c.fixed === 'left' ? sum + widthAt(i) : sum), 0)
    const rightTotal = cols.reduceRight((sum, c, i) => ((right[i] = sum), c.fixed === 'right' ? sum + widthAt(i) : sum), 0)
    let allowLeft = fixColumn && leftTotal > 0
    let allowRight = fixColumn && rightTotal > 0
    if (fixColumn && viewWidth > 0) {
      const budget = Math.max(0, Math.min(viewWidth - MIN_SCROLL_VIEW, viewWidth * MAX_FIX_RATIO))
      if ((allowLeft ? leftTotal : 0) + (allowRight ? rightTotal : 0) > budget) {
        allowRight = false
        if (allowLeft && leftTotal > budget) allowLeft = false
      }
    }
    const of = (i: number): Fix => {
      const c = cols[i]
      if (!fixColumn || !c.fixed) return {}
      if (c.fixed === 'left') {
        const edge = cols[i + 1]?.fixed !== 'left'
        if (!allowLeft) return { edge }
        return { edge, className: cx('lark-table-cell-fix-left', edge && 'lark-table-cell-fix-left-last'), style: { position: 'sticky', left: left[i] } }
      }
      const edge = cols[i - 1]?.fixed !== 'right'
      if (!allowRight) return { edge }
      return {
        edge,
        className: cx('lark-table-cell-fix-right', edge && 'lark-table-cell-fix-right-first'),
        style: { position: 'sticky', right: right[i] },
      }
    }
    return {
      of,
      hasLeft: allowLeft,
      hasRight: allowRight,
      inset: { left: allowLeft ? leftTotal : 0, right: allowRight ? rightTotal : 0 },
    }
  }, [cols, measured, fixColumn, viewWidth])
  const fixOf = fixes.of
  const plan = useMemo(
    () =>
      cols.flatMap((col, i) => {
        if (!col.column) return []
        const fix = fixOf(i)
        return [
          {
            key: col.key,
            dataIndex: col.column.dataIndex,
            render: col.column.render,
            className: cellClass(col, fix),
            style: hasStyle({ textAlign: col.align, ...fix.style }),
            wrap: !!col.ellipsis && !!fix.edge,
            ellipsis: col.ellipsis,
          },
        ]
      }),
    [cols, fixOf],
  )
  const previousPlan = useRef<CellSpec<T>[]>([])
  if (
    previousPlan.current.length !== plan.length ||
    plan.some((c, i) => {
      const old = previousPlan.current[i]
      return (
        c.key !== old.key ||
        c.render !== old.render ||
        c.dataIndex !== old.dataIndex ||
        c.className !== old.className ||
        c.ellipsis !== old.ellipsis ||
        c.wrap !== old.wrap ||
        c.style?.left !== old.style?.left ||
        c.style?.right !== old.style?.right ||
        c.style?.textAlign !== old.style?.textAlign
      )
    })
  )
    previousPlan.current = plan
  const cells = previousPlan.current

  const pageSize = pagination?.pageSize ?? 10
  const total = pagination?.total ?? data.length
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const [rawPage, setPage] = useControlled(pagination?.current, pagination?.defaultCurrent ?? 1, pagination?.onChange)
  const page = Math.min(Math.max(1, rawPage), pages)
  const shownPage = useRef(page)
  useLayoutEffect(() => {
    if (shownPage.current === page) return
    shownPage.current = page
    if (scrollRef.current) scrollRef.current.scrollTop = 0
  }, [page])
  const localPage = !!pagination && pagination.total === undefined
  const rows = useMemo(() => (localPage ? data.slice((page - 1) * pageSize, page * pageSize) : data), [data, localPage, page, pageSize])

  const [selected, setSelected] = useControlled(rowSelection?.selectedRowKeys, rowSelection?.defaultSelectedRowKeys ?? [])
  const select = (keys: TableKey[]) => {
    setSelected(keys)
    if (rowSelection?.onChange) {
      const chosen = new Set(keys)
      rowSelection.onChange(
        keys,
        data.filter((r) => chosen.has(keyOf(r))),
      )
    }
  }
  const selection = useRef({ selected, select })
  useLayoutEffect(() => {
    selection.current = { selected, select }
  })
  const toggleRow = useCallback((key: TableKey, checked: boolean) => {
    const { selected, select } = selection.current
    select(checked ? [...selected, key] : selected.filter((k) => k !== key))
  }, [])
  const disabledOf = (record: T) => !!rowSelection?.getCheckboxProps?.(record).disabled

  const [expandedKeys, setExpandedKeys] = useControlled<TableKey[]>(expandable?.expandedRowKeys, expandable?.defaultExpandedRowKeys ?? [], expandable?.onExpandedRowsChange)
  const expandedSet = useMemo(() => new Set(expandedKeys), [expandedKeys])
  const toggleExpand = (record: T) => {
    const key = keyOf(record)
    const nextOpen = !expandedSet.has(key)
    const next = nextOpen ? [...expandedKeys, key] : expandedKeys.filter((k) => k !== key)
    setExpandedKeys(next)
    expandable?.onExpand?.(nextOpen, record)
  }

  const [collapsed, setCollapsed] = useControlled<ReadonlySet<string>>(collapsedGroups, defaultCollapsedGroups ?? new Set(), onCollapsedGroupsChange)
  const reducedMotion = useReducedMotion()
  const recentOpen = useRef<string | null>(null)
  const toggleGroup = (group: string) => {
    const next = new Set(collapsed)
    if (next.delete(group)) {
      if (!reducedMotion) recentOpen.current = group
    } else {
      next.add(group)
      if (recentOpen.current === group) recentOpen.current = null
    }
    setCollapsed(next)
  }

  useLayoutEffect(() => {
    const opened = recentOpen.current
    recentOpen.current = null
    if (!opened || reducedMotion) return
    const bodyEl = tableRef.current?.tBodies[0]
    if (!bodyEl) return
    const rowsEl = Array.from(bodyEl.children) as HTMLTableRowElement[]
    const headIdx = rowsEl.findIndex((tr) => tr.dataset.groupKey === opened)
    if (headIdx < 0) return
    const baseLevel = Number(rowsEl[headIdx].dataset.groupLevel ?? 0)
    const slide = (scrollRef.current?.scrollLeft ?? 0) === 0
    let shown = 0
    for (let k = headIdx + 1; k < rowsEl.length && shown < 12; k++) {
      const tr = rowsEl[k]
      if (tr.classList.contains('lark-table-group-row') && Number(tr.dataset.groupLevel ?? 0) <= baseLevel) break
      if (!tr.classList.contains('lark-table-row') && !tr.classList.contains('lark-table-group-row')) continue
      if (typeof tr.animate === 'function') {
        const from = slide ? { opacity: 0, transform: 'translateY(-4px)' } : { opacity: 0 }
        const to = slide ? { opacity: 1, transform: 'translateY(0)' } : { opacity: 1 }
        tr.animate([from, to], { duration: 150, delay: Math.min(shown, 6) * 14, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' })
      }
      shown++
    }
  }, [collapsed, reducedMotion])

  const pathOf = (r: T): readonly string[] => {
    const g = groupBy!(r)
    return typeof g === 'string' ? [g] : g
  }
  const hiddenByGroup = (r: T) => {
    if (!groupBy || !collapsed.size) return false
    const path = pathOf(r)
    return path.some((_, i) => collapsed.has(path.slice(0, i + 1).join('\n')))
  }
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const pageKeys = useMemo(
    () => (rowSelection ? rows.flatMap((r) => (disabledOf(r) || hiddenByGroup(r) ? [] : [keyOf(r)])) : []),
    [rows, keyOf, !!rowSelection, rowSelection?.getCheckboxProps, groupBy, collapsed],
  )
  const checkedCount = useMemo(() => pageKeys.reduce<number>((n, key) => n + Number(selectedSet.has(key)), 0), [pageKeys, selectedSet])
  const pageKeySet = useMemo(() => new Set(pageKeys), [pageKeys])
  const allChecked = pageKeys.length > 0 && checkedCount === pageKeys.length
  const groups = useMemo(() => {
    const root = groupNode<T>('', '', -1)
    if (groupBy)
      for (const r of rows) {
        let node = root
        for (const name of pathOf(r)) {
          let next = node.children.get(name)
          if (!next) node.children.set(name, (next = groupNode<T>(node === root ? name : `${node.id}\n${name}`, name, node.level + 1)))
          next.records.push(r)
          node = next
        }
        node.own.push(r)
      }

    return root
  }, [rows, groupBy])
  type Entry = { group: GroupNode<T> } | { record: T; index: number; detail?: boolean }
  const grouped = useMemo(() => {
    if (!groupBy) return null
    const result: Entry[] = []
    let index = 0
    const walk = (node: GroupNode<T>) => {
      if (node !== groups) {
        result.push({ group: node })
        if (collapsed.has(node.id)) {
          index += node.records.length
          return
        }
      }
      for (const record of node.own) result.push({ record, index: index++ })
      node.children.forEach(walk)
    }
    walk(groups)
    return result
  }, [groups, collapsed, groupBy])
  const entries = useMemo(() => {
    if (!expandable || !expandedSet.size) return grouped
    const result: Entry[] = []
    const add = (entry: Entry) => {
      result.push(entry)
      if ('record' in entry && expandedSet.has(keyOf(entry.record)) && (expandable.rowExpandable?.(entry.record) ?? true)) {
        result.push({ ...entry, detail: true })
      }
    }
    if (grouped) grouped.forEach(add)
    else rows.forEach((record, index) => add({ record, index }))
    return result
  }, [grouped, rows, keyOf, expandedSet, expandable])
  const count = entries?.length ?? rows.length
  const layout = tableLayout ?? (fixColumn ? (scroll?.x === 'max-content' ? 'auto' : 'fixed') : fixHeader || cols.some((c) => c.ellipsis) ? 'fixed' : 'auto')
  const rowKeys = useMemo(() => {
    if (count < 40 || layout === 'auto') return undefined
    return entries ? entries.map(entry => 'group' in entry ? 'group:' + entry.group.id : (entry.detail ? 'detail:' : 'record:') + keyOf(entry.record)) : rows.map(record => 'record:' + keyOf(record))
  }, [count, layout, entries, rows, keyOf])
  const rowKinds = useMemo(() => (rowKeys && entries ? entries.map(entry => 'group' in entry ? (entry.group.level ? 2 : 1) : entry.detail ? 3 : 0) : undefined), [rowKeys, entries])
  const windowed = useVirtual(count, ROW_HEIGHT[size] + ROW_GAP, { height: scroll?.y ?? 650, gap: ROW_GAP, threshold: layout === 'auto' ? Infinity : 40, keys: rowKeys, adapt: true, kinds: rowKinds })
  const indexed = windowed.enabled || (!!pagination && total >= 40)
  const rowOffset = pagination && !groupBy ? (page - 1) * pageSize : 0
  const ariaCount = indexed ? (pagination && !groupBy ? total + count - rows.length : count) + 1 : undefined
  const headerCells = cols.map((c, i) => {
    const fix = fixOf(i)
    if (!c.column) {
      if (c.key === '__expand') return <th key={c.key} className={cellClass(c, fix)} style={fix.style} aria-label="展开" />
      return (
        <th key={c.key} className={cellClass(c, fix)} style={fix.style}>
          <div className="lark-table-selection">
            <Checkbox
              aria-label="全选"
              checked={allChecked}
              indeterminate={checkedCount > 0 && !allChecked}
              disabled={pageKeys.length === 0}
              onChange={(checked) => select(checked ? [...new Set([...selected, ...pageKeys])] : selected.filter((k) => !pageKeySet.has(k)))}
            />
            <div className="lark-table-selection-extra" hidden>
              {iconNode(<ChevronDown />)}
            </div>
          </div>
        </th>
      )
    }
    const title = c.column.title
    return (
      <th key={c.key} className={cellClass(c, fix)} style={hasStyle({ textAlign: c.align, ...fix.style })} title={c.ellipsis && typeof title === 'string' ? title : undefined}>
        {wrap(
          c,
          fix,
          <span className="lark-table-column-wrapper">
            <span className="lark-table-column-title">{title}</span>
          </span>,
        )}
      </th>
    )
  })
  const thead = (
    <thead className="lark-table-thead">
      <tr aria-rowindex={indexed ? 1 : undefined}>{headerCells}</tr>
    </thead>
  )

  const selColIndex = expandable ? 1 : 0
  const renderRow = (record: T, index: number, position: number) => {
    const key = keyOf(record)
    const extra = onRow?.(record, index)
    const canExpand = !!expandable && (expandable.rowExpandable ? expandable.rowExpandable(record) : true)
    const isExpanded = canExpand && expandedSet.has(key)
    const active = activeRowKey !== undefined && key === activeRowKey
    return (
      <tr
        {...extra}
        key={'record:' + key}
        data-lark-index={windowed.enabled ? position : undefined}
        aria-rowindex={indexed ? rowOffset + position + 2 : undefined}
        aria-current={active ? 'true' : extra?.['aria-current']}
        data-row-key={key}
        tabIndex={onRowClick ? (extra?.tabIndex ?? 0) : extra?.tabIndex}
        className={cx('lark-table-row', 'lark-table-row-level-0', rowHoverable && 'lark-table-row-hoverable', active && 'lark-table-row-active', onRowClick && 'lark-table-row-clickable', extra?.className)}
        onClick={
          onRowClick
            ? (e) => {
                extra?.onClick?.(e)
                if (rowClickLands(e)) onRowClick(record, e)
              }
            : extra?.onClick
        }
        onKeyDown={
          onRowClick
            ? (e) => {
                extra?.onKeyDown?.(e)
                if (e.defaultPrevented || e.target !== e.currentTarget || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                onRowClick(record, e)
              }
            : extra?.onKeyDown
        }
      >
        {expandable && (
          <td className={cellClass(cols[0], fixOf(0))} style={fixOf(0).style}>
            {canExpand && (
              <ExpandButton
                expanded={isExpanded}
                aria-label={isExpanded ? '收起子表' : '展开子表'}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleExpand(record)
                }}
              />
            )}
          </td>
        )}
        {rowSelection && (
          <td className={cellClass(cols[selColIndex], fixOf(selColIndex))} style={fixOf(selColIndex).style} onClick={(e) => e.stopPropagation()}>
            <SelectionCheckbox rowKey={key} checked={selectedSet.has(key)} disabled={disabledOf(record)} toggle={toggleRow} />
          </td>
        )}
        <RowCells record={record} index={index} cells={cells} />
      </tr>
    )
  }

  const span = cols.length
  let body: ReactNode
  if (!rows.length)
    body = (
      <tr className="lark-table-placeholder">
        <td className="lark-table-cell" colSpan={span}>
          {loading ? <div className="lark-table-empty-loading" /> : <div className="lark-table-empty-wrapper">{empty}</div>}
        </td>
      </tr>
    )
  else {
    const rowAt = (i: number) => {
      const entry = entries?.[i]
      if (!entry) return renderRow(rows[i], i, i)
      if ('record' in entry) {
        if (!entry.detail) return renderRow(entry.record, entry.index, i)
        return (
          <tr key={'detail:' + keyOf(entry.record)} className="lark-table-expanded-row lark-table-expanded-row-level-1"
            data-lark-index={windowed.enabled ? i : undefined} aria-rowindex={indexed ? rowOffset + i + 2 : undefined}>
            <td
              className="lark-table-cell"
              colSpan={span}
              style={expandable!.columnWidth !== undefined ? { paddingLeft: expandable!.columnWidth + 12 } : undefined}
            >
              {expandable!.expandedRowRender(entry.record, entry.index)}
            </td>
          </tr>
        )
      }
      const { id, name, level, records } = entry.group
      const open = !collapsed.has(id)
      const prev = i > 0 ? entries?.[i - 1] : undefined
      const gap = !prev ? 'first' : 'group' in prev ? (prev.group.level > level ? 'after-branch' : 'after-group') : 'after-row'
      return (
        <tr
          key={`group:${id}`}
          className={level ? 'lark-table-group-row lark-table-group-row-nested' : 'lark-table-group-row'}
          data-group-key={id}
          data-group-level={level}
          data-group-open={open ? 'true' : 'false'}
          data-group-gap={gap}
          data-lark-index={windowed.enabled ? i : undefined}
          aria-rowindex={indexed ? i + 2 : undefined}
        >
          <td className="lark-table-cell lark-table-group-row-cell" colSpan={span}>
            <div className="lark-table-group-row-content" style={level ? ({ '--lark-table-group-level': level } as CSSProperties) : undefined}>
              <div className="lark-table-group-title" onClick={() => toggleGroup(id)}>
                <ExpandButton readonly expanded={open} className="lark-table-group-title-expand-button" aria-label={open ? '收起' : '展开'} />
                {groupTitle ? groupTitle(name, records, level) : name}
              </div>
            </div>
          </td>
        </tr>
      )
    }
    body = windowed.mapRows(rowAt, (height, from) => (
      <tr key={`space:${from}`} aria-hidden="true">
        <td colSpan={span} style={{ height: Math.max(0, height - ROW_GAP), padding: 0, border: 0 }} />
      </tr>
    ))
  }

  const measureRow = measuring && (
    <tr ref={measureRef} aria-hidden="true" className="lark-table-measure-row" style={{ height: 0, fontSize: 0 }}>
      {cols.map((c) => (
        <td key={c.key} style={{ padding: 0, border: 0, height: 0 }}>
          <div style={{ height: 0, overflow: 'hidden' }}>&nbsp;</div>
        </td>
      ))}
    </tr>
  )
  const tbody = (
    <tbody ref={windowed.ref} style={windowed.enabled ? { overflowAnchor: 'none' } : undefined} className="lark-table-tbody">
      {measureRow}
      {body}
    </tbody>
  )

  const hasStringWidth = cols.some((c) => typeof c.width === 'string')
  const minTableWidth = hasStringWidth
    ? 0
    : cols.reduce((sum, c) => sum + (typeof c.width === 'number' ? c.width : DEFAULT_COL_MIN), 0)
  const numericScrollX = typeof scroll?.x === 'number' ? Math.max(scroll.x, minTableWidth) : undefined
  const columnWidths = cols.map((c) => c.width)
  const needsHorizontal = horizontal || (minTableWidth > 0 && viewWidth > 0 && minTableWidth > viewWidth)
  const tableStyle: CSSProperties = {
    tableLayout: layout,
    ...(horizontal
      ? { width: scroll?.x === 'max-content' ? 'max-content' : numericScrollX, minWidth: '100%' }
      : minTableWidth > 0
        ? { minWidth: `${minTableWidth}px` }
        : null),
  }
  const measuredSum = measured ? measured.reduce((s, w) => s + w, 0) : 0
  const headerTableStyle: CSSProperties = {
    tableLayout: 'fixed',
    ...(measuredSum > 0
      ? { width: `${measuredSum}px`, minWidth: '100%' }
      : numericScrollX !== undefined
        ? { width: numericScrollX, minWidth: '100%' }
        : minTableWidth > 0
          ? { minWidth: `${minTableWidth}px` }
          : null),
  }

  return (
    <div className={cx('lark-table-wrapper', stretch && 'lark-table-stretch', className)} style={style}>
      <Loading loading={loading} inert={loading || undefined}>
        <div
          ref={rootRef}
          data-reduced-motion={reducedMotion ? 'true' : undefined}
          className={cx(
            'lark-table',
            `lark-table-${size}`,
            bordered && 'lark-table-bordered',
            highlightHeader && 'lark-table-highlight-header',
            tableLayout === 'fixed' && 'lark-table-layout-fixed',
            fixHeader && 'lark-table-fixed-header',
            needsHorizontal && 'lark-table-scroll-horizontal',
            fixHeader && scrollY && 'lark-table-scroll-vertical',
            fixes.hasLeft && 'lark-table-has-fix-left',
            fixes.hasRight && 'lark-table-has-fix-right',
            pingLeft && 'lark-table-ping-left',
            pingRight && 'lark-table-ping-right',
            !rows.length && 'lark-table-empty',
          )}
        >
          <div className="lark-table-container">
            {fixHeader ? (
              <>
                <div ref={headerRef} className="lark-table-header" style={{ overflow: 'hidden' }}>
                  <table style={headerTableStyle}>
                    <ColGroup
                      widths={measured ?? columnWidths.map((w, i) => w ?? (cols[i].column ? undefined : SELECTION_WIDTH))}
                      selectionIndex={rowSelection ? selColIndex : -1}
                    />
                    {thead}
                  </table>
                </div>
                <div ref={scrollRef} className="lark-table-body" style={{ overflowX: needsHorizontal ? 'auto' : undefined, overflowY: 'auto', maxHeight: scroll?.y }}>
                  <ScrollThumbs scrollRef={scrollRef} hoverRef={rootRef} inset={fixes.inset} onSync={() => syncScrollRef.current?.()} onAxesChange={({ y }) => setScrollY((prev) => (prev === y ? prev : y))} />
                  <table ref={tableRef} aria-rowcount={ariaCount} style={tableStyle}>
                    <ColGroup widths={columnWidths} selectionIndex={rowSelection ? selColIndex : -1} />
                    {tbody}
                  </table>
                </div>
              </>
            ) : (
              <div ref={scrollRef} className="lark-table-content" style={horizontal ? { overflowX: 'auto' } : undefined}>
                <ScrollThumbs scrollRef={scrollRef} hoverRef={rootRef} inset={fixes.inset} onSync={() => syncScrollRef.current?.()} />
                <table ref={tableRef} aria-rowcount={ariaCount} style={tableStyle}>
                  <ColGroup widths={columnWidths} selectionIndex={rowSelection ? selColIndex : -1} />
                  {thead}
                  {tbody}
                </table>
              </div>
            )}
          </div>
        </div>
        {pagination && total > 0 && (
          <Pagination
            className={cx('lark-table-pagination', `lark-table-pagination-${pagination.align ?? 'right'}`)}
            total={total}
            pageSize={pageSize}
            current={page}
            onChange={setPage}
          />
        )}
      </Loading>
    </div>
  )
}
