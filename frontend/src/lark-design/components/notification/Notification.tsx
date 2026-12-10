import { CircleAlert, CircleCheck, CircleX, Info, X } from 'lucide-react'
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { openMsg } from '../msg/Msg'

// 结构是照飞书样式表的选择器推的，量过的后台页面里没找到实例：
// div.ud__notification（圆角、投影、动效）> div.ud__notification__notice-content.ud__notification__notice-<类型>（白底卡片，420 宽）
//   > div.__notice-border（左边 4 宽的彩条）、span.__notice-icon-<类型>（左上角的图标）、div.__notice-with-icon 或 -hide-icon（标题、说明、按钮区）、关闭按钮。
// 放在四个角的消息容器里（Msg），卡片照容器靠左靠右；进出场是样式表里 notification-animation 那一套（从边上滑进来、淡入淡出）。

export type NotificationType = 'info' | 'success' | 'warning' | 'error' | 'default'
export type NotificationPlacement = 'topRight' | 'topLeft' | 'bottomRight' | 'bottomLeft'

export interface NotificationProps {
  /** 哪种通知：信息、成功、警告、出错各带图标和左边彩条；default 什么都不带（默认）。 */
  type?: NotificationType
  /** 加粗的标题。 */
  title?: ReactNode
  /** 标题下面的正文。 */
  description?: ReactNode
  /** 右下角的按钮（靠右排，按钮之间隔 12）。 */
  btn?: ReactNode
  /** 正文下面一行操作（比如文字链接），靠右。 */
  operation?: ReactNode
  /** 换掉左上角的图标；false 不要图标。 */
  icon?: ReactNode | false
  /** 右上角带关闭按钮，默认带。 */
  closable?: boolean
  onClose?: () => void
  /** 左边按类型的彩条，默认带。 */
  bordered?: boolean
  className?: string
  style?: CSSProperties
}

const ICONS: Record<Exclude<NotificationType, 'default'>, ReactNode> = {
  info: <Info />,
  success: <CircleCheck />,
  warning: <CircleAlert />,
  error: <CircleX />,
}

/** 一张通知卡片。一般不直接摆，用 openNotification 弹；要自己放进消息容器（Msg）也行，animation 用默认的 notification-animation。 */
export function Notification({ type = 'default', title, description, btn, operation, icon, closable = true, onClose, bordered = true, className, style }: NotificationProps) {
  const glyph = icon === false ? null : icon ?? (type === 'default' ? null : ICONS[type])
  return (
    <div className={cx('lark-notification', className)} style={style} role={type === 'error' || type === 'warning' ? 'alert' : 'status'}>
      <div className={cx('lark-notification__notice-content', `lark-notification__notice-${type}`)}>
        {bordered && type !== 'default' && <div className="lark-notification__notice-border" />}
        {glyph != null && iconNode(glyph, `lark-notification__notice-icon-${type}`)}
        <div className={glyph != null ? 'lark-notification__notice-with-icon' : 'lark-notification__notice-hide-icon'}>
          {title != null && <div className="lark-notification__notice-title">{title}</div>}
          {description != null && <div className="lark-notification__notice-des">{description}</div>}
          {operation != null && <div className="lark-notification__notice-operation">{operation}</div>}
          {btn != null && <div className="lark-notification__notice-btn">{btn}</div>}
        </div>
        {closable && <Button variant="icon" size="sm" className="lark-notification__notice-close" icon={<X />} aria-label="关闭" onClick={onClose} />}
      </div>
    </div>
  )
}

export interface OpenNotificationOptions extends Omit<NotificationProps, 'onClose'> {
  /** 弹在哪个角，默认右上。 */
  placement?: NotificationPlacement
  /** 多少毫秒后自己收起，默认 4500；0 是不自己收。鼠标停在卡片上时不收。 */
  duration?: number
  /** 同一个 key 再弹一次，先把旧的那张收掉，换成新的（比如“上传中”换成“上传完成”）。 */
  key?: string
  /** 收起时调用（点关闭、到时间、调关闭函数都算）。 */
  onClose?: () => void
}

/** 到时间自己收：鼠标移进卡片暂停，移出重新计时。 */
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
    // 只在挂上时开始计时
  }, [])
  return (
    <div onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={start}>
      {children}
    </div>
  )
}

const byKey = new Map<string, () => void>()

/**
 * 在窗口一个角上弹一张通知，返回收起它的函数。和飞书后台一样挂在页面最外层、那个角的消息容器里，一张张往下排。
 */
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

/** 按 key 收起一张用 openNotification 弹出来的通知。 */
export function closeNotification(key: string) {
  byKey.get(key)?.()
}
