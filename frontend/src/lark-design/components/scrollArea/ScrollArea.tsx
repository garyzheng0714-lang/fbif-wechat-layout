import type { HTMLAttributes, Ref } from 'react'
import { cx } from '../../cx'

export interface ScrollAreaProps extends HTMLAttributes<HTMLDivElement> {
  /** 往哪个方向滚：竖着（默认）、横着、两个方向都滚。 */
  direction?: 'y' | 'x' | 'both'
  /** 滚动条平时透明，鼠标移到滚动条上才显出来。飞书的抽屉内容区、弹窗正文都是这样。 */
  hideBar?: boolean
  ref?: Ref<HTMLDivElement>
}

/**
 * 能滚的一块，滚动条是飞书的细圆条（宽 11、两边各留 2 的透明边）。
 * 抽屉的内容区、弹窗的正文就是它，className 落在同一个元素上。
 */
export function ScrollArea({ direction = 'y', hideBar = false, className, ...rest }: ScrollAreaProps) {
  return (
    <div
      {...rest}
      className={cx(
        className,
        'lark-scrollArea',
        hideBar && 'lark-scrollArea-hide-bar',
        direction !== 'y' && 'lark-scrollArea-x',
        direction !== 'x' && 'lark-scrollArea-y',
      )}
    />
  )
}
