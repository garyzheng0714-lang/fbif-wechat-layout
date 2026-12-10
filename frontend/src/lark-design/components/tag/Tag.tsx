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
  /** 十三种颜色、六种状态色，或者直接给一个颜色值（当底色、白字，要别的字色写在 style 里）。默认中性灰。 */
  color?: TagColor | TagStatus | (string & {})
  /**
   * 样子，飞书不是每种颜色都有每种样子：
   * light 浅底和 ghost-transparent 半透明、select 可选中只有中性灰；ghost 实底白字有中性灰、蓝、洋红、红；
   * option 选项用的十三种颜色都有；avatar 带头像的有中性灰、蓝、橙。
   */
  variant?: 'light' | 'ghost' | 'ghost-transparent' | 'option' | 'select' | 'avatar'
  size?: 'xs' | 'sm' | 'md' | 'lg'
  /** 外形：圆角矩形、胶囊、正方形（只放一个字或一个图标）。 */
  shape?: 'rect' | 'round' | 'square'
  icon?: ReactNode
  closable?: boolean
  onClose?: (event: MouseEvent) => void
  disabled?: boolean
}

export function Tag({ color = 'neutral', variant, size = 'md', shape = 'rect', icon, closable, onClose, disabled, className, style, children, ...rest }: TagProps) {
  // 不在预设里的颜色，飞书是 other-color 这个类加上写在元素上的底色，样子（variant）不起作用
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
