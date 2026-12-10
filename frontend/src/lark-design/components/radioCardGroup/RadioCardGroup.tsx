import { Check } from 'lucide-react'
import type { CSSProperties, KeyboardEvent, ReactElement, ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'

export interface RadioCardOption<T extends string = string> {
  value: T
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  badge?: ReactNode
  disabled?: boolean
}

export interface RadioCardGroupProps<T extends string = string, Multiple extends boolean = boolean> {
  multiple?: Multiple
  value?: T | T[]
  defaultValue?: T | T[]
  onChange?(value: Multiple extends true ? T[] : T): void
  options: RadioCardOption<T>[]
  columns?: 1 | 2 | 3 | 4
  disabled?: boolean
  className?: string
  style?: CSSProperties
}

export function RadioCardGroup<T extends string = string>(props: RadioCardGroupProps<T, false>): ReactElement
export function RadioCardGroup<T extends string = string>(props: RadioCardGroupProps<T, true> & { multiple: true }): ReactElement
export function RadioCardGroup<T extends string = string>(props: RadioCardGroupProps<T>): ReactElement
export function RadioCardGroup<T extends string = string>(props: RadioCardGroupProps<T>) {
  const { options, multiple, value, defaultValue, onChange, columns = 3, disabled = false, className, style } = props
  const [current, setCurrent] = useControlled<T | T[] | undefined>(value, defaultValue)
  const isSelected = (v: T) => (multiple ? Array.isArray(current) && current.includes(v) : current === v)

  const toggle = (v: T) => {
    if (multiple) {
      const list = Array.isArray(current) ? current : []
      const next = list.includes(v) ? list.filter((x) => x !== v) : [...list, v]
      setCurrent(next)
      onChange?.(next)
    } else {
      setCurrent(v)
      onChange?.(v)
    }
  }

  const tabStop = options.find(opt => !opt.disabled && isSelected(opt.value)) ?? options.find(opt => !opt.disabled)
  const navigate = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (multiple || disabled) return
    const dir = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (!dir) return
    event.preventDefault()
    for (let step = 1; step <= options.length; step++) {
      const next = (index + dir * step + options.length) % options.length
      if (options[next].disabled) continue
      if (options[next].value !== current) toggle(options[next].value)
      event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
      break
    }
  }

  return (
    <div
      className={cx('lark-choice-cards', `lark-choice-cards--cols-${columns}`, className)}
      style={style}
      role={multiple ? 'group' : 'radiogroup'}
    >
      {options.map((opt, i) => {
        const active = isSelected(opt.value)
        const off = disabled || opt.disabled
        return (
          <button
            key={opt.value}
            type="button"
            role={multiple ? 'checkbox' : 'radio'}
            aria-checked={active}
            disabled={off}
            tabIndex={multiple ? undefined : opt === tabStop ? 0 : -1}
            onKeyDown={event => navigate(event, i)}
            className={cx('lark-choice-card', active && 'lark-choice-card--active', off && 'lark-choice-card--disabled')}
            onClick={() => !off && toggle(opt.value)}
          >
            <div className="lark-choice-card__top">
              {opt.icon != null && <span className="lark-choice-card__icon">{iconNode(opt.icon)}</span>}
              <span className="lark-choice-card__title">{opt.title}</span>
              {opt.badge != null && <span className="lark-choice-card__badge">{opt.badge}</span>}
            </div>
            {opt.description != null && <div className="lark-choice-card__desc">{opt.description}</div>}
            {active && (
              <span className="lark-choice-card__check" aria-hidden="true">
                {iconNode(<Check />)}
              </span>
            )}
          </button>
        )
      })}
    </div>
  )
}
