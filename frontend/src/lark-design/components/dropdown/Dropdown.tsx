import { cloneElement, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { canUnmountLabel, type PopupListMemory } from '../../useListNav'
import { cx } from '../../cx'
import { Menu, type MenuProps } from '../menu/Menu'
import { usePopup, type PopupControl } from '../popup/usePopup'

export interface DropdownProps extends Omit<PopupControl, 'placement'> {
  menu: MenuProps
  placement?: 'bottomLeft' | 'bottomCenter' | 'bottomRight' | 'topLeft' | 'topCenter' | 'topRight'
  children: ReactElement<{ onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void; 'aria-haspopup'?: 'menu' }>
}

const OPEN_KEYS: Record<string, 'first' | 'last'> = { Enter: 'first', ' ': 'first', ArrowDown: 'first', ArrowUp: 'last' }
const DEFAULT_MENU_HEIGHT = 360

export function Dropdown({ menu, children, trigger = 'hover', placement = 'bottomLeft', ...control }: DropdownProps) {
  const release = useMemo(() => menu.items.every((item) => canUnmountLabel(item.label)), [menu.items])
  const memory = useRef<PopupListMemory>({})
  const popup = usePopup({ ...control, trigger, placement, prefix: 'lark-dropdown', motion: 'ud-slide-up', gap: 4, unmountOnExit: release && 'after-exit' })
  const [focusTo, setFocusTo] = useState<'first' | 'last'>()
  if (!popup.open && focusTo) setFocusTo(undefined)

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    children.props.onKeyDown?.(e)
    const to = OPEN_KEYS[e.key]
    if (!to || e.defaultPrevented || control.disabled) return
    e.preventDefault()
    setFocusTo(to)
    popup.setOpen(true)
  }

  return popup.render(
    cloneElement(children, { onKeyDown, 'aria-haspopup': 'menu' }),
    <Menu
      {...menu}
      popupMemory={memory.current}
      style={{
        maxHeight: `min(${DEFAULT_MENU_HEIGHT}px, var(--lark-popup-max-height, ${DEFAULT_MENU_HEIGHT}px))`,
        overflowX: 'hidden',
        overflowY: 'auto',
        ...menu.style,
      }}
      autoFocus={focusTo}
      className={cx('lark-dropdown__overlay', menu.className)}
      onClick={(key, e) => {
        menu.onClick?.(key, e)
        popup.setOpen(false)
      }}
    />,
    {
      style: { maxWidth: 'min(420px, var(--lark-popup-max-width, calc(100vw - 16px)))' },
      onKeyDown: (e) => {
        if (e.key === 'Tab') popup.setOpen(false)
      },
    },
  )
}
