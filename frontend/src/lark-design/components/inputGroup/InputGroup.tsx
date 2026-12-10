import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'

export interface InputGroupProps {
  compact?: boolean
  size?: 'sm' | 'md' | 'lg'
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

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

export function InputAddon({ children, className, style }: InputAddonProps) {
  return (
    <span className={cx('lark-combo__addon', className)} style={style}>
      {children}
    </span>
  )
}
