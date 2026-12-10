import { ChevronLeft, ChevronRight, ChevronsUp, Ellipsis } from 'lucide-react'
import type { CSSProperties, HTMLAttributes, KeyboardEvent, Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'

export interface PaginationProps extends Omit<HTMLAttributes<HTMLUListElement>, 'onChange'> {
  total: number
  pageSize?: number
  current?: number
  defaultCurrent?: number
  onChange?: (page: number) => void
  disabled?: boolean
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLUListElement>
}

const BUFFER = 2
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

const onActivate = (run: () => void) => (event: KeyboardEvent) => {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    run()
  }
}

export function Pagination({
  total,
  pageSize = 10,
  current,
  defaultCurrent = 1,
  onChange,
  disabled,
  className,
  style,
  ref,
  ...rest
}: PaginationProps) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const [raw, setPage] = useControlled(current, defaultCurrent, onChange)
  const page = Math.min(Math.max(1, raw), pages)
  const go = (next: number) => {
    const target = Math.min(Math.max(1, next), pages)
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

  return (
    <ul ref={ref} {...rest} className={cx('lark-pagination', disabled && 'lark-pagination-disabled', className)} style={style}>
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
                  <span className="lark-pagination-item-ellipsis">{iconNode(<Ellipsis />)}</span>
                </div>
              </a>
            </li>
          </Tooltip>
        )
      })}
      {step('next', canNext)}
    </ul>
  )
}
