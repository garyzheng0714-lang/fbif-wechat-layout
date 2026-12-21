import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { useVirtual, spacerStyle } from '../../useVirtual'
import { cx } from '../../cx'
import { scrollIntoContainer, useListNav, usePopupListRef, type PopupListMemory } from '../../useListNav'
import { LIST_GLIDE, useGlide } from '../../useGlide'

const GLIDE = { ...LIST_GLIDE, tag: 'li' } as const

export interface MenuItem {
  key: string
  label: ReactNode
  disabled?: boolean
}

export interface MenuProps {
  items: MenuItem[]
  onClick?: (key: string, event: MouseEvent<HTMLElement>) => void
  selectedKeys?: string[]
  ellipsis?: boolean
  defaultActiveKey?: string
  autoFocus?: 'first' | 'last'
  className?: string
  style?: CSSProperties
}

export function Menu({
  items,
  onClick,
  selectedKeys,
  ellipsis = false,
  defaultActiveKey,
  autoFocus,
  className,
  style,
  popupMemory,
}: MenuProps & { popupMemory?: PopupListMemory }) {
  const [active, setActive] = useState(popupMemory?.top !== undefined ? popupMemory.active : defaultActiveKey)
  useLayoutEffect(() => {
    if (popupMemory) popupMemory.active = active
  }, [popupMemory, active])
  const listRef = useRef<HTMLUListElement>(null)
  const win = useVirtual(items.length, 32, { gap: 4, height: 360 })
  const glide = useGlide(GLIDE)
  const attach = win.ref
  const attachGlide = glide.ref
  const attachMenu = useCallback(
    (node: HTMLUListElement | null) => {
      listRef.current = node
      attach?.(node)
      attachGlide(node)
    },
    [attach, attachGlide],
  )
  const listNode = usePopupListRef(popupMemory, attachMenu)
  const indices = useMemo(() => new Map(items.map((item, i) => [item.key, i])), [items])
  const { enabled: virtualEnabled, reveal: virtualReveal } = win
  const revealItem = useCallback(
    (key: string) => {
      const idx = indices.get(key) ?? -1
      if (idx < 0) return
      if (virtualEnabled) {
        virtualReveal(idx)
        return
      }
      const box = listRef.current
      if (box) scrollIntoContainer(box, box.querySelectorAll<HTMLElement>('[role="menuitem"]')[idx] ?? null)
    },
    [indices, virtualEnabled, virtualReveal],
  )
  const nav = useListNav({ items, orientation: 'vertical', reveal: revealItem })
  const { focus } = nav
  const pointer = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    pointer.current = null
    if (autoFocus && win.ready) focus(autoFocus)
  }, [autoFocus, focus, win.ready])

  const pointerMoved = (e: MouseEvent) => {
    const { clientX: x, clientY: y } = e
    const last = pointer.current
    pointer.current = { x, y }
    if (e.type === 'mousemove' && (e.movementX || e.movementY)) return true
    return last !== null && (x !== last.x || y !== last.y)
  }
  const focusInside = () => !!listRef.current?.contains(document.activeElement)
  const tabKey = useMemo(() => {
    if (popupMemory) return undefined
    const enabled = items.filter((item) => !item.disabled)
    return (enabled.find((item) => item.key === active) ?? enabled.find((item) => selectedKeys?.includes(item.key)) ?? enabled[0])?.key
  }, [popupMemory, items, active, selectedKeys])
  return (
    <ul
      ref={listNode}
      className={cx('lark-menu-normal', 'lark-menu-normal-root', 'lark-menu-normal-vertical', className)}
      style={win.enabled ? { overflowAnchor: 'none', ...style } : style}
      role="menu"
      tabIndex={-1}
      onKeyDown={nav.onKeyDown}
      onMouseLeave={(e) => {
        if (autoFocus && !pointerMoved(e)) {
          e.stopPropagation()
          return
        }
        setActive(undefined)
        if (focusInside()) listRef.current?.focus({ preventScroll: true })
      }}
    >
      {glide.layer}
      {win.mapRows(
        (i) => {
          const item = items[i]
          const hover = (e: MouseEvent<HTMLLIElement>) => {
            if (autoFocus && (!pointerMoved(e) || active === item.key)) return
            setActive(item.key)
            if (focusInside()) (item.disabled ? listRef.current : e.currentTarget)?.focus({ preventScroll: true })
          }
          return (
            <li
              key={'item:' + item.key}
              data-lark-index={win.enabled ? i : undefined}
              aria-posinset={win.enabled ? i + 1 : undefined}
              aria-setsize={win.enabled ? items.length : undefined}
              ref={nav.ref(item.key)}
              className={cx(
                'lark-menu-normal-item',
                'lark-menu-normal-item--root-normal',
                'lark-menu-normal-item-only-child',
                active === item.key && !item.disabled && 'lark-menu-normal-item-active',
                selectedKeys?.includes(item.key) && 'lark-menu-normal-item-selected',
                item.disabled && 'lark-menu-normal-item-disabled',
              )}
              role="menuitem"
              aria-disabled={item.disabled}
              data-glide={active === item.key && !item.disabled ? 'hover' : undefined}
              tabIndex={item.disabled ? undefined : item.key === tabKey ? 0 : -1}
              onFocus={() => setActive(item.key)}
              onMouseEnter={hover}
              onMouseMove={autoFocus ? hover : undefined}
              onClick={(e) => {
                if (!item.disabled) onClick?.(item.key, e)
              }}
            >
              <div className={cx('lark-menu-normal-item-title-content', ellipsis && 'lark-menu-normal-item-title-content-text-overflow')}>{item.label}</div>
            </li>
          )
        },
        (height, from) => (
          <li key={`space:${from}`} role="presentation" aria-hidden="true" style={spacerStyle(height)} />
        ),
      )}
    </ul>
  )
}
