import { cloneElement, isValidElement, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode } from 'react'
import { cx } from '../../cx'

export function iconNode(node: ReactNode, className?: string, shell?: { onClick?: (e: MouseEvent) => void; style?: CSSProperties }): ReactElement {
  const icon = isValidElement<{ size?: number | string }>(node) && typeof node.type !== 'string' && node.props.size === undefined ? cloneElement(node, { size: '1em' }) : node
  return (
    <span {...shell} className={cx('lark-icon', className)}>
      {icon}
    </span>
  )
}
