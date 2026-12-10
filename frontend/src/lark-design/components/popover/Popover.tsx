import type { ReactElement, ReactNode } from 'react'
import { usePopup, type PopupControl } from '../popup/usePopup'

export interface PopoverProps extends PopupControl {
  title?: ReactNode
  content: ReactNode
  mode?: 'normal' | 'loose' | 'pure'
  children: ReactElement
}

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
