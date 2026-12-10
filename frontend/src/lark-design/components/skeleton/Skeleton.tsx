import type { CSSProperties, HTMLAttributes } from 'react'
import { cx } from '../../cx'
import { useReducedMotion } from '../chat/motion'

// 结构是照飞书样式表的选择器推的，量过的后台页面里没找到实例：
// div.ud__skeleton(.ud__skeleton-animation) > div.ud__skeleton__item(-content | -avatar) > div.ud__skeleton__item__animation-layer。
// 每一条的长宽、怎么排由调用方定，飞书样式表只管条和圆的默认大小。

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  /** 扫光动画，默认开；系统设了减少动效时不动。 */
  animation?: boolean
}

/** 骨架屏的外框，里面放 SkeletonItem，自己排版。读屏软件跳过整块。 */
export function Skeleton({ animation = true, className, children, ...rest }: SkeletonProps) {
  const still = useReducedMotion()
  return (
    <div {...rest} aria-hidden className={cx('lark-skeleton', animation && !still && 'lark-skeleton-animation', className)}>
      {children}
    </div>
  )
}

export interface SkeletonItemProps {
  /** content 一条字（默认，高 14、圆角 6），avatar 一个圆（32）。 */
  shape?: 'content' | 'avatar'
  width?: CSSProperties['width']
  height?: CSSProperties['height']
  style?: CSSProperties
  className?: string
}

export function SkeletonItem({ shape = 'content', width, height, style, className }: SkeletonItemProps) {
  return (
    <div className={cx('lark-skeleton__item', `lark-skeleton__item-${shape}`, className)} style={width != null || height != null ? { width, height, ...style } : style}>
      <div className="lark-skeleton__item__animation-layer" />
    </div>
  )
}
