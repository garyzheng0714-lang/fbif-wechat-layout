import { Inbox } from 'lucide-react'
import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

// 结构是照飞书样式表的选择器推的，量过的后台页面里没找到实例：
// div.ud__empty > div.ud__empty-image + div.ud__empty-title + div.ud__empty-description + div.ud__empty-footer。
// 飞书在图那一格放的是自己的插画，不照搬，默认换成一个 Lucide 图标；大小是我们定的。
const defaultImage = iconNode(<Inbox />, undefined, { style: { fontSize: 48, color: 'var(--lark-icon-n2)' } })

export interface EmptyProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  /** 上面那张图。不传放一个默认图标；传 null 不出图。 */
  image?: ReactNode | null
  title?: ReactNode
  description?: ReactNode
  /** 放按钮。飞书这一排是反着排的：先写的在右边。 */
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
