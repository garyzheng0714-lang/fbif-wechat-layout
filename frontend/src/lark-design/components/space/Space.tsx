import { Children, type HTMLAttributes } from 'react'
import { cx } from '../../cx'

export interface SpaceProps extends HTMLAttributes<HTMLDivElement> {
  direction?: 'horizontal' | 'vertical'
  /** 相邻两项之间的距离，单位像素。默认 8。 */
  size?: number
  align?: 'center' | 'start' | 'end' | 'baseline' | 'stretch'
  /** 整体当成一行里的东西（不独占一行）。 */
  inline?: boolean
}

/** 把一排或一列东西按固定间距排开。 */
export function Space({ direction = 'horizontal', size = 8, align = direction === 'horizontal' ? 'center' : undefined, inline, className, children, ...rest }: SpaceProps) {
  const items = Children.toArray(children)
  const side = direction === 'horizontal' ? 'marginRight' : 'marginBottom'
  return (
    <div {...rest} className={cx('lark-space', `lark-space-${direction}`, inline && 'lark-space-inline', align && `lark-space-align-${align}`, className)}>
      {items.map((item, index) => (
        <div key={index} className="lark-space__item" style={index < items.length - 1 ? { [side]: size } : undefined}>
          {item}
        </div>
      ))}
    </div>
  )
}
