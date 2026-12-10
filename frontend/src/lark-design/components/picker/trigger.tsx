import { Calendar, CircleX } from 'lucide-react'
import type { CSSProperties, MouseEvent, ReactElement, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

// 日期选择、日期范围选择共用的框：外框、带边框的那层、日历图标和清空的叉。框里放一个还是两个输入框由调用的一方给。
// 返回的是普通元素（不是组件），usePopup 直接往它身上挂 ref、打开时的类名和事件。

export interface PickerTriggerOptions {
  /** 一个日期（dateInput）还是一段范围（rangeInput）。 */
  kind: 'dateInput' | 'rangeInput'
  size: 'sm' | 'md' | 'lg'
  /** 拿着焦点或开着日历：蓝框。 */
  active: boolean
  disabled: boolean
  error: boolean
  className?: string
  style?: CSSProperties
  /** 有值、能清空：鼠标移上去日历图标换成叉。 */
  showClear: boolean
  onClear: () => void
  /** 在框里按下鼠标（不含叉）。 */
  onMouseDown: (e: MouseEvent<HTMLDivElement>) => void
  /** 框里的输入框（范围是两个，中间一条短横线）。 */
  children: ReactNode
  /** 右边的图标，默认日历；时间选择换成时钟。 */
  icon?: ReactElement
}

export function pickerTrigger({ kind, size, active, disabled, error, className, style, showClear, onClear, onMouseDown, children, icon = <Calendar /> }: PickerTriggerOptions): ReactElement {
  return (
    <div
      className={cx('lark-picker', `lark-picker--size-${size}`, active && 'lark-picker--focus', disabled && 'lark-picker--disabled', error && 'lark-picker--error', className)}
      style={style}
    >
      <div
        className={cx(`lark-picker-${kind}`, 'lark-picker-inputWrapper', active && 'lark-picker-inputWrapper__focused', disabled && 'lark-picker-inputWrapper__disabled')}
        onMouseDown={disabled ? undefined : onMouseDown}
      >
        <div className="lark-picker-inputWrapper-inner">
          {children}
          <span className={cx('lark-picker-inputWrapper-icon', showClear && 'lark-picker-inputWrapper-suffixIcon__showClear')}>{iconNode(icon)}</span>
          {showClear && (
            <span
              className="lark-picker-inputWrapper-clear lark-picker-inputWrapper-icon"
              onMouseDown={(e) => {
                // 点叉不打开日历、不抢焦点
                e.preventDefault()
                e.stopPropagation()
              }}
              onClick={onClear}
            >
              {iconNode(<CircleX />)}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
