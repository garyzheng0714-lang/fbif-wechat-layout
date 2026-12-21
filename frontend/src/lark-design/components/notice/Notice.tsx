import { AlertCircle, CircleCheck, Close, Info, XCircle } from '../../icons'
import { useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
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
  onClose?: (e: MouseEvent<HTMLButtonElement>) => void
  banner?: boolean
  center?: boolean
  className?: string
  style?: CSSProperties
}

const ICONS: Record<NoticeType, ReactNode> = {
  info: <Info />,
  success: <CircleCheck />,
  warning: <AlertCircle />,
  error: <XCircle />,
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
  const [closed, setClosed] = useState(false)
  if (closed) return null
  const handleClose = (e: MouseEvent<HTMLButtonElement>) => {
    onClose?.(e)
    if (!e.defaultPrevented) setClosed(true)
  }
  const status = loading ? <SpinIcon className="lark-notice__statusIcon" /> : icon === false ? null : iconNode(icon === true ? ICONS[type] : icon, 'lark-notice__statusIcon')
  const close = closable && <Button variant="icon" size="sm" className="lark-notice__close" icon={<Close />} aria-label="关闭" onClick={handleClose} />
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
