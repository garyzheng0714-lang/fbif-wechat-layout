import { useRef, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useOverlay } from '../../useOverlay'
import { transitionClass, useTransition, type TransitionTimeout } from '../../useTransition'
import { Portal } from '../portal/Portal'

export interface DialogProps {
  open: boolean
  onExited?: () => void
  onClose?: () => void
  size?: 'sm' | 'md' | 'lg' | 'xl'
  width?: number | string
  centered?: boolean
  mask?: boolean
  maskClosable?: boolean
  container?: HTMLElement
  inline?: boolean
  className?: string
  style?: CSSProperties
  'aria-labelledby'?: string
  children?: ReactNode
}

const TIMEOUT: TransitionTimeout = { appear: 400, enter: 400, exit: 300 }

export function Dialog({
  open,
  onClose,
  onExited,
  size = 'md',
  width,
  centered = true,
  mask = true,
  maskClosable = true,
  container,
  inline,
  className,
  style,
  'aria-labelledby': labelledBy,
  children,
}: DialogProps) {
  const phase = useTransition(open, TIMEOUT, onExited)
  const wrapRef = useOverlay(open, onClose, { trapFocus: true })
  const downOnWrap = useRef(false)
  if (phase === 'exited') return null

  return (
    <Portal container={container} inline={inline}>
      <div className="lark-dialog__root">
        {mask && <div className={cx('lark-dialog__mask', transitionClass('lark-dialog__mask-animation', phase))} />}
        <div>
          <div
            className={cx('lark-dialog__wrap', centered && 'lark-dialog--centered', transitionClass('lark-dialog__content-animation', phase))}
            onMouseDown={(e) => (downOnWrap.current = e.target === e.currentTarget)}
            onClick={(e) => {
              if (maskClosable && downOnWrap.current && e.target === e.currentTarget) onClose?.()
              downOnWrap.current = false
            }}
          >
            <div
              ref={wrapRef}
              tabIndex={-1}
              role="dialog"
              aria-modal
              aria-labelledby={labelledBy}
              className={cx('lark-dialog__content', `lark-dialog__content-${size}`, className)}
              style={width != null ? { width, ...style } : style}
            >
              {children}
            </div>
          </div>
        </div>
      </div>
    </Portal>
  )
}
