import { CircleCheck, CircleX } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export type ProgressStatus = 'normal' | 'success' | 'exception'

export interface ProgressProps {
  /** 进度百分比，0 到 100。 */
  percent: number
  /** 状态色：normal 蓝、success 绿、exception 红。 */
  status?: ProgressStatus
  /** 是否在轨道旁显示百分比或状态图标，默认 true。 */
  showInfo?: boolean
  /** 信息位在轨道右侧还是左侧，默认 right。 */
  infoPosition?: 'right' | 'left'
  /** 自定义信息展示内容。 */
  format?: (percent: number) => ReactNode
  /** 轨道高度（像素），默认按飞书规格 4px。 */
  strokeWidth?: number
  /** 读屏标签。 */
  label?: string
  className?: string
  style?: CSSProperties
}

/** 飞书条形进度条：照 .ud__progress--line 样式表规格实现，状态色走设计变量。 */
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
}: ProgressProps) {
  const clamped = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0
  const rounded = Math.round(clamped)
  const info = format
    ? format(rounded)
    : status === 'success'
      ? iconNode(<CircleCheck />, 'lark-progress__icon lark-progress__icon--success')
      : status === 'exception'
        ? iconNode(<CircleX />, 'lark-progress__icon lark-progress__icon--error')
        : <span style={{ lineHeight: '18px', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{rounded}%</span>

  return (
    <div className={cx('lark-progress', 'lark-progress--line', className)} style={style}>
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
