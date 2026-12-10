import { CircleAlert, CircleCheck, CircleX, Info } from 'lucide-react'
import { useCallback, useEffect, useRef, type ReactElement, type ReactNode } from 'react'
import { useConfirmAction } from '../confirm/useConfirmAction'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { usePopup, type PopupControl } from '../popup/usePopup'

// 结构是照飞书样式表的选择器推的，量过的后台页面里没找到实例（外层、小箭头和气泡卡片同一套）：
// div.ud__popconfirm > div.ud__popconfirm-content > div.ud__popconfirm__overlay（图标 + 标题、说明）
//   + div.ud__popconfirm__overlay-button-group（取消、确定两个按钮，靠右）。
// 状态图标 span.ud__popconfirm-icon-<类型>，换成 Lucide 的。

export type PopconfirmType = 'warning' | 'info' | 'success' | 'error'

export interface PopconfirmProps extends PopupControl {
  /** 问的那句话，加粗。 */
  title: ReactNode
  /** 标题下面的补充说明。 */
  description?: ReactNode
  /** 前面图标的颜色和样子，默认警告（橙）。 */
  type?: PopconfirmType
  /** 换掉前面的图标；false 不要图标。 */
  icon?: ReactNode | false
  okText?: ReactNode
  cancelText?: ReactNode
  /** 确定按钮的颜色：主色（默认）或危险（删除这类）。 */
  okType?: 'primary' | 'danger'
  /** 点了确定。返回 Promise 时确定按钮转圈，成功后关上，失败留着。 */
  onConfirm?: () => void | Promise<unknown>
  onCancel?: () => void
  /**
   * 防误点：打开后这么多毫秒内点确定不算数（比如打开它的那一下双击连到了确定上），默认 0 不防。
   * 高危操作（删除、停用）建议 500。
   */
  guardMs?: number
  /** 触发元素，只能是一个元素，要能接 ref 和点击。 */
  children: ReactElement
}

const ICONS: Record<PopconfirmType, ReactNode> = {
  warning: <CircleAlert />,
  info: <Info />,
  success: <CircleCheck />,
  error: <CircleX />,
}

/**
 * 气泡确认框：点触发元素在旁边（默认上面）弹出一个小卡片问一句，确定或取消。
 * 按退出键、点外面关上（算取消）；打开时焦点落在“取消”上，误按回车不会直接确认。
 */
export function Popconfirm({
  title,
  description,
  type = 'warning',
  icon,
  okText = '确定',
  cancelText = '取消',
  okType = 'primary',
  onConfirm,
  onCancel,
  guardMs = 0,
  children,
  trigger = 'click',
  placement = 'top',
  ...control
}: PopconfirmProps) {
  const openedAt = useRef(0)
  // 确定、取消按钮自己关上时为真：这时不再当成“点外面关上”报一次取消
  const closing = useRef(false)
  const popup = usePopup({
    ...control,
    onOpenChange: (next) => {
      // 点外面、按退出键关上也算取消（正在确认时不算）
      if (!next && !closing.current && !loading) onCancel?.()
      control.onOpenChange?.(next)
    },
    trigger,
    placement,
    prefix: 'lark-popconfirm',
    motion: 'ud-tooltip-zoom',
    gap: 12,
    arrow: true,
    unmountOnExit: 'after-exit',
  })
  const open = popup.open
  const { busy, run } = useConfirmAction(open)
  const loading = busy !== null
  useEffect(() => {
    if (open) openedAt.current = Date.now()
  }, [open])

  const shut = () => {
    closing.current = true
    popup.setOpen(false)
    closing.current = false
  }

  const confirm = () => {
    if (guardMs > 0 && Date.now() - openedAt.current < guardMs) return
    void run('ok', onConfirm, shut)
  }

  // 打开时焦点给“取消”（按钮组里第一个）：误按回车不会直接确认，退出键照样能关
  const focusCancel = useCallback((el: HTMLDivElement | null) => {
    if (open) el?.querySelector('button')?.focus({ preventScroll: true })
  }, [open])

  const status = icon === false ? null : iconNode(icon ?? ICONS[type], `lark-popconfirm-icon-${icon != null ? 'customer' : type}`)

  return popup.render(
    children,
    <div className="lark-popconfirm-content" role="alertdialog" aria-label={typeof title === 'string' ? title : undefined}>
      <div className="lark-popconfirm__overlay">
        {status}
        <div style={{ minWidth: 0 }}>
          <div className="lark-popconfirm__overlay-title">{title}</div>
          {description != null && <div className="lark-popconfirm__overlay-content">{description}</div>}
        </div>
      </div>
      <div ref={focusCancel} className="lark-popconfirm__overlay-button-group">
        <Button
          size="sm"
          disabled={loading}
          onClick={() => {
            onCancel?.()
            shut()
          }}
        >
          {cancelText}
        </Button>
        <Button size="sm" variant="filled" color={okType} loading={loading} onClick={() => void confirm()}>
          {okText}
        </Button>
      </div>
    </div>,
  )
}
