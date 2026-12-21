import { Close } from '../../icons'
import { useId, useState, type HTMLAttributes, type ReactNode, type Ref } from 'react'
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
  docked?: boolean
  ref?: Ref<HTMLElement>
  children?: ReactNode
}

const SLIDE: Record<DrawerPlacement, SlideDirection> = { right: 'left', left: 'right', top: 'down', bottom: 'up' }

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
  docked = false,
  className,
  style,
  ref,
  children,
  ...rest
}: DrawerProps) {
  const overlayOpen = !docked && open
  const [present, setPresent] = useState(overlayOpen)
  if (overlayOpen && !present) setPresent(true)
  if (docked && present) setPresent(false)
  const overlayRef = useOverlay(overlayOpen, onClose, { trapFocus: mask || 'covered' })
  const mergedRef = useJoinedRef(overlayRef, ref)
  const titleId = useId()
  const across = placement === 'left' || placement === 'right'
  const hasHeading = title != null || extra != null
  const hasHeader = hasHeading || closable
  const panel = (
    <>
      {hasHeader && (
        <div className={cx('lark-drawer__header', !hasHeading && 'lark-drawer__header--bare')}>
          <div className="lark-drawer__header__content">
            {hasHeading && (
              <div className="lark-drawer__header__title" id={titleId}>
                {title}
              </div>
            )}
            {closable && (
              <div className="lark-drawer__close">
                <Button variant="icon" icon={<Close />} aria-label={docked ? '收起' : '关闭'} onClick={onClose} />
              </div>
            )}
          </div>
          {hasHeading && <div className="lark-drawer__header__extra">{extra}</div>}
        </div>
      )}
      <ScrollArea className={cx('lark-drawer__content', footer == null && 'lark-drawer__content__nofooter', 'lark-drawer__content__pd-md')}>
        {children}
      </ScrollArea>
      {footer != null && (
        <div className="lark-drawer__footer">
          {footer}
        </div>
      )}
    </>
  )

  if (docked) {
    if (!open) return null
    return (
      <aside
        {...rest}
        ref={ref}
        aria-labelledby={title != null && rest['aria-label'] == null ? titleId : undefined}
        className={cx('lark-drawer__content__wrapper', 'lark-drawer--docked', `lark-drawer--docked-${placement}`, className)}
        style={across ? { width: size, ...style } : { height: size, ...style }}
      >
        {panel}
      </aside>
    )
  }

  if (!present) return null

  return (
    <Portal container={container} inline={inline}>
      <div className={cx('lark-drawer__root', `lark-drawer-${placement}`, 'lark-drawer-open')}>
        {mask && open && <div className="lark-drawer__mask" onClick={maskClosable ? onClose : undefined} />}
        <Slide in={open} direction={SLIDE[placement]} distance={size} onExited={() => setPresent(false)}>
          <div
            {...rest}
            ref={mergedRef}
            role="dialog"
            aria-modal={mask || undefined}
            aria-labelledby={title != null ? titleId : undefined}
            tabIndex={-1}
            className={cx('lark-drawer__content__wrapper', className)}
            style={across ? { width: size, ...style } : { height: size, maxHeight: '100dvh', ...style }}
          >
            {panel}
          </div>
        </Slide>
      </div>
    </Portal>
  )
}
