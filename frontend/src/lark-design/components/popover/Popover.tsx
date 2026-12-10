import type { ReactElement, ReactNode } from 'react'
import { usePopup, type PopupControl } from '../popup/usePopup'

export interface PopoverProps extends PopupControl {
  /** 标题，写在内容上面。 */
  title?: ReactNode
  /** 卡片里的内容。 */
  content: ReactNode
  /** 内边距：普通 12/16，宽松 20/24，无（内容自己管）。 */
  mode?: 'normal' | 'loose' | 'pure'
  /** 触发元素，只能是一个元素，要能接 ref 和鼠标事件。 */
  children: ReactElement
}

/**
 * 气泡卡片：贴着元素弹出一张白底卡片，默认朝上、带小箭头，鼠标能移进卡片里。
 * 打开时触发元素上挂 lark-popover-open。
 */
export function Popover({ title, content, mode = 'normal', children, trigger = 'hover', placement = 'top', ...control }: PopoverProps) {
  const popup = usePopup({ ...control, trigger, placement, prefix: 'lark-popover', motion: 'ud-tooltip-zoom', gap: 12, arrow: true, unmountOnExit: 'after-exit' })
  return popup.render(
    children,
    <div className="lark-popover-content" role="tooltip">
      {title != null && <div className="lark-popover__overlay-title">{title}</div>}
      <div className="lark-popover__overlay-content">{content}</div>
    </div>,
    {
      className: `lark-popover--mode-${mode}`,
      style: { maxWidth: 'min(420px, var(--lark-popup-max-width, calc(100vw - 16px)))' },
    },
  )
}
