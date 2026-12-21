import { Calendar } from '../../icons'
import type { CSSProperties, MouseEvent, ReactElement, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'
import { ClearIcon } from '../input/clearIcon'

export interface PickerTriggerOptions {
  kind: 'dateInput' | 'rangeInput'
  size: 'sm' | 'md' | 'lg'
  active: boolean
  disabled: boolean
  error: boolean
  className?: string
  style?: CSSProperties
  showClear: boolean
  onClear: () => void
  onMouseDown: (e: MouseEvent<HTMLDivElement>) => void
  children: ReactNode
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
                e.preventDefault()
                e.stopPropagation()
              }}
              onClick={onClear}
            >
              {iconNode(<ClearIcon />)}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
