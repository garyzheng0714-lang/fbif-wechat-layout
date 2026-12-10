import type { ReactElement, ReactNode } from 'react'
import { usePopup, type PopupControl } from '../popup/usePopup'

export interface TooltipProps extends PopupControl {
  title: ReactNode
  children: ReactElement
}

export function Tooltip({ title, children, trigger = ['hover', 'focus'], placement = 'top', ...control }: TooltipProps) {
  const popup = usePopup({ ...control, trigger, placement, prefix: 'lark-tooltip', motion: 'ud-tooltip-zoom', gap: 12, arrow: true, unmountOnExit: 'after-exit', hint: true })
  return popup.render(
    children,
    <div className="lark-tooltip-content" role="tooltip">
      {title}
    </div>,
    { className: 'lark-tooltip-no-entry' },
  )
}
