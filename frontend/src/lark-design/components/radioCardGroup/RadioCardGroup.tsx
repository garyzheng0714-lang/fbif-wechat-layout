import { Check } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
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

export interface RadioCardGroupProps<T extends string = string> {
  options: RadioCardOption<T>[]
  /** 单选或多选模式，默认单选。 */
  multiple?: boolean
  value?: T | T[]
  defaultValue?: T | T[]
  onChange?: (value: any) => void
  /** 列数，默认 3（支持 1 / 2 / 3 / 4）。 */
  columns?: 1 | 2 | 3 | 4
  disabled?: boolean
  className?: string
  style?: CSSProperties
}

/** 飞书选择卡片组（支付方式、认证方式、策略模式等）：带图标、标题、说明、选中态蓝框与右下角勾选标。 */
export function RadioCardGroup<T extends string = string>({
  options,
  multiple = false,
  value,
  defaultValue,
  onChange,
  columns = 3,
  disabled = false,
  className,
  style,
}: RadioCardGroupProps<T>) {
  const initial = defaultValue ?? (multiple ? ([] as T[]) : undefined)
  const [current, setCurrent] = useControlled<T | T[] | undefined>(value, initial, onChange)

  const isSelected = (v: T) => (multiple ? Array.isArray(current) && current.includes(v) : current === v)

  const toggle = (v: T) => {
    if (multiple) {
      const list = Array.isArray(current) ? current : []
      setCurrent(list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
    } else {
      setCurrent(v)
    }
  }

  return (
    <div
      className={cx('lark-choice-cards', `lark-choice-cards--cols-${columns}`, className)}
      style={style}
      role={multiple ? 'group' : 'radiogroup'}
    >
      {options.map((opt) => {
        const active = isSelected(opt.value)
        const off = disabled || opt.disabled
        return (
          <button
            key={opt.value}
            type="button"
            role={multiple ? 'checkbox' : 'radio'}
            aria-checked={active}
            disabled={off}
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
