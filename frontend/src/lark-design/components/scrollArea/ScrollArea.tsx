import type { HTMLAttributes, Ref } from 'react'
import { cx } from '../../cx'

export interface ScrollAreaProps extends HTMLAttributes<HTMLDivElement> {
  direction?: 'y' | 'x' | 'both'
  hideBar?: boolean
  ref?: Ref<HTMLDivElement>
}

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
