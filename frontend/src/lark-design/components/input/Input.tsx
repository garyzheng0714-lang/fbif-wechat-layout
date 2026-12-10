import { CircleX } from 'lucide-react'
import { useMemo, useState, type ChangeEvent, type CSSProperties, type InputHTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'

const clearIcon = iconNode(<CircleX />)

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'size' | 'prefix' | 'value' | 'defaultValue'> {
  value?: string
  defaultValue?: string
  onChange?: (value: string, event?: ChangeEvent<HTMLInputElement>) => void
  size?: 'sm' | 'md' | 'lg'
  error?: boolean
  /** 框里面、文字前后的图标或内容。 */
  prefix?: ReactNode
  suffix?: ReactNode
  /** 贴在框外面前后的灰底块，比如 “https://” 或单位。 */
  addonBefore?: ReactNode
  addonAfter?: ReactNode
  /** 有内容时显示一个清空按钮。 */
  allowClear?: boolean
  ref?: Ref<HTMLInputElement>
  /** className 和 style 落在最外层的框上。 */
  className?: string
  style?: CSSProperties
}

export function Input({ value, defaultValue = '', onChange, size = 'md', error, disabled, prefix, suffix, addonBefore, addonAfter, allowClear, placeholder, className, style, onFocus, onBlur, ref, ...rest }: InputProps) {
  const [text, setText] = useControlled(value, defaultValue)
  const [focused, setFocused] = useState(false)
  const startIcon = useMemo(() => prefix != null && iconNode(prefix), [prefix])
  const endIcon = useMemo(() => suffix != null && iconNode(suffix), [suffix])
  const hasAddon = addonBefore != null || addonAfter != null

  return (
    <div
      className={cx('lark-input', `lark-input--size-${size}`, hasAddon && 'lark-input-addon', focused && 'lark-input--focused', disabled && 'lark-input--disabled', error && 'lark-input--error', className)}
      style={style}
    >
      {addonBefore != null && <span className="lark-input__addon-before">{addonBefore}</span>}
      <label className="lark-input-input-wrap">
        {prefix != null && <span className="lark-input__prefix">{startIcon}</span>}
        <div className="lark-input-input__placeholder__wrapper">
          {/* 飞书的占位文字不是浏览器自带的，是叠在输入框上面的一层。它也是 label、套在外层 label 里，
              浏览器不认套着的 label，点灰字光标进不去，所以点它时手动把焦点交给紧跟着的输入框 */}
          {!text && placeholder && (
            <label
              className="lark-input-input__placeholder lark-textOverflow"
              onClick={(event) => (event.currentTarget.nextElementSibling as HTMLInputElement | null)?.focus()}
            >
              {placeholder}
            </label>
          )}
          <input
            {...rest}
            ref={ref}
            className="lark-native-input"
            aria-label={rest['aria-label'] ?? placeholder}
            value={text}
            disabled={disabled}
            onChange={(event) => {
              setText(event.target.value)
              onChange?.(event.target.value, event)
            }}
            onFocus={(event) => {
              setFocused(true)
              onFocus?.(event)
            }}
            onBlur={(event) => {
              setFocused(false)
              onBlur?.(event)
            }}
          />
        </div>
        {allowClear && (
          <span
            className={cx('lark-input__clear-icon', text && !disabled && 'lark-input__clear-icon-show')}
            // 按下时不让输入框丢焦点
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (!text || disabled) return
              setText('')
              onChange?.('')
            }}
          >
            {clearIcon}
          </span>
        )}
        {suffix != null && <span className="lark-input__suffix">{endIcon}</span>}
      </label>
      {addonAfter != null && <span className="lark-input__addon-after">{addonAfter}</span>}
    </div>
  )
}
