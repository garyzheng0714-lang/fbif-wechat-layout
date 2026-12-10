import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export type BadgeColor =
  | 'neutral' | 'blue' | 'wathet' | 'turquoise' | 'green' | 'lime' | 'yellow' | 'orange' | 'red' | 'carmine' | 'violet' | 'purple' | 'indigo'
  | 'waiting' | 'success' | 'error' | 'missing' | 'warning' | 'info'

export interface BadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'content'> {
  type?: 'dot' | 'text' | 'icon'
  content?: ReactNode
  color?: BadgeColor
  variant?: 'filled' | 'outlined'
  bordered?: boolean
  className?: string
  style?: CSSProperties
  children?: ReactNode
  label?: ReactNode
  ref?: Ref<HTMLSpanElement>
}

const DOT: CSSProperties = { display: 'inline-block', width: 6, height: 6 }
const CORNER: CSSProperties = { position: 'absolute', top: 0, right: 0, transform: 'translate(50%, -50%)' }

export function Badge({
  type = 'dot',
  content,
  color = 'red',
  variant = 'filled',
  bordered,
  className,
  style,
  children,
  label,
  ref,
  ...rest
}: BadgeProps) {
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
    <span ref={ref} {...rest} className={cx('lark-badge', `lark-badge-${type}`, inline && 'lark-badge-dot-inline', className)} style={style}>
      {children}
      {mark}
      {inline && <span className="lark-badge__text">{label}</span>}
    </span>
  )
}
