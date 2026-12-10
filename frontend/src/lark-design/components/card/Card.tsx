import type { HTMLAttributes } from 'react'
import { cx } from '../../cx'

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** 阴影深浅，shadowed 时才看得见。 */
  shadow?: 'sm' | 'md' | 'lg'
  /** 圆角大小：8、10、12 像素。 */
  radius?: 'sm' | 'md' | 'lg'
  /** 带灰色描边。 */
  bordered?: boolean
  /** 平时带阴影。 */
  shadowed?: boolean
  /** 鼠标移上去浮起一层阴影、变成手形。 */
  hoverable?: boolean
}

/**
 * 卡片：白底、灰描边、内边距 12 的一块，占满一行。
 * 默认值照飞书后台量到的那一张：阴影中档、圆角小档、带描边、平时不带阴影、移上去没有变化。
 */
export function Card({ shadow = 'md', radius = 'sm', bordered = true, shadowed = false, hoverable = false, className, ...rest }: CardProps) {
  return (
    <div
      {...rest}
      className={cx(
        'lark-card',
        `lark-card--shadow-${shadow}`,
        `lark-card--br-${radius}`,
        !bordered && 'lark-card--noborder',
        !shadowed && 'lark-card--noshadows',
        !hoverable && 'lark-card--no-hover-state',
        className,
      )}
    />
  )
}
