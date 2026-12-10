import { ChevronDown } from 'lucide-react'
import { useId, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'

export interface CollapseItem {
  key: string
  header: ReactNode
  content: ReactNode
  extra?: ReactNode
  disabled?: boolean
  showArrow?: boolean
}

export interface CollapseProps {
  items: CollapseItem[]
  activeKeys?: string[]
  defaultActiveKeys?: string[]
  onChange?: (keys: string[]) => void
  accordion?: boolean
  iconPosition?: 'left' | 'right'
  obviousTitle?: boolean
  className?: string
  style?: CSSProperties
}

export function Collapse({
  items,
  activeKeys,
  defaultActiveKeys = [],
  onChange,
  accordion = false,
  iconPosition = 'left',
  obviousTitle = false,
  className,
  style,
}: CollapseProps) {
  const [openKeys, setOpenKeys] = useControlled(activeKeys, defaultActiveKeys, onChange)
  const baseId = useId()

  const toggle = (key: string, disabled?: boolean) => {
    if (disabled) return
    const isOpen = openKeys.includes(key)
    if (accordion) {
      setOpenKeys(isOpen ? [] : [key])
    } else {
      setOpenKeys(isOpen ? openKeys.filter((k) => k !== key) : [...openKeys, key])
    }
  }

  return (
    <div
      className={cx(
        'lark-collapse',
        `lark-collapse-icon-position-${iconPosition}`,
        obviousTitle && 'lark-collapse-obvious-title',
        className,
      )}
      style={style}
    >
      {items.map((item) => {
        const active = openKeys.includes(item.key)
        const showArrow = item.showArrow !== false
        const headerId = `${baseId}-h-${item.key}`
        const contentId = `${baseId}-c-${item.key}`
        return (
          <div
            key={item.key}
            className={cx(
              'lark-collapse-item',
              active && 'lark-collapse-item-active',
              item.disabled && 'lark-collapse-item-disabled',
              !showArrow && 'lark-collapse-item-no-arrow',
            )}
          >
            <button
              id={headerId}
              type="button"
              disabled={item.disabled}
              aria-expanded={active}
              aria-controls={contentId}
              className="lark-collapse-header"
              style={{ width: '100%', border: 0, textAlign: 'left' }}
              onClick={() => toggle(item.key, item.disabled)}
            >
              {showArrow && (
                <span className={cx('lark-collapse-arrow', 'lark-collapse-expand-icon', !active && 'lark-collapse-expand-icon-unfold')}>
                  {iconNode(<ChevronDown size={14} />, 'lark-collapse-chevron', { style: active ? undefined : { transform: 'rotate(-90deg)' } })}
                </span>
              )}
              <span className="lark-collapse-header-text">{item.header}</span>
              {item.extra != null && <span className="lark-collapse-extra">{item.extra}</span>}
            </button>
            <div
              id={contentId}
              role="region"
              aria-labelledby={headerId}
              inert={!active}
              className={cx('lark-collapse-content', !active && 'lark-collapse-content-hidden')}
            >
              <div className="lark-collapse-content-box">{item.content}</div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
