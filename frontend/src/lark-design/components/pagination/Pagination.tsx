import { ChevronLeft, ChevronRight, ChevronsUp, MoreHorizontal } from '../../icons'
import { useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'
import { Select } from '../select/Select'
import { Tooltip } from '../tooltip/Tooltip'

export interface PaginationProps extends Omit<HTMLAttributes<HTMLUListElement>, 'onChange'> {
  total: number
  pageSize?: number
  defaultPageSize?: number
  pageSizeOptions?: number[]
  onPageSizeChange?: (pageSize: number) => void
  current?: number
  defaultCurrent?: number
  onChange?: (page: number) => void
  showTotal?: boolean | ((total: number, range: [number, number]) => ReactNode)
  showQuickJumper?: boolean
  simple?: boolean
  disabled?: boolean
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLUListElement>
}

const BUFFER = 2
const validSize = (n: number) => Number.isSafeInteger(n) && n > 0
const JUMP = 5

type Slot = number | 'jump-prev' | 'jump-next'

function slots(current: number, pages: number): Slot[] {
  if (pages <= 3 + BUFFER * 2) return Array.from({ length: pages }, (_, i) => i + 1)
  let left = Math.max(1, current - BUFFER)
  let right = Math.min(current + BUFFER, pages)
  if (current - 1 <= BUFFER) right = 1 + BUFFER * 2
  if (pages - current <= BUFFER) left = pages - BUFFER * 2
  const list: Slot[] = []
  for (let i = left; i <= right; i++) list.push(i)
  if (current - 1 >= BUFFER * 2 && current !== 1 + 2) list.unshift('jump-prev')
  if (pages - current >= BUFFER * 2 && current !== pages - 2) list.push('jump-next')
  if (left !== 1) list.unshift(1)
  if (right !== pages) list.push(pages)
  return list
}

function PageInput({ page, disabled, onCommit, ...rest }: { page?: number; disabled?: boolean; onCommit: (page: number) => void; size?: number; 'aria-label': string }) {
  const [draft, setDraft] = useState<string>()
  const commit = () => {
    const n = Number.parseInt(draft ?? '', 10)
    setDraft(undefined)
    if (Number.isFinite(n)) onCommit(n)
  }
  return (
    <input
      {...rest}
      type="text"
      value={draft ?? (page === undefined ? '' : String(page))}
      disabled={disabled}
      onChange={(e) => setDraft(e.target.value.replace(/\D/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit()
      }}
    />
  )
}

const onActivate = (run: () => void) => (event: KeyboardEvent) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    run()
  }
}

export function Pagination({
  total: rawTotal,
  pageSize: pageSizeProp,
  defaultPageSize = 10,
  pageSizeOptions: sizeOptions,
  onPageSizeChange,
  current,
  defaultCurrent = 1,
  onChange,
  showTotal,
  showQuickJumper,
  simple,
  disabled,
  className,
  style,
  ref,
  ...rest
}: PaginationProps) {
  const total = Number.isSafeInteger(rawTotal) && rawTotal > 0 ? rawTotal : 0
  const [sizeValue, setPageSize] = useControlled(pageSizeProp, defaultPageSize, onPageSizeChange)
  const pageSize = validSize(sizeValue) ? sizeValue : 10
  const pageSizeOptions = sizeOptions?.filter(validSize)
  const pageCount = (size: number) => Math.max(1, Math.ceil(total / size))
  const pages = pageCount(pageSize)
  const [raw, setPage] = useControlled(current, defaultCurrent, onChange)
  const page = Number.isSafeInteger(raw) ? Math.min(Math.max(1, raw), pages) : 1
  const go = (next: number) => {
    if (!Number.isFinite(next)) return
    const target = Math.min(Math.max(1, Math.trunc(next)), pages)
    if (!disabled && target !== page) setPage(target)
  }
  const list = slots(page, pages)
  const canPrev = !disabled && page > 1
  const canNext = !disabled && page < pages

  const step = (kind: 'prev' | 'next', can: boolean) => {
    const label = kind === 'prev' ? '上一页' : '下一页'
    return (
      <Tooltip title={label} disabled={!can}>
        <li
          className={cx(`lark-pagination-${kind}`, !can && 'lark-pagination-disabled')}
          aria-disabled={!can}
          tabIndex={can ? 0 : undefined}
          onClick={() => can && go(kind === 'prev' ? page - 1 : page + 1)}
          onKeyDown={can ? onActivate(() => go(kind === 'prev' ? page - 1 : page + 1)) : undefined}
        >
          <button className="lark-pagination-item-link" type="button" tabIndex={-1} disabled={!can} aria-label={label}>
            {iconNode(kind === 'prev' ? <ChevronLeft /> : <ChevronRight />)}
          </button>
        </li>
      </Tooltip>
    )
  }

  const changeSize = (value: string) => {
    const size = Number(value)
    if (disabled || !validSize(size) || size === pageSize) return
    setPageSize(size)
    const last = pageCount(size)
    if (page > last) setPage(last)
  }
  const range: [number, number] = [total ? (page - 1) * pageSize + 1 : 0, Math.min(page * pageSize, total)]
  const totalText = showTotal ? <li className="lark-pagination-total-text">{typeof showTotal === 'function' ? showTotal(total, range) : `共 ${total} 条`}</li> : null
  const options =
    pageSizeOptions?.length || showQuickJumper ? (
      <li className="lark-pagination-options">
        {pageSizeOptions?.length ? (
          <Select
            size="sm"
            className="lark-pagination-options-size-changer"
            value={String(pageSize)}
            disabled={disabled}
            onChange={changeSize}
            options={pageSizeOptions.map((n) => ({ value: String(n), label: `${n} 条/页` }))}
          />
        ) : null}
        {showQuickJumper ? (
          <div className="lark-pagination-options-quick-jumper">
            跳至
            <PageInput aria-label="跳至页码" disabled={disabled} onCommit={go} />页
          </div>
        ) : null}
      </li>
    ) : null

  if (simple)
    return (
      <ul ref={ref} {...rest} className={cx('lark-pagination', 'lark-pagination-simple', disabled && 'lark-pagination-disabled', className)} style={style}>
        {totalText}
        {step('prev', canPrev)}
        <li className="lark-pagination-simple-pager" title={`${page}/${pages}`}>
          <PageInput key={page} aria-label="当前页码" size={3} page={page} disabled={disabled} onCommit={go} />
          <span className="lark-pagination-slash">/</span>
          {pages}
        </li>
        {step('next', canNext)}
      </ul>
    )

  return (
    <ul ref={ref} {...rest} className={cx('lark-pagination', disabled && 'lark-pagination-disabled', className)} style={style}>
      {totalText}
      {step('prev', canPrev)}
      {list.map((slot, i) => {
        if (typeof slot === 'number') {
          const active = slot === page
          const edge = list[i - 1] === 'jump-prev' ? 'lark-pagination-item-after-jump-prev' : list[i + 1] === 'jump-next' ? 'lark-pagination-item-before-jump-next' : null
          return (
            <li
              key={slot}
              aria-current={active ? 'page' : undefined}
              className={cx('lark-pagination-item', `lark-pagination-item-${slot}`, active && 'lark-pagination-item-active', edge)}
              tabIndex={disabled ? undefined : 0}
              onClick={() => go(slot)}
              onKeyDown={disabled ? undefined : onActivate(() => go(slot))}
            >
              <a rel="nofollow">{slot}</a>
            </li>
          )
        }
        const target = slot === 'jump-prev' ? page - JUMP : page + JUMP
        const label = `${slot === 'jump-prev' ? '向前' : '向后'} ${JUMP} 页`
        return (
          <Tooltip key={slot} title={label} disabled={disabled}>
            <li
              className={cx(`lark-pagination-${slot}`, `lark-pagination-${slot}-custom-icon`)}
              tabIndex={disabled ? undefined : 0}
              aria-label={label}
              onClick={() => go(target)}
              onKeyDown={disabled ? undefined : onActivate(() => go(target))}
            >
              <a className="lark-pagination-item-link">
                <div className="lark-pagination-item-container">
                  {iconNode(<ChevronsUp />, 'lark-pagination-item-link-icon', { style: { transform: `rotate(${slot === 'jump-prev' ? -90 : 90}deg)` } })}
                  <span className="lark-pagination-item-ellipsis">{iconNode(<MoreHorizontal />)}</span>
                </div>
              </a>
            </li>
          </Tooltip>
        )
      })}
      {step('next', canNext)}
      {options}
    </ul>
  )
}
