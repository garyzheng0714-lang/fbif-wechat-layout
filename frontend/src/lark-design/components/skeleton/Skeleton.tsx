import type { CSSProperties, HTMLAttributes, Ref } from 'react'
import { cx } from '../../cx'
import { useReducedMotion } from '../../useMediaQuery'

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  animation?: boolean
  ref?: Ref<HTMLDivElement>
}

export function Skeleton({ animation = true, className, children, ref, ...rest }: SkeletonProps) {
  const still = useReducedMotion()
  return (
    <div ref={ref} {...rest} aria-hidden className={cx('lark-skeleton', animation && !still && 'lark-skeleton-animation', className)}>
      {children}
    </div>
  )
}

export interface SkeletonItemProps extends HTMLAttributes<HTMLDivElement> {
  shape?: 'content' | 'avatar'
  width?: CSSProperties['width']
  height?: CSSProperties['height']
  style?: CSSProperties
  className?: string
  ref?: Ref<HTMLDivElement>
}

export function SkeletonItem({ shape = 'content', width, height, style, className, ref, ...rest }: SkeletonItemProps) {
  return (
    <div
      ref={ref}
      {...rest}
      className={cx('lark-skeleton__item', `lark-skeleton__item-${shape}`, className)}
      style={width != null || height != null ? { width, height, ...style } : style}
    >
      <div className="lark-skeleton__item__animation-layer" />
    </div>
  )
}
