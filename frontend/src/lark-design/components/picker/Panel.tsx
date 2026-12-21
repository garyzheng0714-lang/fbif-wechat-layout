import { ChevronDown, ChevronLeft, ChevronRight } from '../../icons'
import type { Dayjs } from 'dayjs'
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'

type Mode = 'date' | 'month' | 'year'

export interface DayLook {
  selected?: boolean
  range?: boolean
  preview?: boolean
}

interface PanelProps {
  side?: 0 | 1
  singleNav?: boolean
  weekStart?: 0 | 1
  view: Dayjs
  onView: (view: Dayjs) => void
  today: Dayjs
  isDisabled: (day: Dayjs) => boolean
  look: (day: Dayjs, inView: boolean) => DayLook
  onPick: (day: Dayjs) => void
  onHover?: (day: Dayjs) => void
}

const WEEK_DAYS = ['日', '一', '二', '三', '四', '五', '六']
const WEEKS = 6
const MONTH_COLS = 3
const YEAR_COLS = 4
const YEARS = 20

type Band = 'selected' | 'preview' | 'disabled'

interface Cell {
  key: number
  className: string
  band?: Band
  text: ReactNode
  preferred?: boolean
  onClick?: () => void
  onMouseEnter?: () => void
}

const chunk = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size))

function Rows({ rows }: { rows: Cell[][] }) {
  const root = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState<number>()
  const cells = rows.flat()
  const available = cells.filter(cell => cell.onClick)
  const tabStop = available.find(cell => cell.key === focused) ?? available.find(cell => cell.preferred) ?? available[0]
  const navigate = (event: KeyboardEvent, index: number) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      cells[index].onClick?.()
      return
    }
    const columns = rows[0].length
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key]
    if (!step) return
    event.preventDefault()
    for (let next = index + step; next >= 0 && next < cells.length; next += step) {
      if (!cells[next].onClick) continue
      root.current?.querySelector<HTMLElement>(`[data-cell="${cells[next].key}"]`)?.focus()
      return
    }
  }
  const bg = (band: Band | undefined) => band && `lark-picker__cell__range-bg-${band}`
  return (
    <div ref={root} className="lark-picker-panel-body-content">
      {rows.map((row, r) => (
        <div key={r} className="lark-picker-panel-body-row">
          {row.flatMap((c, i) => {
            const prev = row[i - 1]
            const next = row[i + 1]
            const cell = (
              <div
                key={c.key} data-cell={c.key} className={c.className}
                tabIndex={c === tabStop ? 0 : -1}
                onKeyDown={event => navigate(event, r * rows[0].length + i)}
                onFocus={() => setFocused(c.key)}
                onClick={c.onClick} onMouseEnter={c.onMouseEnter}
              >
                <div className={cx('lark-picker__cell__range__before', prev?.band === c.band && bg(c.band))} />
                <div className={cx('lark-picker__cell__range__after', next?.band === c.band && bg(c.band))} />
                <div className={cx('lark-picker__cell__range', bg(c.band))}>
                  <div className="lark-picker__cell__inner">{c.text}</div>
                </div>
              </div>
            )
            if (!next) return [cell]
            return [cell, <div key={`${c.key}-space`} className={cx('lark-picker__cell__space', next.band === c.band && bg(c.band))} />]
          })}
        </div>
      ))}
    </div>
  )
}

export function Panel({ side, singleNav = false, weekStart = 1, view, onView, today, isDisabled, look, onPick, onHover }: PanelProps) {
  const [mode, setMode] = useState<Mode>('date')
  const range = side !== undefined

  const toDate = (next: Dayjs) => {
    onView(next)
    setMode('date')
  }
  const [n, unit, word] = mode === 'year' ? [YEARS, 'year', ' 20 年'] as const : mode === 'month' ? [1, 'year', '一年'] as const : [1, 'month', '一个月'] as const
  const arrow = (dir: -1 | 1, hidden = false) => (
    <Button
      variant="icon"
      size="xs"
      className={cx('lark-picker-panel-header-icon', hidden && 'lark-picker-panel-header-icon__hidden')}
      icon={dir < 0 ? <ChevronLeft /> : <ChevronRight />}
      aria-label={(dir < 0 ? '往前' : '往后') + word}
      onClick={() => onView(view.add(dir * n, unit))}
    />
  )
  const toggle = (to: Mode) => setMode(mode === to ? 'date' : to)
  const title = (
    <div className={cx('lark-picker-panel-header-content', range ? 'lark-picker-panel-header-content__center' : 'lark-picker-panel-header-content__left')}>
      <span className="lark-picker-panel-header-btn" onClick={() => toggle('year')}>
        {view.year()}年
      </span>
      <span className="lark-picker-panel-header-btn" onClick={() => toggle('month')}>
        {view.month() + 1}月
      </span>
      <Button
        variant="icon"
        size="xs"
        className="lark-picker-panel-header-icon lark-picker-panel-header-collapse"
        aria-label={mode === 'date' ? '选月份' : '回到日历'}
        onClick={() => setMode(mode === 'date' ? 'month' : 'date')}
      >
        {iconNode(<ChevronDown />, cx('lark-picker-panel-header-rotate', mode !== 'date' && 'lark-picker-panel-header-rotate180'))}
      </Button>
    </div>
  )
  const head = range ? (
    <>
      {arrow(-1, !singleNav && side === 1)}
      {title}
      {arrow(1, !singleNav && side === 0)}
    </>
  ) : (
    <>
      {title}
      {arrow(-1)}
      {arrow(1)}
    </>
  )

  let body: ReactNode
  if (mode === 'date') {
    const start = view.startOf('month')
    const first = start.subtract((start.day() - weekStart + 7) % 7, 'day')
    const days = Array.from({ length: WEEKS * 7 }, (_, i): Cell => {
      const d = first.add(i, 'day')
      const inView = d.isSame(view, 'month')
      const s = look(d, inView)
      const disabled = isDisabled(d)
      return {
        key: d.valueOf(),
        preferred: s.selected || inView && d.isSame(today, 'day'),
        className: cx(
          'lark-picker__cell',
          'lark-picker-date-panel-cell',
          !inView && 'lark-picker__cell-outOfView',
          s.selected && 'lark-picker__cell-selected',
          inView && d.isSame(today, 'day') && 'lark-picker__cell-today',
          s.range && 'lark-picker__cell-range',
          s.preview && 'lark-picker__cell-rangePreview',
          disabled && 'lark-picker__cell-disabled',
        ),
        band: !inView ? undefined : s.range ? 'selected' : s.preview ? 'preview' : disabled ? 'disabled' : undefined,
        text: d.date(),
        onClick: disabled ? undefined : () => onPick(d),
        onMouseEnter: onHover && !disabled ? () => onHover(d) : undefined,
      }
    })
    body = (
      <div className="lark-picker-panel-body">
        <div className="lark-picker-date-panel-weeks">
          {Array.from({ length: 7 }, (_, i) => WEEK_DAYS[(i + weekStart) % 7]).map((w) => (
            <div key={w} className="lark-picker__cell lark-picker-date-panel-cell lark-picker-date-panel-week-cell">
              <div className="lark-picker__cell__inner lark-picker__cell__inner-text">{w}</div>
            </div>
          ))}
        </div>
        <Rows rows={chunk(days, 7)} />
      </div>
    )
  } else if (mode === 'month') {
    const months = Array.from({ length: 12 }, (_, m): Cell => ({
      key: m,
      preferred: m === view.month(),
      className: cx('lark-picker__cell', 'lark-picker-month-panel-cell', m === view.month() && 'lark-picker__cell-selected'),
      text: `${m + 1}月`,
      onClick: () => toDate(view.month(m)),
    }))
    body = (
      <div className="lark-picker-panel-body">
        <Rows rows={chunk(months, MONTH_COLS)} />
      </div>
    )
  } else {
    const from = Math.floor(view.year() / YEARS) * YEARS
    const years = Array.from({ length: YEARS }, (_, i): Cell => ({
      key: from + i,
      preferred: from + i === view.year(),
      className: cx('lark-picker__cell', 'lark-picker-year-panel-cell', from + i === view.year() && 'lark-picker__cell-selected'),
      text: from + i,
      onClick: () => toDate(view.year(from + i)),
    }))
    body = (
      <div className="lark-picker-panel-body lark-picker-year-panel">
        <Rows rows={chunk(years, YEAR_COLS)} />
      </div>
    )
  }

  return (
    <div className={range ? 'lark-picker-panel' : 'lark-picker-date-panel'}>
      <div className="lark-picker-panel-header">
        <div className="lark-picker-panel-header-inner">{head}</div>
      </div>
      {body}
    </div>
  )
}
