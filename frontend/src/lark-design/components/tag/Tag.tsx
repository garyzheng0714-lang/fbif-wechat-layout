import { X } from 'lucide-react'
import type { HTMLAttributes, MouseEvent, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

const COLORS = ['neutral', 'blue', 'wathet', 'turquoise', 'green', 'lime', 'yellow', 'orange', 'red', 'carmine', 'violet', 'purple', 'indigo'] as const
const STATUSES = ['waiting', 'success', 'info', 'warning', 'error', 'missing'] as const
const PRESET = new Set<string>([...COLORS, ...STATUSES])
export type TagColor = (typeof COLORS)[number]
export type TagStatus = (typeof STATUSES)[number]

export interface TagProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'color'> {
  color?: TagColor | TagStatus | (string & {})
  variant?: 'light' | 'ghost' | 'ghost-transparent' | 'option' | 'select' | 'avatar'
  size?: 'xs' | 'sm' | 'md' | 'lg'
  shape?: 'rect' | 'round' | 'square'
  icon?: ReactNode
  closable?: boolean
  onClose?: (event: MouseEvent) => void
  disabled?: boolean
}

export function Tag({ color = 'neutral', variant, size = 'md', shape = 'rect', icon, closable, onClose, disabled, className, style, children, ...rest }: TagProps) {
  const preset = PRESET.has(color)
  return (
    <span
      {...rest}
      style={preset ? style : { backgroundColor: color, ...style }}
      className={cx(
        'lark-tag',
        `lark-tag-${size}`,
        `lark-tag-${shape}`,
        preset ? `lark-tag-${color}${variant ? `-${variant}` : ''}` : 'lark-tag-other-color',
        icon != null && 'lark-tag-has-icon',
        disabled && 'lark-tag-disabled',
        className,
      )}
    >
      {icon != null && iconNode(icon, 'lark-tag__status-icon')}
      {children != null && <div className={cx('lark-tag__content', icon != null && 'lark-tag__content-has-icon', 'lark-textOverflow')}>{children}</div>}
      {closable && iconNode(<X />, 'lark-tag__close-icon', { onClick: (event) => !disabled && onClose?.(event) })}
    </span>
  )
}
