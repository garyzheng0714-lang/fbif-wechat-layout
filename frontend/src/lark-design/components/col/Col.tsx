import { useContext, type HTMLAttributes } from 'react'
import { cx } from '../../cx'
import { Gutter } from '../row/Row'

export interface ColLayout {
  span?: number
  offset?: number
  push?: number
  pull?: number
  order?: number
}

const BREAKPOINTS = ['xs', 'sm', 'md', 'lg', 'xl', 'xxl'] as const
type Breakpoint = (typeof BREAKPOINTS)[number]

export interface ColProps extends HTMLAttributes<HTMLDivElement>, ColLayout, Partial<Record<Breakpoint, number | ColLayout>> {}

const layoutClasses = (layout: ColLayout, prefix: string) =>
  (['span', 'offset', 'push', 'pull', 'order'] as const).map((key) => layout[key] !== undefined && `${prefix}-${key}-${layout[key]}`)

export function Col({ span, offset, push, pull, order, xs, sm, md, lg, xl, xxl, className, style, children, ...rest }: ColProps) {
  const gutter = useContext(Gutter)
  const half = gutter / 2
  const responsive = { xs, sm, md, lg, xl, xxl }
  const classes = [
    ...layoutClasses({ span, offset, push, pull, order }, 'lark-col'),
    ...BREAKPOINTS.flatMap((bp) => {
      const value = responsive[bp]
      return value === undefined ? [] : layoutClasses(typeof value === 'number' ? { span: value } : value, `lark-col-${bp}`)
    }),
  ]
  return (
    <div {...rest} className={cx('lark-col', ...classes, className)} style={half ? { paddingLeft: half, paddingRight: half, ...style } : style}>
      {children}
    </div>
  )
}
