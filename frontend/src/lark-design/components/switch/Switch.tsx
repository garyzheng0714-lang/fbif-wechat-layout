import type { ButtonHTMLAttributes } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { SpinIcon } from '../svg/SpinIcon'

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'children'> {
  checked?: boolean
  defaultChecked?: boolean
  onChange?: (checked: boolean) => void
  size?: 'md' | 'sm'
  loading?: boolean
}

export function Switch({ checked, defaultChecked = false, onChange, size = 'md', loading, disabled, className, onClick, ...rest }: SwitchProps) {
  const [on, setOn] = useControlled(checked, defaultChecked, onChange)
  return (
    <button
      {...rest}
      type="button"
      role="switch"
      aria-checked={on}
      aria-busy={loading || undefined}
      disabled={disabled}
      className={cx('lark-switch', `lark-switch-${size}`, on && 'lark-switch-checked', (disabled || loading) && 'lark-switch-disabled', className)}
      onClick={(event) => {
        onClick?.(event)
        if (!loading && !event.defaultPrevented) setOn(!on)
      }}
    >
      <div className="lark-switch__handler">{loading && <SpinIcon className="lark-switch__loading" style={{ position: 'relative' }} />}</div>
    </button>
  )
}
