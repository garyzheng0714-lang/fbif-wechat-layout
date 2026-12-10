import { cloneElement, isValidElement, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { cx } from '../../cx'

/**
 * 给图标套上飞书的图标外壳（飞书是 span 包 svg）：外面一层 span.lark-icon，里面是图标本身。
 * 图标用 Lucide（lucide-react）：没写 size 的给 1em，大小跟外壳的字号走；线宽用 Lucide 默认的 2（画布 24），颜色跟 currentColor。
 * 外壳身上的样式和点击（比如转箭头的 transform、左右间距）放在第三个参数里，挂在外壳上，不写在图标上。
 */
export function iconNode(node: ReactNode, className?: string, shell?: { onClick?: (e: MouseEvent) => void; style?: CSSProperties }): ReactElement {
  const icon = isValidElement<{ size?: number | string }>(node) && typeof node.type !== 'string' && node.props.size === undefined ? cloneElement(node, { size: '1em' }) : node
  return (
    <span {...shell} className={cx('lark-icon', className)}>
      {icon}
    </span>
  )
}
