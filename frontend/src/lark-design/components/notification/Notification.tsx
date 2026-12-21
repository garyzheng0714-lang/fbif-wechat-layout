import { AlertCircle, CircleCheck, Close, Info, XCircle } from '../../icons'
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { openMsg } from '../msg/Msg'
import { SpinIcon } from '../svg/SpinIcon'

export type NotificationType = 'info' | 'success' | 'warning' | 'error' | 'default'
export type NotificationPlacement = 'topRight' | 'topLeft' | 'bottomRight' | 'bottomLeft'

export interface NotificationProps {
  type?: NotificationType
  title?: ReactNode
  description?: ReactNode
  btn?: ReactNode
  operation?: ReactNode
  icon?: ReactNode | false
  loading?: boolean
  closable?: boolean
  closeLabel?: string
  onClose?: () => void
  bordered?: boolean
  className?: string
  style?: CSSProperties
}

const ICONS: Record<Exclude<NotificationType, 'default'>, ReactNode> = {
  info: <Info />,
  success: <CircleCheck />,
  warning: <AlertCircle />,
  error: <XCircle />,
}

export function Notification({ type = 'default', title, description, btn, operation, icon, loading = false, closable = true, closeLabel = '关闭', onClose, bordered = true, className, style }: NotificationProps) {
  const glyph = loading ? null : icon === false ? null : icon ?? (type === 'default' ? null : ICONS[type])
  const hasIcon = loading || glyph != null
  return (
    <div className={cx('lark-notification', className)} style={style} role={type === 'error' || type === 'warning' ? 'alert' : 'status'}>
      <div className={cx('lark-notification__notice-content', `lark-notification__notice-${type}`)}>
        {bordered && type !== 'default' && <div className="lark-notification__notice-border" />}
        {loading ? (
          <span className={cx('lark-icon', `lark-notification__notice-icon-${type}`)}>
            <SpinIcon />
          </span>
        ) : (
          glyph != null && iconNode(glyph, `lark-notification__notice-icon-${type}`)
        )}
        <div className={hasIcon ? 'lark-notification__notice-with-icon' : 'lark-notification__notice-hide-icon'}>
          {title != null && <div className="lark-notification__notice-title">{title}</div>}
          {description != null && <div className="lark-notification__notice-des">{description}</div>}
          {operation != null && <div className="lark-notification__notice-operation">{operation}</div>}
          {btn != null && <div className="lark-notification__notice-btn">{btn}</div>}
        </div>
        {closable && <Button variant="icon" size="sm" className="lark-notification__notice-close" icon={<Close />} aria-label={closeLabel} onClick={onClose} />}
      </div>
    </div>
  )
}

export interface OpenNotificationOptions extends Omit<NotificationProps, 'onClose'> {
  placement?: NotificationPlacement
  duration?: number
  key?: string
  onClose?: () => void
}

function AutoClose({ duration, onDone, children }: { duration: number; onDone: () => void; children: ReactNode }) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const done = useRef(onDone)
  done.current = onDone
  const start = () => {
    clearTimeout(timer.current)
    if (duration > 0) timer.current = setTimeout(() => done.current(), duration)
  }
  useEffect(() => {
    start()
    return () => clearTimeout(timer.current)
  }, [])
  return (
    <div onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={start}>
      {children}
    </div>
  )
}

const byKey = new Map<string, () => void>()

export function openNotification({ placement = 'topRight', duration = 4500, key, onClose, ...props }: OpenNotificationOptions): () => void {
  if (key !== undefined) byKey.get(key)?.()
  let closed = false
  let dismiss = () => {}
  const close = () => {
    if (closed) return
    closed = true
    if (key !== undefined && byKey.get(key) === close) byKey.delete(key)
    dismiss()
    onClose?.()
  }
  dismiss = openMsg(
    <AutoClose duration={duration} onDone={close}>
      <Notification {...props} onClose={close} />
    </AutoClose>,
    { placement, duration: 0, animation: 'notification-animation' },
  )
  if (key !== undefined) byKey.set(key, close)
  return close
}

export function closeNotification(key: string) {
  byKey.get(key)?.()
}
