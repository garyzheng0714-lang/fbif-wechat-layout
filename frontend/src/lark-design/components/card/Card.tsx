import type { HTMLAttributes } from 'react'
import { cx } from '../../cx'

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  shadow?: 'sm' | 'md' | 'lg'
  radius?: 'sm' | 'md' | 'lg'
  bordered?: boolean
  shadowed?: boolean
  hoverable?: boolean
}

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
