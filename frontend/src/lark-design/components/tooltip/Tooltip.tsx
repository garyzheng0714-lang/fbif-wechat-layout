import type { ReactElement, ReactNode } from 'react'
import { usePopup, type PopupControl } from '../popup/usePopup'

export interface TooltipProps extends PopupControl {
  /** 提示的文字。 */
  title: ReactNode
  /** 触发元素，只能是一个元素（按钮、图标这类），要能接 ref 和鼠标事件。 */
  children: ReactElement
}

/**
 * 文字提示：鼠标移到元素上，贴着它弹出一小块深色的说明，默认朝上、带小箭头，鼠标移不进去。
 * 打开时触发元素上挂 lark-tooltip-open。
 */
export function Tooltip({ title, children, trigger = 'hover', placement = 'top', ...control }: TooltipProps) {
  const popup = usePopup({ ...control, trigger, placement, prefix: 'lark-tooltip', motion: 'ud-tooltip-zoom', gap: 12, arrow: true, unmountOnExit: 'after-exit' })
  return popup.render(
    children,
    <div className="lark-tooltip-content" role="tooltip">
      {title}
    </div>,
    { className: 'lark-tooltip-no-entry' },
  )
}
