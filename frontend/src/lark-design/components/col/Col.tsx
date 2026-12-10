import { useContext, type HTMLAttributes } from 'react'
import { cx } from '../../cx'
import { Gutter } from '../row/Row'

/** 一列在某个屏宽下怎么摆，数字都按 24 格算。 */
export interface ColLayout {
  /** 占几格，0 是藏起来。 */
  span?: number
  /** 左边空出几格。 */
  offset?: number
  /** 往右挪几格（只挪显示位置，不挤别的列）。 */
  push?: number
  /** 往左挪几格。 */
  pull?: number
  /** 排第几个。 */
  order?: number
}

const BREAKPOINTS = ['xs', 'sm', 'md', 'lg', 'xl', 'xxl'] as const
type Breakpoint = (typeof BREAKPOINTS)[number]

export interface ColProps extends HTMLAttributes<HTMLDivElement>, ColLayout, Partial<Record<Breakpoint, number | ColLayout>> {}

/** 飞书的类名：不分屏宽的是 lark-col-span-12，分屏宽的是 lark-col-md-span-12。 */
const layoutClasses = (layout: ColLayout, prefix: string) =>
  (['span', 'offset', 'push', 'pull', 'order'] as const).map((key) => layout[key] !== undefined && `${prefix}-${key}-${layout[key]}`)

/**
 * 栅格的一列，放在 Row 里。span 等直接写的不分屏宽；xs 到 xxl 写屏幕够宽时换成的摆法
 * （sm 起 576 像素、md 768、lg 992、xl 1200、xxl 1600），只写数字就是占几格。
 */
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
