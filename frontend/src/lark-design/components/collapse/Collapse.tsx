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
  /** 当前展开的项（受控）。 */
  activeKeys?: string[]
  /** 初始展开的项（非受控）。 */
  defaultActiveKeys?: string[]
  onChange?: (keys: string[]) => void
  /** 手风琴模式：同时只展开一项，默认 false。 */
  accordion?: boolean
  /** 箭头位置，默认 left。 */
  iconPosition?: 'left' | 'right'
  /** 灰底标题条样式，默认 false。 */
  obviousTitle?: boolean
  className?: string
  style?: CSSProperties
}

/** 飞书折叠面板：照 .ud__collapse 样式表规格实现。 */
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
