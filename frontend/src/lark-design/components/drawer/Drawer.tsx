import { X } from 'lucide-react'
import { useId, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useJoinedRef } from '../../refs'
import { useOverlay } from '../../useOverlay'
import { Button } from '../button/Button'
import { Portal } from '../portal/Portal'
import { ScrollArea } from '../scrollArea/ScrollArea'
import { Slide, type SlideDirection } from '../slide/Slide'

export type DrawerPlacement = 'right' | 'left' | 'top' | 'bottom'

export interface DrawerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'children'> {
  open: boolean
  onClose?: () => void
  title?: ReactNode
  extra?: ReactNode
  footer?: ReactNode
  placement?: DrawerPlacement
  size?: number
  mask?: boolean
  maskClosable?: boolean
  closable?: boolean
  container?: HTMLElement
  inline?: boolean
  ref?: Ref<HTMLDivElement>
  children?: ReactNode
}

const SLIDE: Record<DrawerPlacement, SlideDirection> = { right: 'left', left: 'right', top: 'down', bottom: 'up' }
const PADDING: CSSProperties = { padding: 20 }

export function Drawer({
  open,
  onClose,
  title,
  extra,
  footer,
  placement = 'right',
  size = 480,
  mask = false,
  maskClosable = true,
  closable = true,
  container,
  inline,
  className,
  style,
  ref,
  children,
  ...rest
}: DrawerProps) {
  const [present, setPresent] = useState(open)
  if (open && !present) setPresent(true)
  const overlayRef = useOverlay(open, onClose, { trapFocus: mask })
  const mergedRef = useJoinedRef(overlayRef, ref)
  const titleId = useId()
  if (!present) return null

  const across = placement === 'left' || placement === 'right'
  return (
    <Portal container={container} inline={inline}>
      <div className={cx('lark-drawer__root', `lark-drawer-${placement}`, 'lark-drawer-open')}>
        {mask && <div className="lark-drawer__mask" onClick={maskClosable ? onClose : undefined} />}
        <Slide in={open} direction={SLIDE[placement]} distance={size} onExited={() => setPresent(false)}>
          <div
            {...rest}
            ref={mergedRef}
            role="dialog"
            aria-modal={mask || undefined}
            aria-labelledby={title != null ? titleId : undefined}
            tabIndex={-1}
            className={cx('lark-drawer__content__wrapper', className)}
            style={across ? { width: size, maxWidth: '100vw', ...style } : { height: size, maxHeight: '100dvh', ...style }}
          >
            <div className="lark-drawer__header" style={PADDING}>
              <div className="lark-drawer__header__content">
                <div className="lark-drawer__header__title" id={titleId}>
                  {title}
                </div>
                {closable && (
                  <div className="lark-drawer__close">
                    <Button variant="icon" icon={<X />} aria-label="关闭" onClick={onClose} />
                  </div>
                )}
              </div>
              <div className="lark-drawer__header__extra">{extra}</div>
            </div>
            <ScrollArea hideBar className="lark-drawer__content lark-drawer__content__nofooter lark-drawer__content__pd-md" style={PADDING}>
              {children}
            </ScrollArea>
            {footer != null && (
              <div className="lark-drawer__footer" style={PADDING}>
                {footer}
              </div>
            )}
          </div>
        </Slide>
      </div>
    </Portal>
  )
}
