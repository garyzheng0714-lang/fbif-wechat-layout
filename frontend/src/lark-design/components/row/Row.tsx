import { createContext, type HTMLAttributes } from 'react'
import { cx } from '../../cx'

export const Gutter = createContext(0)

export interface RowProps extends HTMLAttributes<HTMLDivElement> {
  gutter?: number
  align?: 'top' | 'middle' | 'bottom'
  justify?: 'start' | 'center' | 'end' | 'space-between' | 'space-around'
  wrap?: boolean
}

export function Row({ gutter = 0, align, justify, wrap = true, className, style, children, ...rest }: RowProps) {
  const half = gutter / 2
  return (
    <div
      {...rest}
      className={cx('lark-row', !wrap && 'lark-row--no-wrap', align && `lark-row--align-${align}`, justify && `lark-row--justify-${justify}`, className)}
      style={half ? { marginLeft: -half, marginRight: -half, ...style } : style}
    >
      <Gutter.Provider value={gutter}>{children}</Gutter.Provider>
    </div>
  )
}
