import { cloneElement, useCallback, useLayoutEffect, useState, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react'
import { boxSize } from '../../boxSize'
import { useOverlay } from '../../useOverlay'
import { Menu, type MenuProps } from '../menu/Menu'
import { Portal } from '../portal/Portal'

// 结构照飞书样式表的选择器推（量过的后台页面里没找到实例）：
// body 末尾的 div.ud__portal > div.ud__context-menu__wrap（铺满整屏、接住点外面的那一下）
//   > div.ud__context-menu__overlay（位置写在元素上）> 菜单（ud__menu-normal）。
// 样式表里还有一层 ud__context-menu__mask（半透明黑、层级 1060 比菜单那层 1000 还高，盖上去菜单就点不着了），不做。

type TriggerProps = {
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void
}

export interface ContextMenuProps {
  /** 弹出来的菜单：有哪些项、点了怎么办。点完一项菜单自己关上。 */
  menu: MenuProps
  /** 在哪个元素上点右键，只能是一个元素，要能接 onContextMenu。 */
  children: ReactElement<TriggerProps>
  /** 不让弹，右键走浏览器自己的菜单。 */
  disabled?: boolean
  /** 打开、关上时调。 */
  onOpenChange?: (open: boolean) => void
}

// 离窗口边至少留 8，放不下时往鼠标左边、上边翻
const EDGE = 8

/**
 * 右键菜单：在元素上点右键，鼠标在哪菜单就从哪弹出（放不下时往左、往上翻，不出窗口）。
 * 点外面、按退出键、点了一项都会关上，关上后焦点回到原来的地方。
 * 键盘：焦点在元素上时按菜单键或 Shift+F10 打开（贴着元素左下角），菜单里上下键走、回车选。
 */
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

  // 挂上以后量菜单多大，放不下就翻到鼠标另一边，再不行贴着窗口边
  useLayoutEffect(() => {
    if (!overlay || !point) return
    const { width, height } = boxSize(overlay)
    const vw = document.documentElement.clientWidth || window.innerWidth
    const vh = document.documentElement.clientHeight || window.innerHeight
    let left = point.x
    let top = point.y
    if (left + width > vw - EDGE) left = point.x - width >= EDGE ? point.x - width : Math.max(EDGE, vw - EDGE - width)
    if (top + height > vh - EDGE) top = point.y - height >= EDGE ? point.y - height : Math.max(EDGE, vh - EDGE - height)
    setPos((prev) => (prev && prev.left === left && prev.top === top ? prev : { left, top }))
  }, [overlay, point])

  // 用鼠标打开时焦点给菜单本身（上下键马上能用），用键盘打开时给第一项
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
            // 在外面再点右键：换到新位置弹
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
              // 量好之前先放在窗口左上角、透明：放在鼠标处量，靠右边时会被挤窄，量出来的宽度就不对。
              // 用透明不用 visibility:hidden，藏起来的元素拿不到焦点，菜单就收不到上下键
              style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, opacity: pos ? undefined : 0, outline: 'none' }}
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
