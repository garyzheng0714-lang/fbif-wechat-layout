import { CircleCheck, XCircle } from '../../icons'
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export type ProgressStatus = 'normal' | 'success' | 'exception'

export interface ProgressProps extends HTMLAttributes<HTMLDivElement> {
  percent: number
  status?: ProgressStatus
  showInfo?: boolean
  infoPosition?: 'right' | 'left'
  format?: (percent: number) => ReactNode
  strokeWidth?: number
  label?: string
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

export function Progress({
  percent,
  status = 'normal',
  showInfo = true,
  infoPosition = 'right',
  format,
  strokeWidth,
  label,
  className,
  style,
  ref,
  ...rest
}: ProgressProps) {
  const clamped = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0
  const rounded = Math.round(clamped)
  const info = format
    ? <span style={{ lineHeight: '18px', fontVariantNumeric: 'tabular-nums' }}>{format(rounded)}</span>
    : status === 'success'
      ? iconNode(<CircleCheck />, 'lark-progress__icon lark-progress__icon--success')
      : status === 'exception'
        ? iconNode(<XCircle />, 'lark-progress__icon lark-progress__icon--error')
        : <span style={{ lineHeight: '18px', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{rounded}%</span>

  return (
    <div ref={ref} {...rest} className={cx('lark-progress', 'lark-progress--line', className)} style={style}>
      <div className="lark-progress--line-wrapper">
        {showInfo && infoPosition === 'left' && <span className="lark-progress--steps">{info}</span>}
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={rounded}
          className={cx(
            'lark-progress--line-inner',
            showInfo && (infoPosition === 'left' ? 'lark-progress--line-inner-with-left-info' : 'lark-progress--line-inner-with-right-info'),
          )}
          style={strokeWidth != null ? { height: strokeWidth } : undefined}
        >
          <span className={cx('lark-progress--line-bg', `lark-progress--line-bg-${status}`)} style={{ width: `${clamped}%` }} />
        </div>
        {showInfo && infoPosition === 'right' && <span className="lark-progress--steps">{info}</span>}
      </div>
    </div>
  )
}
