import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export type BadgeColor =
  | 'neutral' | 'blue' | 'wathet' | 'turquoise' | 'green' | 'lime' | 'yellow' | 'orange' | 'red' | 'carmine' | 'violet' | 'purple' | 'indigo'
  | 'waiting' | 'success' | 'error' | 'missing' | 'warning' | 'info'

export interface BadgeProps {
  /** 圆点、数字或文字、图标。 */
  type?: 'dot' | 'text' | 'icon'
  /** 数字或文字徽标里显示的内容；图标徽标里放图标。 */
  content?: ReactNode
  color?: BadgeColor
  variant?: 'filled' | 'outlined'
  /** 压在头像、图片上时加一圈白边。 */
  bordered?: boolean
  className?: string
  /** 被标记的东西。不写就是独立的一个徽标；圆点不写 children 而写了 label 时，圆点和文字排成一行。 */
  children?: ReactNode
  label?: ReactNode
}

// 圆点大小、挂在右上角的位置，飞书是写在元素上的，真实页面里没找到实例，这两处是按常见做法定的
const DOT: CSSProperties = { display: 'inline-block', width: 6, height: 6 }
const CORNER: CSSProperties = { position: 'absolute', top: 0, right: 0, transform: 'translate(50%, -50%)' }

export function Badge({ type = 'dot', content, color = 'red', variant = 'filled', bordered, className, children, label }: BadgeProps) {
  const inline = type === 'dot' && children == null && label != null
  const mark = (
    <span
      className={cx('lark-badge__badge', variant === 'outlined' && 'lark-badge-outlined', `lark-badge-${color}-${variant}`, bordered && 'lark-badge-borderer')}
      style={{ ...(type === 'dot' ? DOT : { display: 'inline-block' }), ...(children != null ? CORNER : null) }}
    >
      {type !== 'dot' && (
        <span className="lark-badge__badge__content lark-badge__badge__content-hack-10px">{type === 'icon' ? iconNode(content) : content}</span>
      )}
    </span>
  )
  return (
    <span className={cx('lark-badge', `lark-badge-${type}`, inline && 'lark-badge-dot-inline', className)}>
      {children}
      {mark}
      {inline && <span className="lark-badge__text">{label}</span>}
    </span>
  )
}
