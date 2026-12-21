import { Alert, AlertCircle, CircleCheck, Info, XCircle } from '../../icons'
import { useId, useLayoutEffect, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { useConfirmAction } from './useConfirmAction'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { Dialog, type DialogProps } from '../dialog/Dialog'
import { iconNode } from '../icon/icon'

export type ConfirmType = 'info' | 'success' | 'warning' | 'error' | 'confirm'

export interface ConfirmProps extends Pick<DialogProps, 'open' | 'width' | 'centered' | 'mask' | 'container' | 'inline' | 'className' | 'style' | 'onExited'> {
  type?: ConfirmType
  title?: ReactNode
  children?: ReactNode
  icon?: ReactNode | null
  extra?: ReactNode
  footer?: ReactNode | null
  okText?: ReactNode
  okColor?: 'primary' | 'danger'
  cancelText?: ReactNode
  showCancel?: boolean
  onOk?: () => unknown
  onCancel?: () => unknown
  onClose?: () => void
  maskClosable?: boolean
}

const isPromise = (v: unknown): v is Promise<unknown> => !!v && typeof (v as Promise<unknown>).then === 'function'

const ICONS: Record<ConfirmType, ReactNode> = {
  info: <Info />,
  success: <CircleCheck />,
  warning: <Alert />,
  error: <XCircle />,
  confirm: <AlertCircle />,
}

export function Confirm({
  type = 'confirm',
  title,
  children,
  icon,
  extra,
  footer,
  okText = '确定',
  okColor,
  cancelText = '取消',
  showCancel = type === 'confirm',
  onOk,
  onCancel,
  onClose,
  maskClosable = false,
  width,
  className,
  ...dialog
}: ConfirmProps) {
  const titleId = useId()
  const { busy, run } = useConfirmAction(dialog.open)
  const shownIcon = icon === null ? null : (icon ?? ICONS[type])

  return (
    <Dialog
      {...dialog}
      size="sm"
      width={width}
      maskClosable={maskClosable}
      onClose={() => void run('cancel', onCancel, onClose)}
      aria-labelledby={title != null ? titleId : undefined}
      className={cx('lark-confirm', className)}
    >
      <div className={cx('lark-confirm__content', `lark-confirm-${type}`, shownIcon != null && 'lark-confirm-hasIcon')}>
        <div className="lark-confirm__header">
          <div className="lark-confirm__title">
            {shownIcon != null && iconNode(shownIcon, 'lark-confirm__icon', { style: { fontSize: 24, marginRight: 16, flex: 'none', alignSelf: 'flex-start' } })}
            <div className="lark-confirm__titleContent" id={titleId}>
              {title}
            </div>
          </div>
          {children != null && <div className="lark-confirm__body">{children}</div>}
        </div>
        {footer !== null && (
          <div className="lark-confirm__footer">
            {extra != null && <div className="lark-confirm__footer__extraAction">{extra}</div>}
            {footer ?? (
              <div className="lark-confirm__footer__btns">
                <Button variant="filled" color={okColor ?? (type === 'error' ? 'danger' : 'primary')} loading={busy === 'ok'} disabled={busy === 'cancel'} onClick={() => void run('ok', onOk, onClose)}>
                  {okText}
                </Button>
                {showCancel && (
                  <Button loading={busy === 'cancel'} disabled={busy === 'ok'} onClick={() => void run('cancel', onCancel, onClose)}>
                    {cancelText}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}

export type OpenConfirmOptions = Omit<ConfirmProps, 'open' | 'onClose' | 'inline' | 'children' | 'onExited'> & {
  content?: ReactNode
}

export interface ConfirmHandle {
  close: () => void
  update: (next: Partial<OpenConfirmOptions>) => void
  result: Promise<boolean>
}

export function openConfirm(options: OpenConfirmOptions): ConfirmHandle {
  const holder = document.createElement('div')
  document.body.appendChild(holder)
  const root = createRoot(holder)
  let current: OpenConfirmOptions = options
  let open = true
  let settle: (ok: boolean) => void = () => {}
  const result = new Promise<boolean>((resolve) => (settle = resolve))
  let outcome = false

  let mounted = false
  function dispose() {
    root.unmount()
    holder.remove()
  }
  function Instance() {
    useLayoutEffect(() => { mounted = true }, [])
    const { content, onOk, ...rest } = current
    return (
      <Confirm
        onExited={dispose}
        {...rest}
        open={open}
        onOk={() => {
          const r = onOk?.()
          if (isPromise(r)) return r.then(() => { if (open) outcome = true })
          outcome = true
          return r
        }}
        onClose={close}
      >
        {content}
      </Confirm>
    )
  }
  const render = () => root.render(<Instance />)
  function close() {
    if (!open) return
    open = false
    settle(outcome)
    if (mounted) render()
    else dispose()
  }
  render()
  return {
    close,
    update: (next) => {
      current = { ...current, ...next }
      if (open) render()
    },
    result,
  }
}
