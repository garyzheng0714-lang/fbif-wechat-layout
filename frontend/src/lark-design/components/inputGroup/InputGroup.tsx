import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'

export interface InputGroupProps {
  /** 紧凑拼接：子控件之间去掉重复边线与内侧圆角，共用一体化外框（如区号+手机号、下拉维度+搜索框、邮箱前缀+域名后缀）。 */
  compact?: boolean
  size?: 'sm' | 'md' | 'lg'
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

/** 飞书复合组合输入框容器：统一区号+手机号、维度下拉+搜索框、前缀+域名等拼接控件的边框、高度与焦点层次。 */
export function InputGroup({ compact = true, size = 'md', children, className, style }: InputGroupProps) {
  return (
    <div className={cx('lark-combo', compact && 'lark-combo--compact', `lark-combo--${size}`, className)} style={style} role="group">
      {children}
    </div>
  )
}

export interface InputAddonProps {
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

/** 组合输入框里的静态前缀/后缀文本块（如邮箱域名、单位后缀）。 */
export function InputAddon({ children, className, style }: InputAddonProps) {
  return (
    <span className={cx('lark-combo__addon', className)} style={style}>
      {children}
    </span>
  )
}
