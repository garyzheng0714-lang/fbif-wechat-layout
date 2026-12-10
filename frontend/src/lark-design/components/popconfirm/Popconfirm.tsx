import { CircleAlert, CircleCheck, CircleX, Info } from 'lucide-react'
import { useCallback, useEffect, useRef, type ReactElement, type ReactNode } from 'react'
import { useConfirmAction } from '../confirm/useConfirmAction'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { usePopup, type PopupControl } from '../popup/usePopup'

export type PopconfirmType = 'warning' | 'info' | 'success' | 'error'

export interface PopconfirmProps extends PopupControl {
  title: ReactNode
  description?: ReactNode
  type?: PopconfirmType
  icon?: ReactNode | false
  okText?: ReactNode
  cancelText?: ReactNode
  okType?: 'primary' | 'danger'
  onConfirm?: () => void | Promise<unknown>
  onCancel?: () => void
  guardMs?: number
  children: ReactElement
}

const ICONS: Record<PopconfirmType, ReactNode> = {
  warning: <CircleAlert />,
  info: <Info />,
  success: <CircleCheck />,
  error: <CircleX />,
}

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
  const closing = useRef(false)
  const popup = usePopup({
    ...control,
    canClose: () => !pending.current,
    onOpenChange: (next) => {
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
  const { busy, pending, run } = useConfirmAction(open)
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
          onClick={() => void run('cancel', onCancel, shut)}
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
