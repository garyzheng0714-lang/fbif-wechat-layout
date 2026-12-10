import { cloneElement, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from 'react'
import { canUnmountLabel, type PopupListMemory } from '../../useListNav'
import { cx } from '../../cx'
import { Menu, type MenuProps } from '../menu/Menu'
import { usePopup, type PopupControl } from '../popup/usePopup'

export interface DropdownProps extends Omit<PopupControl, 'placement'> {
  /** 弹出来的菜单：有哪些项、点了怎么办。点完一项菜单自己关上。 */
  menu: MenuProps
  /** 往哪边弹，默认朝下、左边对齐。 */
  placement?: 'bottomLeft' | 'bottomCenter' | 'bottomRight' | 'topLeft' | 'topCenter' | 'topRight'
  /** 触发元素，只能是一个元素，要能接 ref、鼠标和键盘事件，并且拿得到焦点（按钮就行）。 */
  children: ReactElement<{ onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void }>
}

// 触发元素上按哪个键打开菜单、焦点给哪一项（WAI-ARIA 菜单按钮的做法）
const OPEN_KEYS: Record<string, 'first' | 'last'> = { Enter: 'first', ' ': 'first', ArrowDown: 'first', ArrowUp: 'last' }
// 下拉菜单最高 360，超出在菜单内滚动；屏幕剩余空间更小时按 --lark-popup-max-height 收窄
const DEFAULT_MENU_HEIGHT = 360

/**
 * 下拉菜单：鼠标移到（或点）触发元素上，贴着它弹出一个菜单。打开时触发元素上挂 lark-dropdown-open。
 * 键盘：触发元素上按回车、空格、下键打开并把焦点给第一项（上键给最后一项），菜单里上下键走、回车空格选，
 * 选完或按退出键关上、焦点回到触发元素；按 Tab 关上菜单，焦点从触发元素接着往后走。
 */
export function Dropdown({ menu, children, trigger = 'hover', placement = 'bottomLeft', ...control }: DropdownProps) {
  const release = useMemo(() => menu.items.every((item) => canUnmountLabel(item.label)), [menu.items])
  const memory = useRef<PopupListMemory>({})
  const popup = usePopup({ ...control, trigger, placement, prefix: 'lark-dropdown', motion: 'ud-slide-up', gap: 4, unmountOnExit: release && 'after-exit' })
  // 用键盘打开时焦点进菜单的哪一头；菜单关上就清掉，下次用鼠标打开不抢焦点
  const [focusTo, setFocusTo] = useState<'first' | 'last'>()
  if (!popup.open && focusTo) setFocusTo(undefined)

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    children.props.onKeyDown?.(e)
    const to = OPEN_KEYS[e.key]
    if (!to || e.defaultPrevented || control.disabled) return
    // 拦下按钮自己的点击（回车、空格会点到它），免得刚打开又被点击关上
    e.preventDefault()
    setFocusTo(to)
    popup.setOpen(true)
  }

  return popup.render(
    cloneElement(children, { onKeyDown }),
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
