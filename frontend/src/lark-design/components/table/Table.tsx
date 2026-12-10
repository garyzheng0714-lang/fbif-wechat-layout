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
  /** 区分列用，不写就用 dataIndex。 */
  key?: string
  title: ReactNode
  /** 这一列显示数据里的哪个字段。 */
  dataIndex?: keyof T & string
  /** 自己画格子里的内容：拿到这个字段的值、整行数据和第几行。值的类型跟着 dataIndex 走不了，所以是 any。 */
  render?: (value: any, record: T, index: number) => ReactNode
  /** 数字是像素，也可以写百分比之类的字符串。 */
  width?: number | string
  align?: 'left' | 'center' | 'right'
  /** 横向滚动时钉在左边或右边，要配合 scroll.x 用。 */
  fixed?: 'left' | 'right'
  /** 一行放不下就截成省略号，鼠标放上去看全文。 */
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
  /** 每页几条，默认 10。 */
  pageSize?: number
  current?: number
  defaultCurrent?: number
  onChange?: (page: number) => void
  /** 给了总数就当数据是服务端分好的一页、原样显示；不给就在这里按页切。 */
  total?: number
  /** 分页条靠哪边，默认靠右。 */
  align?: 'left' | 'center' | 'right'
}

export interface TableExpandable<T> {
  /** 展开行渲染内容（如主子订单里的分期子表、明细信息）。 */
  expandedRowRender: (record: T, index: number) => ReactNode
  expandedRowKeys?: TableKey[]
  defaultExpandedRowKeys?: TableKey[]
  onExpandedRowsChange?: (keys: TableKey[]) => void
  onExpand?: (expanded: boolean, record: T) => void
  /** 判断某一行是否可展开，默认全可展开。 */
  rowExpandable?: (record: T) => boolean
  /** 展开列宽度，默认 40。 */
  columnWidth?: number
}

export interface TableProps<T> {
  columns: TableColumn<T>[]
  data: T[]
  /** 每行的唯一标识：字段名或者算法，默认取 key 字段。 */
  rowKey?: (keyof T & string) | ((record: T) => TableKey)
  /** 给了就在最前面加一列勾选框，表头那个是全选。 */
  rowSelection?: TableRowSelection<T>
  /** 给了就开启行展开（如主子订单分期嵌套子表）。 */
  expandable?: TableExpandable<T>
  /** 按它算出的组名分组，每组一个能收起的标题行，组按第一次出现的先后排。 */
  groupBy?: (record: T) => string
  /** 分组标题怎么显示，默认就是组名。 */
  groupTitle?: (group: string, records: T[]) => ReactNode
  /** 收起了哪些组（组名）。给了就由外面管，不给就表格自己记；表头全选只管展开着的组里的行。 */
  collapsedGroups?: ReadonlySet<string>
  defaultCollapsedGroups?: ReadonlySet<string>
  /** 点组标题收起或展开后，拿到新的收起组名单，业务页可以据此同步自己的全选和批量范围。 */
  onCollapsedGroupsChange?: (collapsed: ReadonlySet<string>) => void
  /** 给了就在底下摆分页。 */
  pagination?: TablePagination
  /** x：表格内容宽度，超出就能横着滚；y：表体最高多少像素，超出就竖着滚、表头钉住。 */
  scroll?: { x?: number | 'max-content'; y?: number }
  /** 撑满外面给的高度：表头单独一层不动，表体吃掉剩下的高度、在里面自己滚（飞书的 ud__table-stretch）。外面那一层要有确定的高度。 */
  stretch?: boolean
  /** 列宽按内容算（auto）还是按列定义分（fixed）。 */
  tableLayout?: 'auto' | 'fixed'
  loading?: boolean
  /** 没数据时显示什么。 */
  empty?: ReactNode
  /** 给每一行加事件或属性，比如点整行打开详情。 */
  onRow?: (record: T, index: number) => HTMLAttributes<HTMLTableRowElement>
  className?: string
  style?: CSSProperties
}

// 勾选列的宽度飞书写在样式表里（.lark-table-selection-col），算钉住的位置时要用
const SELECTION_WIDTH = 40
// 飞书给表体的滚动条定的是 11 像素宽；表头钉住时右边要留出同样宽的一格。真实宽度挂上页面后再量
const SCROLLBAR = 11

/** 表格内部的一列：用户给的列，或者最前面的勾选列。 */
type Col<T> = { key: string; width?: number | string; fixed?: 'left' | 'right'; align?: TableColumn<T>['align']; ellipsis?: boolean; className?: string; column?: TableColumn<T> }
type Fix = { className?: string; style?: CSSProperties }

const px = (w: number | string | undefined) => (typeof w === 'number' ? `${w}px` : w)
const hasStyle = (s: CSSProperties) => (Object.values(s).some((v) => v !== undefined) ? s : undefined)

/** 一组列宽：飞书（rc-table）的写法是宽和最小宽都写上。 */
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

// 行的事件和格子的内容分开更新：父页面换点击回调，下一次点击就能拿到新值。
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

/** 飞书管理后台的表格：列定义加数据，勾选、分组、表头钉住、左右钉住的列、分页都在里面。 */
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
  // 优先读行标识。碰到真正缺标识的行才建下标表，翻页、分组后仍指向整份数据里的位置。
  const keyOf = useMemo(() => {
    let fallback: Map<T, number> | undefined
    return (record: T): TableKey => {
      const key = typeof rowKey === 'function' ? rowKey(record) : (record[rowKey] as TableKey | undefined)
      if (key != null) return key
      fallback ??= new Map(data.map((item, i) => [item, i]))
      return fallback.get(record)!
    }
  }, [data, rowKey])

  // ---------- 列 ----------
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
    // 第一列钉在左边时，勾选列与展开列跟着钉住，不然一滚它就把钉住的列挡了
    const leftFix = columns[0]?.fixed === 'left' ? 'left' : undefined
    if (rowSelection) list.unshift({ key: '__selection', fixed: leftFix, className: 'lark-table-selection-column' })
    if (expandable) list.unshift({ key: '__expand', width: expandable.columnWidth ?? 40, fixed: leftFix, className: 'lark-table-row-expand-icon-cell' })
    return list
  }, [columns, !!rowSelection, !!expandable, expandable?.columnWidth])
  const fixColumn = horizontal && cols.some((c) => c.fixed)

  // ---------- 量列宽、滚动条宽、左右还有没有藏着的内容 ----------
  const [measured, setMeasured] = useState<number[] | null>(null)
  const [scrollbar, setScrollbar] = useState(SCROLLBAR)
  const [pingLeft, setPingLeft] = useState(false)
  const [pingRight, setPingRight] = useState(false)
  const measureRef = useRef<HTMLTableRowElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const measuring = fixHeader || horizontal
  const colSignature = cols.map((c) => c.key).join('|')

  // 表头和表体是两张表时，表头的列宽照表体量出来的写，不然对不齐；钉住的列也要靠量出来的宽算位置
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

  // ---------- 钉住的列：位置和类名 ----------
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
      // 表头钉住时表头最右边多一格滚动条位，钉在右边的列要再往左让出它
      const extra = inHeader && showScrollbarCol ? scrollbar : 0
      return {
        className: cx('lark-table-cell-fix-right', cols[i - 1]?.fixed !== 'right' && 'lark-table-cell-fix-right-first'),
        style: { position: 'sticky', right: right[i] + extra },
      }
    }
  }, [cols, measured, fixColumn, scrollbar, showScrollbarCol])
  // 花名册每次都会新建列对象。逐项比影响格子的属性；自定义画格子的函数也要比，它可能引用了新的权限或格式。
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

  // ---------- 分页 ----------
  const pageSize = pagination?.pageSize ?? 10
  const total = pagination?.total ?? data.length
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const [rawPage, setPage] = useControlled(pagination?.current, pagination?.defaultCurrent ?? 1, pagination?.onChange)
  const page = Math.min(Math.max(1, rawPage), pages)
  const localPage = !!pagination && pagination.total === undefined
  const rows = useMemo(() => (localPage ? data.slice((page - 1) * pageSize, page * pageSize) : data), [data, localPage, page, pageSize])

  // ---------- 勾选 ----------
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

  // ---------- 展开行 ----------
  const [expandedKeys, setExpandedKeys] = useControlled<TableKey[]>(expandable?.expandedRowKeys, expandable?.defaultExpandedRowKeys ?? [], expandable?.onExpandedRowsChange)
  const expandedSet = useMemo(() => new Set(expandedKeys), [expandedKeys])
  const toggleExpand = (record: T) => {
    const key = keyOf(record)
    const nextOpen = !expandedSet.has(key)
    const next = nextOpen ? [...expandedKeys, key] : expandedKeys.filter((k) => k !== key)
    setExpandedKeys(next)
    expandable?.onExpand?.(nextOpen, record)
  }

  // ---------- 分组 ----------
  const [collapsed, setCollapsed] = useControlled<ReadonlySet<string>>(collapsedGroups, defaultCollapsedGroups ?? new Set(), onCollapsedGroupsChange)
  const toggleGroup = (group: string) => {
    const next = new Set(collapsed)
    if (!next.delete(group)) next.add(group)
    setCollapsed(next)
  }

  // 全选只管这一页看得见、能勾的行：收起的组里的行看不见，不跟着全选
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
  // 明细也是独立的表格行：单独量高，展开时不替换原数据行。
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
  // 按内容定列宽时，屏外的自定义格子也能改变整列的宽。保留浏览器的原生量宽；固定布局只挂可见行。
  const rowKeys = useMemo(() => {
    if (count < 40 || layout === 'auto') return undefined
    return entries ? entries.map(entry => 'group' in entry ? 'group:' + entry.group : (entry.detail ? 'detail:' : 'record:') + keyOf(entry.record)) : rows.map(record => 'record:' + keyOf(record))
  }, [count, layout, entries, rows, keyOf])
  // 数据行、组名、明细各自估高。
  const rowKinds = useMemo(() => (rowKeys && entries ? entries.map(entry => 'group' in entry ? 1 : entry.detail ? 2 : 0) : undefined), [rowKeys, entries])
  const windowed = useVirtual(count, 47, { height: scroll?.y ?? 650, threshold: layout === 'auto' ? Infinity : 40, keys: rowKeys, adapt: true, kinds: rowKinds })
  const indexed = windowed.enabled || (!!pagination && total >= 40)
  const rowOffset = pagination && !groupBy ? (page - 1) * pageSize : 0
  const ariaCount = indexed ? (pagination && !groupBy ? total + count - rows.length : count) + 1 : undefined
  // ---------- 表头 ----------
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
            {/* 飞书在这里留了“更多勾选方式”的下拉入口，没配时藏着；我们没有下拉菜单，只摆藏着的样子 */}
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

  // ---------- 表体 ----------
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

  // 整行横跨所有列的格子：分组标题、没数据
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
            {/* 横着滚时分组标题钉在左边不跟着走 */}
            <div className="lark-table-group-row-content" style={{ position: 'sticky', left: 0 }}>
              {/* 整条标题都能点，所以小三角是只读的样子，点它也是冒泡到这里收起展开 */}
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

  // 表头钉住或横着滚时，表体第一行是一排看不见的格子，专门用来量每列实际多宽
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

  // ---------- 拼起来 ----------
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
