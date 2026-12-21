import { Close } from '../../icons'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { Dialog, type DialogProps } from '../dialog/Dialog'
import { ScrollArea } from '../scrollArea/ScrollArea'

export interface ModalProps extends Omit<DialogProps, 'aria-labelledby'> {
  title?: ReactNode
  closable?: boolean
  extra?: ReactNode
  footer?: ReactNode
  onOk?: () => void
  okText?: ReactNode
  cancelText?: ReactNode
  children?: ReactNode
}

const MAX_HEIGHT = 'calc(100vh - 120px)'

export function Modal({
  title,
  closable = true,
  extra,
  footer,
  onOk,
  okText = '确定',
  cancelText = '取消',
  onClose,
  className,
  style,
  children,
  ...dialog
}: ModalProps) {
  const titleId = useId()
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(body)

  return (
    <Dialog
      {...dialog}
      onClose={onClose}
      aria-labelledby={title != null ? titleId : undefined}
      className={cx('lark-modal', className)}
      style={{ maxHeight: MAX_HEIGHT, ...style }}
    >
      <div className={cx('lark-modal__content', closable && 'lark-modal-closable')}>
        {title != null && (
          <div className="lark-modal__header">
            <div className="lark-modal__title" id={titleId}>
              <div className="lark-modal__titleContent">{title}</div>
            </div>
          </div>
        )}
        {closable && <Button variant="icon" className="lark-modal__close" icon={<Close />} aria-label="关闭" onClick={onClose} />}
        <ScrollArea
          hideBar
          ref={setBody}
          className={cx('lark-modal__body', edges.top && 'lark-modal__body--top-overflow', edges.bottom && 'lark-modal__body--bottom-overflow')}
        >
          {children}
        </ScrollArea>
        {footer !== null && (
          <div className="lark-modal__footer">
            {extra != null && <div className="lark-modal__footer__extraAction">{extra}</div>}
            {footer ?? (
              <div className="lark-modal__footer__btns">
                <Button variant="filled" onClick={onOk}>
                  {okText}
                </Button>
                <Button onClick={onClose}>{cancelText}</Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}

function useScrollEdges(node: HTMLElement | null) {
  const [edges, setEdges] = useState({ top: false, bottom: false })
  useEffect(() => {
    if (!node) {
      setEdges((prev) => (prev.top || prev.bottom ? { top: false, bottom: false } : prev))
      return
    }
    const update = () => {
      const top = node.scrollTop > 0
      const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 1
      setEdges((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }))
    }
    const resize = new ResizeObserver(update)
    resize.observe(node)
    for (const child of node.children) resize.observe(child)
    const mutation = new MutationObserver(records => {
      for (const record of records) {
        if (record.target !== node || record.type !== 'childList') continue
        for (const child of record.removedNodes) if (child instanceof Element) resize.unobserve(child)
        for (const child of record.addedNodes) if (child instanceof Element) resize.observe(child)
      }
      update()
    })
    update()
    mutation.observe(node, { childList: true, subtree: true, characterData: true })
    node.addEventListener('scroll', update, { passive: true })
    return () => {
      resize.disconnect()
      mutation.disconnect()
      node.removeEventListener('scroll', update)
    }
  }, [node])
  return edges
}
