import { computePosition, flip, platform, shift } from '@floating-ui/dom'
import { cloneElement, useCallback, useLayoutEffect, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react'
import { boxSize } from '../../boxSize'
import { useOverlay } from '../../useOverlay'
import { Menu, type MenuProps } from '../menu/Menu'
import { Portal } from '../portal/Portal'

type TriggerProps = {
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void
}

export interface ContextMenuProps {
  menu: MenuProps
  children: ReactElement<TriggerProps>
  disabled?: boolean
  onOpenChange?: (open: boolean) => void
}

const EDGE = 8

export function ContextMenu({ menu, children, disabled = false, onOpenChange }: ContextMenuProps) {
  const [point, setPoint] = useState<{ x: number; y: number; keyboard: boolean } | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null)
  const open = point !== null

  const close = useCallback(() => {
    setPoint(null)
    setPos(null)
    onOpenChange?.(false)
  }, [onOpenChange])
  const setPanel = useOverlay(open, close)
  const overlayRef = useCallback(
    (el: HTMLDivElement | null) => {
      setOverlay(el)
      setPanel(el)
    },
    [setPanel],
  )

  const openAt = (x: number, y: number, keyboard: boolean) => {
    setPos(null)
    setPoint({ x, y, keyboard })
    if (!open) onOpenChange?.(true)
  }

  const trigger = cloneElement(children, {
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      children.props.onContextMenu?.(e)
      if (disabled || e.defaultPrevented) return
      e.preventDefault()
      openAt(e.clientX, e.clientY, false)
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      children.props.onKeyDown?.(e)
      if (disabled || e.defaultPrevented) return
      if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
      e.preventDefault()
      const box = e.currentTarget.getBoundingClientRect()
      openAt(box.left, box.bottom, true)
    },
  })

  useLayoutEffect(() => {
    if (!overlay || !point) return
    const win = overlay.ownerDocument.defaultView!
    const anchor = { getBoundingClientRect: () => new win.DOMRect(point.x, point.y, 0, 0) }
    const root = overlay.ownerDocument.documentElement
    const boundary = { x: 0, y: 0, width: root.clientWidth || win.innerWidth, height: root.clientHeight || win.innerHeight }
    let alive = true
    void computePosition(anchor, overlay, {
      placement: 'bottom-start',
      strategy: 'fixed',
      platform: { ...platform, getDimensions: boxSize },
      middleware: [
        flip({ padding: EDGE, rootBoundary: boundary, fallbackPlacements: ['bottom-end', 'top-start', 'top-end'] }),
        shift({ padding: EDGE, rootBoundary: boundary, crossAxis: true }),
      ],
    }).then(({ x, y }) => {
      if (alive) setPos({ left: x, top: y })
    })
    return () => { alive = false }
  }, [overlay, point])

  useLayoutEffect(() => {
    if (!overlay || !point || point.keyboard) return
    overlay.querySelector<HTMLElement>('[role="menu"]')?.focus({ preventScroll: true })
  }, [overlay, point])

  return (
    <>
      {trigger}
      {open && (
        <Portal>
          <div
            className="lark-context-menu__wrap"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) close()
            }}
            onContextMenu={(e) => {
              if (e.target !== e.currentTarget) return
              e.preventDefault()
              openAt(e.clientX, e.clientY, false)
            }}
          >
            <div
              ref={overlayRef}
              tabIndex={-1}
              className="lark-context-menu__overlay"
              style={{ position: 'fixed', left: pos?.left ?? 0, top: pos?.top ?? 0, opacity: pos ? undefined : 0, outline: 'none' }}
            >
              <Menu
                {...menu}
                autoFocus={point.keyboard ? 'first' : undefined}
                onClick={(key, e) => {
                  menu.onClick?.(key, e)
                  close()
                }}
              />
            </div>
          </div>
        </Portal>
      )}
    </>
  )
}
