import type { HTMLAttributes } from 'react'
import { cx } from '../../cx'

export interface DividerProps extends HTMLAttributes<HTMLDivElement> {
  direction?: 'horizontal' | 'vertical'
  dashed?: boolean
  textAlign?: 'center' | 'left' | 'right'
}

export function Divider({ direction = 'horizontal', dashed, textAlign = 'center', className, children, ...rest }: DividerProps) {
  const withText = direction === 'horizontal' && children != null
  return (
    <div
      {...rest}
      role="separator"
      className={cx(
        'lark-divider',
        `lark-divider--${direction}`,
        withText && 'lark-divider--with-text',
        withText && textAlign !== 'center' && `lark-divider--with-text-${textAlign}`,
        dashed && 'lark-divider--dashed',
        className,
      )}
    >
      {withText && <span className="lark-divider__title">{children}</span>}
    </div>
  )
}
