import { ChevronLeft, ChevronRight, ChevronsUp, Ellipsis } from 'lucide-react'
import type { CSSProperties, KeyboardEvent } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'

export interface PaginationProps {
  /** 一共多少条。 */
  total: number
  /** 每页几条，默认 10。 */
  pageSize?: number
  current?: number
  defaultCurrent?: number
  onChange?: (page: number) => void
  disabled?: boolean
  className?: string
  style?: CSSProperties
}

// 当前页左右各摆 2 页，再远的收成“…”，点“…”一次跳 5 页。飞书分页是照 rc-pagination 做的，页码怎么摆照它
const BUFFER = 2
const JUMP = 5

type Slot = number | 'jump-prev' | 'jump-next'

/** 要摆出来的页码，和飞书一个摆法：比如共 28 页、在第 1 页时是 1 2 3 4 5 … 28。 */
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

const onEnter = (run: () => void) => (event: KeyboardEvent) => {
  if (event.key === 'Enter') run()
}

/** 分页：上一页、页码、跳几页的“…”、下一页。 */
export function Pagination({ total, pageSize = 10, current, defaultCurrent = 1, onChange, disabled, className, style }: PaginationProps) {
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

  const step = (kind: 'prev' | 'next', can: boolean) => (
    <li
      className={cx(`lark-pagination-${kind}`, !can && 'lark-pagination-disabled')}
      aria-disabled={!can}
      tabIndex={can ? 0 : undefined}
      onClick={() => can && go(kind === 'prev' ? page - 1 : page + 1)}
      onKeyDown={onEnter(() => can && go(kind === 'prev' ? page - 1 : page + 1))}
    >
      <button className="lark-pagination-item-link" type="button" tabIndex={-1} disabled={!can} aria-label={kind === 'prev' ? '上一页' : '下一页'}>
        {iconNode(kind === 'prev' ? <ChevronLeft /> : <ChevronRight />)}
      </button>
    </li>
  )

  return (
    <ul className={cx('lark-pagination', disabled && 'lark-pagination-disabled', className)} style={style}>
      {step('prev', canPrev)}
      {list.map((slot, i) => {
        if (typeof slot === 'number') {
          const edge = list[i - 1] === 'jump-prev' ? 'lark-pagination-item-after-jump-prev' : list[i + 1] === 'jump-next' ? 'lark-pagination-item-before-jump-next' : null
          return (
            <li
              key={slot}
              className={cx('lark-pagination-item', `lark-pagination-item-${slot}`, slot === page && 'lark-pagination-item-active', edge)}
              tabIndex={0}
              onClick={() => go(slot)}
              onKeyDown={onEnter(() => go(slot))}
            >
              <a rel="nofollow">{slot}</a>
            </li>
          )
        }
        const target = slot === 'jump-prev' ? page - JUMP : page + JUMP
        return (
          <li
            key={slot}
            className={cx(`lark-pagination-${slot}`, `lark-pagination-${slot}-custom-icon`)}
            tabIndex={0}
            onClick={() => go(target)}
            onKeyDown={onEnter(() => go(target))}
          >
            <a className="lark-pagination-item-link">
              <div className="lark-pagination-item-container">
                {/* 悬停时“…”换成双箭头，飞书是把朝上的双箭头转过来用的 */}
                {iconNode(<ChevronsUp />, 'lark-pagination-item-link-icon', { style: { transform: `rotate(${slot === 'jump-prev' ? -90 : 90}deg)` } })}
                <span className="lark-pagination-item-ellipsis">{iconNode(<Ellipsis />)}</span>
              </div>
            </a>
          </li>
        )
      })}
      {step('next', canNext)}
    </ul>
  )
}
