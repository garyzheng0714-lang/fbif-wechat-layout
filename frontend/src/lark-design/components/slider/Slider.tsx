import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { usePointerDrag } from '../../usePointerDrag'
import { useControlled } from '../../useControlled'
import { Tooltip } from '../tooltip/Tooltip'

type Value = number | [number, number]

export interface SliderProps<V extends Value = Value> {
  value?: V
  defaultValue?: V
  onChange?: (value: V) => void
  onAfterChange?: (value: V) => void
  min?: number
  max?: number
  step?: number | null
  marks?: Record<number, ReactNode>
  vertical?: boolean
  disabled?: boolean
  tooltip?: false | { formatter?: (value: number) => ReactNode; open?: boolean }
  'aria-label'?: string
  className?: string
  style?: CSSProperties
}

const decimals = (n: number) => (String(n).split('.')[1] ?? '').length

export function Slider<V extends Value = number>({
  value,
  defaultValue,
  onChange,
  onAfterChange,
  min = 0,
  max = 100,
  step = 1,
  marks,
  vertical = false,
  disabled = false,
  tooltip,
  'aria-label': ariaLabel,
  className,
  style,
}: SliderProps<V>) {
  const [current, setCurrent] = useControlled<V>(value, defaultValue ?? (min as V), onChange)
  const range = Array.isArray(current)
  const values: number[] = range ? [...(current as [number, number])] : [current as number]
  const rail = useRef<HTMLDivElement>(null)
  const handles = useRef<(HTMLDivElement | null)[]>([])
  const [dragging, setDragging] = useState<number | null>(null)
  const [hovering, setHovering] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const trackPointer = usePointerDrag(!disabled)
  if (disabled && dragging !== null) setDragging(null)

  const span = max - min || 1
  const percent = (v: number) => ((v - min) / span) * 100
  const points = marks ? Object.keys(marks).map(Number).filter((n) => n >= min && n <= max).sort((a, b) => a - b) : []

  const snap = (raw: number) => {
    const clamped = Math.min(max, Math.max(min, raw))
    const candidates = [...points]
    if (step != null && step > 0) {
      const n = Math.round((clamped - min) / step) * step + min
      candidates.push(Number(Math.min(max, n).toFixed(Math.max(decimals(step), decimals(min)))))
    }
    if (!candidates.length) return clamped
    return candidates.reduce((best, c) => (Math.abs(c - clamped) < Math.abs(best - clamped) ? c : best))
  }

  const emit = (next: number[]) => {
    const out = (range ? [next[0], next[1]] : next[0]) as V
    const same = next.every((v, i) => v === values[i])
    if (!same) setCurrent(out)
    return out
  }

  const moveTo = (i: number, v: number) => {
    const next = [...values]
    let x = snap(v)
    if (range) x = i === 0 ? Math.min(x, next[1]) : Math.max(x, next[0])
    next[i] = x
    return emit(next)
  }

  const valueAt = (clientX: number, clientY: number) => {
    const el = rail.current
    if (!el) return min
    const box = el.getBoundingClientRect()
    const { width, height } = box
    const ratio = vertical ? (box.top + height - clientY) / (height || 1) : (clientX - box.left) / (width || 1)
    return min + Math.min(1, Math.max(0, ratio)) * span
  }

  const latest = useRef({ moveTo, valueAt, onAfterChange })
  latest.current = { moveTo, valueAt, onAfterChange }

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0) return
    e.preventDefault()
    const v = valueAt(e.clientX, e.clientY)
    let i = 0
    if (range) {
      const [a, b] = values
      i = Math.abs(v - a) < Math.abs(v - b) || (a === b && v < a) ? 0 : 1
    }
    let last = moveTo(i, v)
    setDragging(i)
    handles.current[i]?.focus({ preventScroll: true })
    trackPointer(e.pointerId, ev => {
      const { moveTo, valueAt } = latest.current
      last = moveTo(i, valueAt(ev.clientX, ev.clientY))
    }, completed => {
      setDragging(null)
      if (completed) latest.current.onAfterChange?.(last)
    })
  }

  const onKeyDown = (e: KeyboardEvent, i: number) => {
    const unit = step ?? 0
    const big = unit * 10
    const v = values[i]
    const nextMark = (dir: 1 | -1) => (dir > 0 ? points.find((p) => p > v) : [...points].reverse().find((p) => p < v)) ?? v
    const plan: Record<string, number> = {
      ArrowRight: unit ? v + unit : nextMark(1),
      ArrowUp: unit ? v + unit : nextMark(1),
      ArrowLeft: unit ? v - unit : nextMark(-1),
      ArrowDown: unit ? v - unit : nextMark(-1),
      PageUp: unit ? v + big : nextMark(1),
      PageDown: unit ? v - big : nextMark(-1),
      Home: min,
      End: max,
    }
    if (!(e.key in plan)) return
    e.preventDefault()
    const out = moveTo(i, plan[e.key])
    onAfterChange?.(out)
  }

  useEffect(() => {
    if (dragging === null) return
    const prev = document.body.style.userSelect
    document.body.style.userSelect = 'none'
    return () => {
      document.body.style.userSelect = prev
    }
  }, [dragging])

  const lo = range ? values[0] : min
  const hi = range ? values[1] : values[0]
  const trackStyle: CSSProperties = vertical
    ? { bottom: `${percent(lo)}%`, height: `${percent(hi) - percent(lo)}%` }
    : { left: `${percent(lo)}%`, width: `${percent(hi) - percent(lo)}%` }
  const at = (v: number): CSSProperties => (vertical ? { bottom: `${percent(v)}%` } : { left: `${percent(v)}%` })
  const format = (v: number): ReactNode => (tooltip && tooltip.formatter ? tooltip.formatter(v) : v)

  return (
    <div
      className={cx('lark-slider', vertical && 'lark-slider--vertical', disabled && 'lark-slider--disabled', points.length > 0 && 'lark-slider--with-marks', className)}
      style={style}
      onPointerDown={onPointerDown}
    >
      <div ref={rail} className="lark-slider__rail" />
      <div className="lark-slider__track" style={trackStyle} />
      {points.length > 0 && (
        <div className="lark-slider__steps">
          {points.map((p) => (
            <span key={p} className={cx('lark-slider__steps-item', p >= lo && p <= hi && 'lark-slider__steps-item--active')} style={at(p)} />
          ))}
        </div>
      )}
      {values.map((v, i) => {
        const holder = (
          <div
            key={i}
            ref={(el) => {
              handles.current[i] = el
            }}
            className="lark-slider__handle-holder"
            style={at(v)}
            role="slider"
            tabIndex={disabled ? undefined : 0}
            aria-label={ariaLabel && (range ? `${ariaLabel}${i === 0 ? '起点' : '终点'}` : ariaLabel)}
            aria-valuemin={range && i === 1 ? values[0] : min}
            aria-valuemax={range && i === 0 ? values[1] : max}
            aria-valuenow={v}
            aria-orientation={vertical ? 'vertical' : 'horizontal'}
            aria-disabled={disabled || undefined}
            onKeyDown={disabled ? undefined : (e) => onKeyDown(e, i)}
            onFocus={() => setFocused(i)}
            onBlur={() => setFocused((f) => (f === i ? null : f))}
          >
            <div className={cx('lark-slider__handle', (dragging === i || focused === i) && 'lark-slider__handle--active')} />
          </div>
        )
        if (tooltip === false || disabled) return holder
        const open = tooltip?.open ?? (dragging === i || hovering === i || (dragging === null && focused === i))
        return (
          <Tooltip
            key={i}
            title={format(v)}
            open={open}
            onOpenChange={(o) => setHovering((h) => (o ? i : h === i ? null : h))}
          >
            {holder}
          </Tooltip>
        )
      })}
      {points.length > 0 && (
        <div className={cx('lark-slider__marks', vertical && 'lark-slider__marks--vertical')}>
          {points.map((p) => (
            <span
              key={p}
              className={cx(
                'lark-slider__marks-item',
                !vertical && p === min && 'lark-slider__marks-item--start',
                !vertical && p === max && 'lark-slider__marks-item--end',
              )}
              style={at(p)}
            >
              {marks![p]}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
