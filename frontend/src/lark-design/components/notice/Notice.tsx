import { CircleAlert, CircleCheck, CircleX, Info, X } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { SpinIcon } from '../svg/SpinIcon'

export type NoticeType = 'info' | 'success' | 'warning' | 'error'

export interface NoticeProps {
  type?: NoticeType
  variant?: 'outlined' | 'plain' | 'filled'
  title?: ReactNode
  children?: ReactNode
  action?: ReactNode
  icon?: boolean | ReactNode
  loading?: boolean
  closable?: boolean
  onClose?: () => void
  banner?: boolean
  center?: boolean
  className?: string
  style?: CSSProperties
}

const ICONS: Record<NoticeType, ReactNode> = {
  info: <Info />,
  success: <CircleCheck />,
  warning: <CircleAlert />,
  error: <CircleX />,
}

export function Notice({
  type = 'info',
  variant = 'outlined',
  title,
  children,
  action,
  icon = true,
  loading = false,
  closable = false,
  onClose,
  banner = false,
  center = false,
  className,
  style,
}: NoticeProps) {
  const status = loading ? <SpinIcon className="lark-notice__statusIcon" /> : icon === false ? null : iconNode(icon === true ? ICONS[type] : icon, 'lark-notice__statusIcon')
  const close = closable && <Button variant="icon" size="sm" className="lark-notice__close" icon={<X />} aria-label="关闭" onClick={onClose} />
  const hasTitle = title != null && title !== false
  return (
    <div
      role="alert"
      style={style}
      className={cx(
        'lark-notice',
        `lark-notice--${variant}`,
        `lark-notice-${type}`,
        status != null && 'lark-notice-showIcon',
        closable && 'lark-notice-closable',
        hasTitle && 'lark-notice-has-title',
        action != null && 'lark-notice-has-action',
        banner && 'lark-notice-banner',
        center && 'lark-notice-align-center',
        className,
      )}
    >
      {status}
      <div className={cx('lark-notice__main', !hasTitle && 'lark-notice__main--no-title')}>
        {hasTitle && (
          <div className="lark-notice__title">
            {title}
            {close}
          </div>
        )}
        <div className="lark-notice__description">
          <div className="lark-notice__description-content">{children}</div>
          {action != null && <div className="lark-notice__description-action">{action}</div>}
        </div>
        {!hasTitle && close}
      </div>
    </div>
  )
}
