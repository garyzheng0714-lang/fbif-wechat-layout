import dayjs from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat.js'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'

dayjs.extend(customParseFormat)

export type TimeUnit = 'h' | 'm' | 's'
export type TimeValue = Record<TimeUnit, number>

export interface TimeSteps {
  hourStep?: number
  minuteStep?: number
  secondStep?: number
}

const ZERO: TimeValue = { h: 0, m: 0, s: 0 }
const MAX: TimeValue = { h: 24, m: 60, s: 60 }
const CELL = 34
const VISIBLE_ROWS = 7
const COLUMN_HEIGHT = CELL * VISIBLE_ROWS

export const unitsOf = (format: string): TimeUnit[] =>
  (['h', 'm', 's'] as const).filter((u) => (u === 'h' ? /H/.test(format) : u === 'm' ? /mm/.test(format) : /ss/.test(format)))

export const formatTime = (t: TimeValue, format: string) => dayjs().hour(t.h).minute(t.m).second(t.s).format(format)

export function parseTime(text: string, format: string): TimeValue | null {
  if (!text.trim()) return null
  const d = dayjs(text.trim(), format, true)
  return d.isValid() ? { h: d.hour(), m: d.minute(), s: d.second() } : null
}

export function snap(t: TimeValue, steps: TimeSteps): TimeValue {
  const down = (n: number, step = 1) => n - (n % Math.max(1, step))
  return { h: down(t.h, steps.hourStep), m: down(t.m, steps.minuteStep), s: down(t.s, steps.secondStep) }
}

export const now = (): TimeValue => {
  const d = new Date()
  return { h: d.getHours(), m: d.getMinutes(), s: d.getSeconds() }
}

export const compare = (a: TimeValue, b: TimeValue) => a.h * 3600 + a.m * 60 + a.s - (b.h * 3600 + b.m * 60 + b.s)

interface TimePanelProps {
  units: TimeUnit[]
  value: TimeValue | null
  steps: TimeSteps
  onPick: (next: TimeValue) => void
}

const TITLES: Record<TimeUnit, string> = { h: '时', m: '分', s: '秒' }

export function TimePanel({ units, value, steps, onPick }: TimePanelProps) {
  const cols = useRef<(HTMLDivElement | null)[]>([])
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
    <div className="lark-time-panel" style={{ display: 'flex', padding: '2px 0' }}>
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
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            minWidth: 56,
            height: COLUMN_HEIGHT,
            overflowY: 'auto',
            padding: 0,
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
                tabIndex={n === (Math.floor((value?.[u] ?? 0) / step(u)) * step(u)) ? 0 : -1}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onPick({ ...(value ?? ZERO), [u]: n })
                    return
                  }
                  const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
                  if (direction) {
                    event.preventDefault()
                    cols.current[i]?.querySelector<HTMLElement>(`[data-value="${n + direction * step(u)}"]`)?.focus()
                  }
                  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    event.preventDefault()
                    cols.current[i + (event.key === 'ArrowRight' ? 1 : -1)]?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
                  }
                }}
                aria-selected={selected}
                className={cx('lark-list__item', 'lark-list__itemLike', selected && 'lark-list__item-selected')}
                style={{
                  flex: 'none',
                  height: 30,
                  margin: '2px 3px',
                  padding: '0 8px',
                  boxSizing: 'border-box',
                  ...(selected ? { background: 'var(--lark-primary-pri-100)' } : null),
                }}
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
          <div aria-hidden="true" style={{ flex: 'none', height: COLUMN_HEIGHT - CELL }} />
        </div>
      ))}
    </div>
  )
}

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
