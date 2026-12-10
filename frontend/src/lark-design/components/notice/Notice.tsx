import { CircleAlert, CircleCheck, CircleX, Info, X } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { SpinIcon } from '../svg/SpinIcon'

export type NoticeType = 'info' | 'success' | 'warning' | 'error'

export interface NoticeProps {
  /** 哪种提示：信息（默认，蓝）、成功（绿）、警告（橙）、出错（红）。 */
  type?: NoticeType
  /** 样子：描边浅底（默认）、白底带阴影、无边框浅底。 */
  variant?: 'outlined' | 'plain' | 'filled'
  /** 正文上面加粗的一行，不给就只有正文。 */
  title?: ReactNode
  /** 正文。 */
  children?: ReactNode
  /** 正文后面的操作，比如一个文字按钮。 */
  action?: ReactNode
  /** 前面的状态图标：默认按类型给一个，false 不要，也可以换成自己的图标。 */
  icon?: boolean | ReactNode
  /** 正在处理：前面的图标换成转圈。 */
  loading?: boolean
  /** 右边带关闭按钮，点了调 onClose。 */
  closable?: boolean
  onClose?: () => void
  /** 通栏：没有圆角和边框，贴着页面边上放。 */
  banner?: boolean
  /** 内容居中。 */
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

/** 一条提示：图标、正文、关闭按钮排成一行。页面里的提示条、顶上弹出的提示（Toast）都是它。 */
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
        {/* 有标题时关闭按钮放在标题这一行的右头（样式表里标题一行是两头对齐）；没量到实例，按样式表推的 */}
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
