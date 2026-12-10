import { Children, type HTMLAttributes } from 'react'
import { cx } from '../../cx'

export interface SpaceProps extends HTMLAttributes<HTMLDivElement> {
  direction?: 'horizontal' | 'vertical'
  size?: number
  align?: 'center' | 'start' | 'end' | 'baseline' | 'stretch'
  inline?: boolean
}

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
