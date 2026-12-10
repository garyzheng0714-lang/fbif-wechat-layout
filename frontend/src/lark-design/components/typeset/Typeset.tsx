import type { HTMLAttributes, Ref } from 'react'
import { cx } from '../../cx'

// 文章排版：照用户的老组件库 Fluid Functionalism 的 .typeset 做，字号、字重、行高、颜色换成本库的设计变量。
// 数字在 参考/老组件库实测/文章排版-关键尺寸.json（每个数写了出处），样式在同目录 typeset.css，tests/typeset.test.mjs 核对。

export interface TypesetProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>
}

/**
 * 文章排版容器：里面直接写 h1 到 h6、p、列表、引用、代码、表格、链接、分割线、图片，自动排好（行宽、段距、标题上下的距离、字号颜色）。
 * 排版规则的权重是零，里面的元素自己带类名的样式总是赢；有一块不想被排版（比如里面嵌了组件），给它加 lark-not-typeset 类。
 */
export function Typeset({ className, ...rest }: TypesetProps) {
  return <div {...rest} className={cx('lark-typeset', className)} />
}
