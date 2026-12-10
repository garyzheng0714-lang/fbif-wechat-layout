import { X } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { Dialog, type DialogProps } from '../dialog/Dialog'
import { ScrollArea } from '../scrollArea/ScrollArea'

export interface ModalProps extends Omit<DialogProps, 'aria-labelledby'> {
  title?: ReactNode
  /** 右上角的关闭按钮，默认有。 */
  closable?: boolean
  /** 底栏。不给就是取消、确定两个按钮；给 null 不要底栏；给别的就整个换成它。 */
  footer?: ReactNode
  /** 点默认底栏的确定。 */
  onOk?: () => void
  okText?: ReactNode
  cancelText?: ReactNode
  /** 正文，超出时在里面滚，滚到中间时上下各显一条分隔线。 */
  children?: ReactNode
}

// 量到的弹窗身上写着最高到窗口高度减 120，再高就是正文在里面滚
const MAX_HEIGHT = 'calc(100vh - 120px)'

/**
 * 弹窗：标题、右上角关闭、能滚的正文、底栏，外壳是 Dialog（遮罩、动效、退出键、焦点这些都在那里）。
 * 取消、关闭按钮、退出键、点外面都调 onClose。
 */
export function Modal({
  title,
  closable = true,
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
        {closable && <Button variant="icon" className="lark-modal__close" icon={<X />} aria-label="关闭" onClick={onClose} />}
        <ScrollArea
          hideBar
          ref={setBody}
          className={cx('lark-modal__body', edges.top && 'lark-modal__body--top-overflow', edges.bottom && 'lark-modal__body--bottom-overflow')}
        >
          {children}
        </ScrollArea>
        {footer !== null && (
          <div className="lark-modal__footer">
            {footer ?? (
              // 样式表里默认底栏是倒着排的一行（row-reverse），所以确定写在前面、显示在右边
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

/** 正文上面、下面还有没露出来的内容：滚动、正文变高变矮、内容增减时都重算。 */
function useScrollEdges(node: HTMLElement | null) {
  const [edges, setEdges] = useState({ top: false, bottom: false })
  useEffect(() => {
    if (!node) return
    const update = () => {
      // 看的是滚动距离（上面、下面还有没有没露出来的），只有 scrollTop、clientHeight、scrollHeight 这一组能量，没有替代，照旧读
      const top = node.scrollTop > 0
      const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 1
      setEdges((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }))
    }
    // 正文自己和它的每个孩子变了尺寸都要重算；孩子换了就重新盯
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
