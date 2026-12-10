import { ChevronRight, Ellipsis } from 'lucide-react'
import type { CSSProperties, MouseEvent, ReactNode } from 'react'
import { cx } from '../../cx'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Overflow } from '../overflow/Overflow'

export interface BreadcrumbItem {
  title: ReactNode
  /** 点了回到这一层（收进“…”的那几层在弹出的菜单里点）。最后一项是当前页，写了也不会用。 */
  onClick?: (event: MouseEvent<HTMLElement>) => void
}

export interface BreadcrumbProps {
  /** 从最外层排到当前页，最后一项就是当前页。 */
  items: BreadcrumbItem[]
  className?: string
  style?: CSSProperties
}

// 飞书后台页面上，前面几层不是组件库的元素，是页面自己画的一段灰字（样式写在元素上、没有左右留白），这里照着画
const LINK: CSSProperties = { color: 'var(--lark-text-caption)', height: 22, lineHeight: '22px', display: 'inline-block' }

const separator = <span className="lark-breadcrumb-separator">{iconNode(<ChevronRight />)}</span>

/** 面包屑：前面几层可点、灰色，当前页黑色排在最后；放不下时中间几层收成“…”，鼠标移上去弹出菜单列出收起的那几层。 */
export function Breadcrumb({ items, className, style }: BreadcrumbProps) {
  const current = items.at(-1)
  return (
    <div className={cx('lark-breadcrumb', className)} style={style}>
      <Overflow
        items={items.slice(0, -1)}
        renderItem={(item) => (
          <div>
            <span style={item.onClick ? { ...LINK, cursor: 'pointer' } : LINK} onClick={item.onClick}>
              {item.title}
            </span>
            {separator}
          </div>
        )}
        renderRest={(hidden) => (
          <>
            <Dropdown
              menu={{
                items: hidden.map((item, i) => ({ key: String(i), label: item.title })),
                onClick: (key, e) => hidden[Number(key)]?.onClick?.(e),
              }}
            >
              <div className="lark-breadcrumb-item lark-breadcrumb-ellipses lark-breadcrumb-item-interactive">{iconNode(<Ellipsis />)}</div>
            </Dropdown>
            {separator}
          </>
        )}
        suffix={current && <div className="lark-breadcrumb-item">{current.title}</div>}
      />
    </div>
  )
}
