import dayjs from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat.js'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'

dayjs.extend(customParseFormat)

// 时间选择、时间范围选择共用：时分秒三列、底下一排按钮，和时间字的读写。
// 飞书样式表里时间面板只留下 ud__time-panel__column 等几条（主体样式在没下载到的那份样式表里），结构是推的：
// div.ud__time-panel > div.ud__time-panel__column（时、分、秒各一列，能滚）> 每格一个列表项（ud__list__item，和下拉列表同一种），
// 选中的那格字变蓝、铺浅蓝底；打开或改了值，选中的那格滚到这一列最上面。底下照日期选择的底栏（ud__picker__footer）。

export type TimeUnit = 'h' | 'm' | 's'
export type TimeValue = Record<TimeUnit, number>

export interface TimeSteps {
  hourStep?: number
  minuteStep?: number
  secondStep?: number
}

const ZERO: TimeValue = { h: 0, m: 0, s: 0 }
const MAX: TimeValue = { h: 24, m: 60, s: 60 }
// 一格 30 高、上下各 1 的外边距；一列 7 格高
const CELL = 32
const COLUMN_HEIGHT = CELL * 7

/** 写法里有哪几列：有 H 就有时，有 mm 就有分，有 ss 就有秒。 */
export const unitsOf = (format: string): TimeUnit[] =>
  (['h', 'm', 's'] as const).filter((u) => (u === 'h' ? /H/.test(format) : u === 'm' ? /mm/.test(format) : /ss/.test(format)))

export const formatTime = (t: TimeValue, format: string) => dayjs().hour(t.h).minute(t.m).second(t.s).format(format)

/** 按写法严格认一段字，认不出返回 null；空字也是 null。 */
export function parseTime(text: string, format: string): TimeValue | null {
  if (!text.trim()) return null
  const d = dayjs(text.trim(), format, true)
  return d.isValid() ? { h: d.hour(), m: d.minute(), s: d.second() } : null
}

/** 把一个时间按步长往下取整（“此刻”用）。 */
export function snap(t: TimeValue, steps: TimeSteps): TimeValue {
  const down = (n: number, step = 1) => n - (n % Math.max(1, step))
  return { h: down(t.h, steps.hourStep), m: down(t.m, steps.minuteStep), s: down(t.s, steps.secondStep) }
}

export const now = (): TimeValue => {
  const d = new Date()
  return { h: d.getHours(), m: d.getMinutes(), s: d.getSeconds() }
}

export const compare = (a: TimeValue, b: TimeValue) => a.h * 3600 + a.m * 60 + a.s - (b.h * 3600 + b.m * 60 + b.s)

export interface TimePanelProps {
  units: TimeUnit[]
  /** 选中的时间，null 是还没选。 */
  value: TimeValue | null
  steps: TimeSteps
  /** 点了某一列的某一格：返回点完之后的时间（没选过的列按 0 算）。 */
  onPick: (next: TimeValue) => void
}

const TITLES: Record<TimeUnit, string> = { h: '时', m: '分', s: '秒' }

/** 时分秒几列，每列能滚，点一格选上。 */
export function TimePanel({ units, value, steps, onPick }: TimePanelProps) {
  const cols = useRef<(HTMLDivElement | null)[]>([])
  // 选中的格子滚到这一列最上面：打开时直接到位，之后点了、打了字才变的也一样
  useLayoutEffect(() => {
    units.forEach((u, i) => {
      const col = cols.current[i]
      if (!col || !value) return
      const cell = col.querySelector<HTMLElement>(`[data-value="${value[u]}"]`)
      if (cell) col.scrollTop = Math.max(0, cell.offsetTop - 2)
    })
  }, [units, value])

  const step = (u: TimeUnit) => Math.max(1, (u === 'h' ? steps.hourStep : u === 'm' ? steps.minuteStep : steps.secondStep) ?? 1)

  return (
    <div className="lark-time-panel" style={{ display: 'flex' }}>
      {units.map((u, i) => (
        <div
          key={u}
          ref={(el) => {
            cols.current[i] = el
          }}
          className="lark-time-panel__column"
          role="listbox"
          aria-label={TITLES[u]}
          style={{
            position: 'relative',
            width: 56,
            height: COLUMN_HEIGHT,
            overflowY: 'auto',
            padding: '2px 0',
            boxSizing: 'border-box',
            borderLeft: i ? '1px solid var(--lark-line-divider-default)' : undefined,
          }}
        >
          {Array.from({ length: Math.ceil(MAX[u] / step(u)) }, (_, k) => k * step(u)).map((n) => {
            const selected = value?.[u] === n
            return (
              <div
                key={n}
                data-value={n}
                role="option"
                aria-selected={selected}
                className={cx('lark-list__item', 'lark-list__itemLike', selected && 'lark-list__item-selected')}
                // 选中的那格铺浅蓝底（飞书样式表里没留下这一格的样子，照日期格子选中的颜色）
                style={selected ? { background: 'var(--lark-primary-pri-100)' } : undefined}
                onClick={() => onPick({ ...(value ?? ZERO), [u]: n })}
              >
                <div className="lark-list__item__content">
                  <div className="lark-list__item__title" style={{ justifyContent: 'center' }}>
                    {String(n).padStart(2, '0')}
                  </div>
                </div>
              </div>
            )
          })}
          {/* 留出一列高的空白，最后几格也能滚到最上面 */}
          <div aria-hidden="true" style={{ height: COLUMN_HEIGHT - CELL - 4 }} />
        </div>
      ))}
    </div>
  )
}

/** 底下一排：左边“此刻”（可不要），右边“确定”。 */
export function timeFooter({ onNow, onOk, okDisabled, okText = '确定' }: { onNow?: () => void; onOk: () => void; okDisabled: boolean; okText?: ReactNode }) {
  return (
    <div className="lark-picker__footer lark-picker__footer-container">
      <div className="lark-picker__footer__date lark-picker__footer__date--left">
        {onNow && (
          <Button variant="text" color="primary" onClick={onNow}>
            此刻
          </Button>
        )}
      </div>
      <div className="lark-picker__footer-confirm-buttons">
        <Button variant="filled" color="primary" size="sm" disabled={okDisabled} onClick={onOk}>
          {okText}
        </Button>
      </div>
    </div>
  )
}
