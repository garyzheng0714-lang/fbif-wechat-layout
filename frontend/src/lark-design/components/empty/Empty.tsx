import { Inbox } from 'lucide-react'
import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

const defaultImage = iconNode(<Inbox />, undefined, { style: { fontSize: 48, color: 'var(--lark-icon-n2)' } })

export interface EmptyProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  image?: ReactNode | null
  title?: ReactNode
  description?: ReactNode
  footer?: ReactNode
}

export function Empty({ image = defaultImage, title, description, footer, className, ...rest }: EmptyProps) {
  return (
    <div {...rest} className={cx('lark-empty', className)}>
      {image != null && <div className="lark-empty-image">{image}</div>}
      {title != null && <div className="lark-empty-title">{title}</div>}
      {description != null && <div className="lark-empty-description">{description}</div>}
      {footer != null && <div className="lark-empty-footer">{footer}</div>}
    </div>
  )
}
