import { createContext, type HTMLAttributes } from 'react'
import { cx } from '../../cx'

/** 行把列间距传给里面的列：列各自左右留一半，行左右各往外伸一半，两头就和外面对齐。 */
export const Gutter = createContext(0)

export interface RowProps extends HTMLAttributes<HTMLDivElement> {
  /** 列与列之间的距离，单位像素。 */
  gutter?: number
  /** 一行里高矮不一的列怎么对齐。 */
  align?: 'top' | 'middle' | 'bottom'
  /** 列占不满一行时怎么排。 */
  justify?: 'start' | 'center' | 'end' | 'space-between' | 'space-around'
  /** 放不下时换行，默认换。 */
  wrap?: boolean
}

/** 24 格栅格的一行，里面放 Col。 */
export function Row({ gutter = 0, align, justify, wrap = true, className, style, children, ...rest }: RowProps) {
  const half = gutter / 2
  return (
    <div
      {...rest}
      className={cx('lark-row', !wrap && 'lark-row--no-wrap', align && `lark-row--align-${align}`, justify && `lark-row--justify-${justify}`, className)}
      // 飞书的间距是写在元素上的，样式表里没有
      style={half ? { marginLeft: -half, marginRight: -half, ...style } : style}
    >
      <Gutter.Provider value={gutter}>{children}</Gutter.Provider>
    </div>
  )
}
