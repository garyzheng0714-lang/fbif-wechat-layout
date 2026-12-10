import { ChevronDown } from 'lucide-react'
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { useVirtual } from '../../useVirtual'
import { useControlled } from '../../useControlled'
import { Checkbox } from '../checkbox/Checkbox'
import { ExpandButton } from '../expandButton/ExpandButton'
import { iconNode } from '../icon/icon'
import { Loading } from '../loading/Loading'
import { Pagination } from '../pagination/Pagination'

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
  groupBy?: (record: T) => string
  groupTitle?: (group: string, records: T[]) => ReactNode
  collapsedGroups?: ReadonlySet<string>
  defaultCollapsedGroups?: ReadonlySet<string>
  onCollapsedGroupsChange?: (collapsed: ReadonlySet<string>) => void
  pagination?: TablePagination
  scroll?: { x?: number | 'max-content'; y?: number }
  stretch?: boolean
  tableLayout?: 'auto' | 'fixed'
  loading?: boolean
  empty?: ReactNode
  onRow?: (record: T, index: number) => HTMLAttributes<HTMLTableRowElement>
  className?: string
  style?: CSSProperties
}

const SELECTION_WIDTH = 40
const SCROLLBAR = 11

type Col<T> = { key: string; width?: number | string; fixed?: 'left' | 'right'; align?: TableColumn<T>['align']; ellipsis?: boolean; className?: string; column?: TableColumn<T> }
type Fix = { className?: string; style?: CSSProperties }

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
  return c.ellipsis && /fix-(left-last|right-first)/.test(fix.className ?? '') ? <span className="lark-table-cell-content">{node}</span> : node
}

type CellSpec<T> = { key: string; dataIndex?: keyof T & string; render?: TableColumn<T>['render']; className: string; style?: CSSProperties; wrap: boolean; ellipsis?: boolean }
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
  tableLayout,
  loading = false,
  empty = '暂无数据',
  onRow,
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
    if (rowSelection) list.unshift({ key: '__selection', fixed: leftFix, className: 'lark-table-selection-column' })
    if (expandable) list.unshift({ key: '__expand', width: expandable.columnWidth ?? 40, fixed: leftFix, className: 'lark-table-row-expand-icon-cell' })
    return list
  }, [columns, !!rowSelection, !!expandable, expandable?.columnWidth])
  const fixColumn = horizontal && cols.some((c) => c.fixed)

  const [measured, setMeasured] = useState<number[] | null>(null)
  const [scrollbar, setScrollbar] = useState(SCROLLBAR)
  const [pingLeft, setPingLeft] = useState(false)
  const [pingRight, setPingRight] = useState(false)
  const measureRef = useRef<HTMLTableRowElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const measuring = fixHeader || horizontal
  const colSignature = cols.map((c) => c.key).join('|')

  useLayoutEffect(() => {
    const row = measureRef.current
    if (!row) return
    const read = () => {
      const next = Array.from(row.cells, (td) => td.getBoundingClientRect().width)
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
    if (!el) return
    const updateScroll = () => {
      if (headerRef.current) headerRef.current.scrollLeft = el.scrollLeft
      const max = el.scrollWidth - el.clientWidth
      setPingLeft(horizontal && el.scrollLeft > 0)
      setPingRight(horizontal && Math.ceil(el.scrollLeft) < max)
    }
    const readSize = () => {
      if (fixHeader) {
        const cs = getComputedStyle(el)
        const borders = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0)
        setScrollbar(Math.max(0, Math.round(boxSize(el).width - borders - el.clientWidth)))
      }
      updateScroll()
    }
    readSize()
    el.addEventListener('scroll', updateScroll, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(readSize)
    ro?.observe(el)
    if (el.firstElementChild) ro?.observe(el.firstElementChild)
    return () => {
      ro?.disconnect()
      el.removeEventListener('scroll', updateScroll)
    }
  }, [fixHeader, horizontal])

  const showScrollbarCol = fixHeader && scrollbar > 0
  const fixOf = useMemo(() => {
    const widthAt = (i: number) => measured?.[i] ?? (typeof cols[i].width === 'number' ? (cols[i].width as number) : cols[i].column ? 0 : SELECTION_WIDTH)
    const left: number[] = []
    const right: number[] = []
    cols.reduce((sum, _, i) => ((left[i] = sum), sum + widthAt(i)), 0)
    cols.reduceRight((sum, _, i) => ((right[i] = sum), sum + widthAt(i)), 0)
    return (i: number, inHeader = false): Fix => {
      const c = cols[i]
      if (!fixColumn || !c.fixed) return {}
      if (c.fixed === 'left')
        return { className: cx('lark-table-cell-fix-left', cols[i + 1]?.fixed !== 'left' && 'lark-table-cell-fix-left-last'), style: { position: 'sticky', left: left[i] } }
      const extra = inHeader && showScrollbarCol ? scrollbar : 0
      return {
        className: cx('lark-table-cell-fix-right', cols[i - 1]?.fixed !== 'right' && 'lark-table-cell-fix-right-first'),
        style: { position: 'sticky', right: right[i] + extra },
      }
    }
  }, [cols, measured, fixColumn, scrollbar, showScrollbarCol])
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
            wrap: !!col.ellipsis && /fix-(left-last|right-first)/.test(fix.className ?? ''),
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
  const toggleGroup = (group: string) => {
    const next = new Set(collapsed)
    if (!next.delete(group)) next.add(group)
    setCollapsed(next)
  }

  const selectedSet = useMemo(() => new Set(selected), [selected])
  const pageKeys = useMemo(
    () => (rowSelection ? rows.flatMap((r) => (disabledOf(r) || (groupBy && collapsed.has(groupBy(r))) ? [] : [keyOf(r)])) : []),
    [rows, keyOf, !!rowSelection, rowSelection?.getCheckboxProps, groupBy, collapsed],
  )
  const checkedCount = useMemo(() => pageKeys.reduce<number>((n, key) => n + Number(selectedSet.has(key)), 0), [pageKeys, selectedSet])
  const pageKeySet = useMemo(() => new Set(pageKeys), [pageKeys])
  const allChecked = pageKeys.length > 0 && checkedCount === pageKeys.length
  const groups = useMemo(() => {
    const groups = new Map<string, T[]>()
    if (groupBy)
      for (const r of rows) {
        const g = groupBy(r)
        const list = groups.get(g)
        if (list) list.push(r)
        else groups.set(g, [r])
      }

    return groups
  }, [rows, groupBy])
  type Entry = { group: string; records: T[] } | { record: T; index: number; detail?: boolean }
  const grouped = useMemo(() => {
    if (!groupBy) return null
    const result: Entry[] = []
    let index = 0
    for (const [group, records] of groups) {
      result.push({ group, records })
      if (!collapsed.has(group)) records.forEach((record, i) => result.push({ record, index: index + i }))
      index += records.length
    }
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
    return entries ? entries.map(entry => 'group' in entry ? 'group:' + entry.group : (entry.detail ? 'detail:' : 'record:') + keyOf(entry.record)) : rows.map(record => 'record:' + keyOf(record))
  }, [count, layout, entries, rows, keyOf])
  const rowKinds = useMemo(() => (rowKeys && entries ? entries.map(entry => 'group' in entry ? 1 : entry.detail ? 2 : 0) : undefined), [rowKeys, entries])
  const windowed = useVirtual(count, 47, { height: scroll?.y ?? 650, threshold: layout === 'auto' ? Infinity : 40, keys: rowKeys, adapt: true, kinds: rowKinds })
  const indexed = windowed.enabled || (!!pagination && total >= 40)
  const rowOffset = pagination && !groupBy ? (page - 1) * pageSize : 0
  const ariaCount = indexed ? (pagination && !groupBy ? total + count - rows.length : count) + 1 : undefined
  const headerCells = cols.map((c, i) => {
    const fix = fixOf(i, true)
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
  const lastFixed = cols[cols.length - 1]?.fixed
  const scrollbarCell = showScrollbarCol && (
    <th
      key="__scrollbar"
      className={cx('lark-table-cell', 'lark-table-cell-scrollbar', fixColumn && lastFixed === 'right' && 'lark-table-cell-fix-right')}
      style={fixColumn && lastFixed === 'right' ? { position: 'sticky', right: 0 } : undefined}
    />
  )
  const thead = (
    <thead className="lark-table-thead">
      <tr aria-rowindex={indexed ? 1 : undefined}>
        {headerCells}
        {scrollbarCell}
      </tr>
    </thead>
  )

  const selColIndex = expandable ? 1 : 0
  const renderRow = (record: T, index: number, position: number) => {
    const key = keyOf(record)
    const extra = onRow?.(record, index)
    const canExpand = !!expandable && (expandable.rowExpandable ? expandable.rowExpandable(record) : true)
    const isExpanded = canExpand && expandedSet.has(key)
    return (
      <tr
        {...extra}
        key={'record:' + key}
        data-lark-index={windowed.enabled ? position : undefined}
        aria-rowindex={indexed ? rowOffset + position + 2 : undefined}
        data-row-key={key}
        className={cx('lark-table-row', 'lark-table-row-level-0', 'lark-table-row-hoverable', extra?.className)}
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
          <td className={cellClass(cols[selColIndex], fixOf(selColIndex))} style={fixOf(selColIndex).style}>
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
            <td className="lark-table-cell" colSpan={span}>{expandable!.expandedRowRender(entry.record, entry.index)}</td>
          </tr>
        )
      }
      const { group, records } = entry
      const open = !collapsed.has(group)
      return (
        <tr key={`group:${group}`} className="lark-table-group-row" data-lark-index={windowed.enabled ? i : undefined} aria-rowindex={indexed ? i + 2 : undefined}>
          <td className="lark-table-cell lark-table-group-row-cell" colSpan={span}>
            <div className="lark-table-group-row-content" style={{ position: 'sticky', left: 0 }}>
              <div className="lark-table-group-title" onClick={() => toggleGroup(group)}>
                <ExpandButton readonly expanded={open} className="lark-table-group-title-expand-button" aria-label={open ? '收起' : '展开'} />
                {groupTitle ? groupTitle(group, records) : group}
              </div>
            </div>
          </td>
        </tr>
      )
    }
    body = windowed.mapRows(rowAt, (height, from) => (
      <tr key={`space:${from}`} aria-hidden="true">
        <td colSpan={span} style={{ height, padding: 0, border: 0 }} />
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

  const tableStyle: CSSProperties = { tableLayout: layout, ...(horizontal ? { width: scroll?.x, minWidth: '100%' } : null) }
  const columnWidths = cols.map((c) => c.width)

  return (
    <div className={cx('lark-table-wrapper', stretch && 'lark-table-stretch', className)} style={style}>
      <Loading loading={loading}>
        <div
          className={cx(
            'lark-table',
            'lark-table-md',
            'lark-table-highlight-header',
            tableLayout === 'fixed' && 'lark-table-layout-fixed',
            fixHeader && 'lark-table-fixed-header',
            'lark-table-scrollbar-hidden',
            horizontal && 'lark-table-scroll-horizontal',
            fixColumn && cols[0]?.fixed === 'left' && 'lark-table-has-fix-left',
            fixColumn && lastFixed === 'right' && 'lark-table-has-fix-right',
            pingLeft && 'lark-table-ping-left',
            pingRight && 'lark-table-ping-right',
            !rows.length && 'lark-table-empty',
          )}
        >
          <div className="lark-table-container">
            {fixHeader ? (
              <>
                <div ref={headerRef} className="lark-table-header" style={{ overflow: 'hidden' }}>
                  <table style={{ tableLayout: 'fixed' }}>
                    <ColGroup
                      widths={[...(measured ?? cols.map((c) => c.width ?? (c.column ? undefined : SELECTION_WIDTH))), ...(showScrollbarCol ? [scrollbar] : [])]}
                      selectionIndex={rowSelection ? selColIndex : -1}
                    />
                    {thead}
                  </table>
                </div>
                <div ref={scrollRef} className="lark-table-body" style={{ overflowX: horizontal ? 'auto' : undefined, overflowY: 'scroll', maxHeight: scroll?.y }}>
                  <table aria-rowcount={ariaCount} style={tableStyle}>
                    <ColGroup widths={columnWidths} selectionIndex={rowSelection ? selColIndex : -1} />
                    {tbody}
                  </table>
                </div>
              </>
            ) : (
              <div ref={scrollRef} className="lark-table-content" style={horizontal ? { overflowX: 'auto' } : undefined}>
                <table aria-rowcount={ariaCount} style={tableStyle}>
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
