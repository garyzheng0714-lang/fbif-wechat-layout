import type { ChangeEvent, CSSProperties, Ref, TextareaHTMLAttributes } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'
import { ClearIcon } from '../input/clearIcon'

const clearIcon = iconNode(<ClearIcon />)
const COUNT: CSSProperties = { display: 'inline-block', color: 'var(--lark-text-placeholder)', fontSize: 12, lineHeight: '20px' }

export interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value' | 'defaultValue'> {
  value?: string
  defaultValue?: string
  onChange?: (value: string, event?: ChangeEvent<HTMLTextAreaElement>) => void
  error?: boolean
  allowClear?: boolean
  showCount?: boolean
  ref?: Ref<HTMLTextAreaElement>
  className?: string
  style?: CSSProperties
}

export function Textarea({ value, defaultValue = '', onChange, error, disabled, allowClear, showCount, maxLength, className, style, ref, ...rest }: TextareaProps) {
  const [text, setText] = useControlled(value, defaultValue)
  const clearable = allowClear && !!text && !disabled && !rest.readOnly
  return (
    <span
      className={cx('lark-textarea', error && 'lark-textarea--error', disabled && 'lark-textarea--disabled', showCount && 'lark-textarea--show-count', clearable && 'lark-textarea--show-clear', className)}
      style={style}
    >
      <textarea
        {...rest}
        ref={ref}
        value={text}
        disabled={disabled}
        maxLength={maxLength}
        onChange={(event) => {
          setText(event.target.value)
          onChange?.(event.target.value, event)
        }}
      />
      {clearable && (
        <span
          className="lark-textarea__clear-icon"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (!clearable) return
            setText('')
            onChange?.('')
          }}
        >
          {clearIcon}
        </span>
      )}
      {showCount && (
        <span className="lark-textarea-suffix">
          <span style={COUNT}>
            <span className={maxLength != null && text.length > maxLength ? 'lark-input__count-exceed' : 'lark-input__count-current'}>{text.length}</span>
            {maxLength != null && `/${maxLength}`}
          </span>
        </span>
      )}
    </span>
  )
}
