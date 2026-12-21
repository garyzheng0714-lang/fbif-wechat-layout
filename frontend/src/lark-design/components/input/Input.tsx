import { useMemo, useState, type ChangeEvent, type CSSProperties, type InputHTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useFieldSize } from '../form/sizeContext'
import { iconNode } from '../icon/icon'
import { ClearIcon } from './clearIcon'

const clearIcon = iconNode(<ClearIcon />)

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'size' | 'prefix' | 'value' | 'defaultValue'> {
  value?: string
  defaultValue?: string
  onChange?: (value: string, event?: ChangeEvent<HTMLInputElement>) => void
  size?: 'sm' | 'md' | 'lg'
  error?: boolean
  prefix?: ReactNode
  suffix?: ReactNode
  addonBefore?: ReactNode
  addonAfter?: ReactNode
  allowClear?: boolean
  ref?: Ref<HTMLInputElement>
  className?: string
  style?: CSSProperties
}

export function Input({ value, defaultValue = '', onChange, size: sizeProp, error, disabled, prefix, suffix, addonBefore, addonAfter, allowClear, placeholder, className, style, onFocus, onBlur, ref, ...rest }: InputProps) {
  const size = useFieldSize(sizeProp)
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
          {!text && placeholder && (
            <label
              className="lark-input-input__placeholder lark-textOverflow"
              aria-hidden="true"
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
        {allowClear && !rest.readOnly && (
          <span
            className={cx('lark-input__clear-icon', text && !disabled && 'lark-input__clear-icon-show')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if (!text || disabled || rest.readOnly) return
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
