import { Star } from 'lucide-react'
import { useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'

export interface RateProps {
  value?: number
  defaultValue?: number
  onChange?: (value: number) => void
  onHoverChange?: (value: number | undefined) => void
  count?: number
  allowHalf?: boolean
  allowClear?: boolean
  disabled?: boolean
  tooltips?: string[]
  description?: ReactNode | ((value: number) => ReactNode)
  character?: ReactNode
  'aria-label'?: string
  className?: string
  style?: CSSProperties
}

const STAR = <Star fill="currentColor" strokeWidth={0} />

export function Rate({
  value,
  defaultValue = 0,
  onChange,
  onHoverChange,
  count = 5,
  allowHalf = false,
  allowClear = true,
  disabled = false,
  tooltips,
  description,
  character = STAR,
  'aria-label': ariaLabel,
  className,
  style,
}: RateProps) {
  const [score, setScore] = useControlled(value, defaultValue, onChange)
  const [hover, setHover] = useState<number>()
  const shown = hover ?? score
  const step = allowHalf ? 0.5 : 1

  const preview = (next: number | undefined) => {
    if (next === hover) return
    setHover(next)
    onHoverChange?.(next)
  }
  const pick = (next: number) => setScore(allowClear && next === score ? 0 : next)
  const at = (e: MouseEvent<HTMLElement>, i: number) => {
    if (!allowHalf) return i + 1
    const { left, width } = e.currentTarget.getBoundingClientRect()
    return e.clientX - left < width / 2 ? i + 0.5 : i + 1
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const keys: Record<string, number> = {
      ArrowRight: score + step,
      ArrowUp: score + step,
      ArrowLeft: score - step,
      ArrowDown: score - step,
      Home: 0,
      End: count,
    }
    if (!(e.key in keys)) return
    e.preventDefault()
    const next = Math.min(count, Math.max(0, keys[e.key]))
    if (next !== score) setScore(next)
  }

  const label = tooltips?.[Math.ceil(score) - 1]
  const des = typeof description === 'function' ? description(shown) : description
  const icon = iconNode(character)

  return (
    <div
      className={cx('lark-rate', className)}
      style={style}
      role="slider"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={count}
      aria-valuenow={score}
      aria-valuetext={label ? `${score} 分，${label}` : `${score} 分`}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? undefined : 0}
      onKeyDown={disabled ? undefined : onKeyDown}
    >
      <div className="lark-rate__characters" style={disabled ? { pointerEvents: 'none' } : undefined} onMouseLeave={() => preview(undefined)}>
        {Array.from({ length: count }, (_, i) => {
          const full = shown >= i + 1
          const half = !full && shown >= i + 0.5
          const star = (
            <div
              key={i}
              className={cx('lark-rate__character', full && 'lark-rate__character--full', half && 'lark-rate__character--half')}
              onMouseMove={(e) => preview(at(e, i))}
              onClick={(e) => pick(at(e, i))}
            >
              <div className="lark-rate__character-half-body">
                <div className="lark-rate__character-half-body-wrap">{icon}</div>
              </div>
              <div className="lark-rate__character-body">{icon}</div>
            </div>
          )
          const tip = tooltips?.[i]
          return tip ? (
            <Tooltip key={i} title={tip}>
              {star}
            </Tooltip>
          ) : (
            star
          )
        })}
      </div>
      {des != null && <div className="lark-rate__des">{des}</div>}
    </div>
  )
}
