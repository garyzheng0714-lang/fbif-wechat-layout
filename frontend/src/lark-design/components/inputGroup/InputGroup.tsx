import { Children, cloneElement, isValidElement, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { FieldSizeContext, type FieldSize } from '../form/sizeContext'

export interface InputGroupProps {
  compact?: boolean
  size?: FieldSize
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

export function InputGroup({ compact = true, size = 'md', children, className, style }: InputGroupProps) {
  const content = Children.map(children, (child) => {
    if (isValidElement<{ size?: FieldSize }>(child) && child.type === Button && child.props.size === undefined) {
      return cloneElement(child, { size })
    }
    return child
  })
  return (
    <FieldSizeContext.Provider value={size}>
      <div className={cx('lark-combo', compact && 'lark-combo--compact', `lark-combo--${size}`, className)} style={style} role="group">
        {content}
      </div>
    </FieldSizeContext.Provider>
  )
}

export interface InputAddonProps {
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

export function InputAddon({ children, className, style }: InputAddonProps) {
  return (
    <span className={cx('lark-combo__addon', className)} style={style}>
      {children}
    </span>
  )
}
