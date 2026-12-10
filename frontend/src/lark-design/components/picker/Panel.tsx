import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Dayjs } from 'dayjs'
import { useState, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'

// 日期选择、日期范围选择共用的一块日历面板：头（年、月、翻页箭头）和身子（日子、选月、选年三种）。
// 正在看日子还是选月、选年由面板自己管（每次打开弹出层都是新挂上的面板，回到日子）；正显示哪个月由外面管，范围选择两块面板连着翻。
// 结构照 参考/管理后台实测/结构实读/ 里量到的：日历-选月、日历-选年、范围甲-打开。

type Mode = 'date' | 'month' | 'year'

/** 一个日子在这块面板上是什么状态（范围选择用后两种）。 */
export interface DayLook {
  selected?: boolean
  /** 在选中的范围里（两头也算）。 */
  range?: boolean
  /** 在正预览的范围里：定了一头、鼠标停在另一天上。 */
  preview?: boolean
}

export interface PanelProps {
  /**
   * 范围选择两块并排时，这是左边一块（0）还是右边一块（1）；单个日期不写。
   * 单个日期：标题靠左，右边一对按月翻的箭头，周日开头。
   * 范围：标题居中，两边各一个按月翻的箭头（左边一块藏起往后翻的，右边一块藏起往前翻的），周一开头。
   */
  side?: 0 | 1
  /** 正显示哪个月（当月 1 号）。 */
  view: Dayjs
  onView: (view: Dayjs) => void
  today: Dayjs
  isDisabled: (day: Dayjs) => boolean
  look: (day: Dayjs, inView: boolean) => DayLook
  onPick: (day: Dayjs) => void
  /** 鼠标移到一个能选的日子上（范围选择预览用）。 */
  onHover?: (day: Dayjs) => void
}

const WEEK_DAYS = ['日', '一', '二', '三', '四', '五', '六']
// 一屏固定 6 行 × 7 天（量到的几个月都是 6 行）
const WEEKS = 6
// 选月 3 列 4 行，选年一屏 20 年 4 列 5 行（量到的）
const MONTH_COLS = 3
const YEAR_COLS = 4
const YEARS = 20

/** 底色连成一条的几种：选中的范围、正预览的范围、不能选的日子。 */
type Band = 'selected' | 'preview' | 'disabled'

interface Cell {
  key: number
  className: string
  band?: Band
  text: ReactNode
  onClick?: () => void
  onMouseEnter?: () => void
}

const chunk = <T,>(list: T[], size: number) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, i * size + size))

/**
 * 一格一格排成行。格子之间夹一个撑开的空隙，最后一格后面没有。
 * 连着的同一种底色（选中的范围、不能选的日子）：格子本身铺一块圆的，和同一行里左右挨着的同一种之间，
 * 半边和中间的空隙也铺上，连成一条；行头行尾、换了一种就断开（量到的就是这样）。
 */
function Rows({ rows }: { rows: Cell[][] }) {
  const bg = (band: Band | undefined) => band && `lark-picker__cell__range-bg-${band}`
  return (
    <div className="lark-picker-panel-body-content">
      {rows.map((row, r) => (
        <div key={r} className="lark-picker-panel-body-row">
          {row.flatMap((c, i) => {
            const prev = row[i - 1]
            const next = row[i + 1]
            const cell = (
              <div key={c.key} className={c.className} onClick={c.onClick} onMouseEnter={c.onMouseEnter}>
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

/** 一块日历面板。 */
export function Panel({ side, view, onView, today, isDisabled, look, onPick, onHover }: PanelProps) {
  const [mode, setMode] = useState<Mode>('date')
  const range = side !== undefined
  const weekStart = range ? 1 : 0

  // 点一个月、一年：翻到那里、回到日子（只翻日历，不动选中的日子）
  const toDate = (next: Dayjs) => {
    onView(next)
    setMode('date')
  }
  // 按一下箭头翻多少：看日子时一个月，选月时一年，选年时一屏 20 年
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
  // 年、月的字点了进选年、选月，再点一下回到日子；后面的小箭头进选月，选年、选月时朝上，点了回到日子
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
      {arrow(-1, side === 1)}
      {title}
      {arrow(1, side === 0)}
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
        className: cx(
          'lark-picker__cell',
          'lark-picker-date-panel-cell',
          !inView && 'lark-picker__cell-outOfView',
          s.selected && 'lark-picker__cell-selected',
          // 今天只圈本月里的那一格，别的月的灰格子落在今天不圈（量到的范围日历整个浮层只有一个）
          inView && d.isSame(today, 'day') && 'lark-picker__cell-today',
          s.range && 'lark-picker__cell-range',
          s.preview && 'lark-picker__cell-rangePreview',
          disabled && 'lark-picker__cell-disabled',
        ),
        // 别的月的日子不铺底色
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
    // 一屏 20 年，从 20 的整数倍那年起（2026 年落在 2020 到 2039 那一屏）
    const from = Math.floor(view.year() / YEARS) * YEARS
    const years = Array.from({ length: YEARS }, (_, i): Cell => ({
      key: from + i,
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

  // 面板最外层：单个日期是 date-panel，范围的两块是 panel（量到的）
  return (
    <div className={range ? 'lark-picker-panel' : 'lark-picker-date-panel'}>
      <div className="lark-picker-panel-header">
        <div className="lark-picker-panel-header-inner">{head}</div>
      </div>
      {body}
    </div>
  )
}
