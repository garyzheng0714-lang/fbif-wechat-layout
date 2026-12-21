import { ChevronRight, MoreHorizontal } from '../../icons'
import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Overflow } from '../overflow/Overflow'

export interface BreadcrumbItem {
  title: ReactNode
  onClick?: (event: MouseEvent<HTMLElement>) => void
}

export interface BreadcrumbProps extends HTMLAttributes<HTMLDivElement> {
  items: BreadcrumbItem[]
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

const LINK: CSSProperties = { color: 'var(--lark-text-caption)', height: 22, lineHeight: '22px', display: 'inline-block' }

const separator = <span className="lark-breadcrumb-separator">{iconNode(<ChevronRight />)}</span>

export function Breadcrumb({ items, className, style, ref, ...rest }: BreadcrumbProps) {
  const current = items.at(-1)
  return (
    <div ref={ref} {...rest} className={cx('lark-breadcrumb', className)} style={style}>
      <Overflow
        items={items.slice(0, -1)}
        renderItem={(item) => (
          <div>
            <span
              tabIndex={item.onClick ? 0 : undefined}
              style={item.onClick ? { ...LINK, cursor: 'pointer' } : LINK}
              onClick={item.onClick}
              onKeyDown={
                item.onClick
                  ? (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        event.currentTarget.click()
                      }
                    }
                  : undefined
              }
            >
              {item.title}
            </span>
            {separator}
          </div>
        )}
        renderRest={(hidden) => (
          <>
            <Dropdown
              trigger={['hover', 'click']}
              menu={{
                items: hidden.map((item, i) => ({ key: String(i), label: item.title })),
                onClick: (key, e) => hidden[Number(key)]?.onClick?.(e),
              }}
            >
              <div tabIndex={0} className="lark-breadcrumb-item lark-breadcrumb-ellipses lark-breadcrumb-item-interactive">
                {iconNode(<MoreHorizontal />)}
              </div>
            </Dropdown>
            {separator}
          </>
        )}
        suffix={current && <div className="lark-breadcrumb-item">{current.title}</div>}
      />
    </div>
  )
}
