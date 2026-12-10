import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'
import { useVirtual, spacerStyle } from '../../useVirtual'
import { cx } from '../../cx'
import { scrollIntoContainer, useListNav, usePopupListRef, type PopupListMemory } from '../../useListNav'
import { LIST_GLIDE, useGlide } from '../../useGlide'

// 亮着的那项的灰底：整列共用一块，换项时滑过去（src/useGlide.tsx，老组件库的做法）
const GLIDE = { ...LIST_GLIDE, tag: 'li' } as const

export interface MenuItem {
  key: string
  label: ReactNode
  /** 写了就带上 aria-disabled（写 false 也带，飞书一样）。 */
  disabled?: boolean
}

export interface MenuProps {
  items: MenuItem[]
  /** 点了哪一项（键盘上回车、空格也算点）。不能点的项不触发。 */
  onClick?: (key: string, event: MouseEvent<HTMLElement>) => void
  /** 选中的项，文字变蓝。 */
  selectedKeys?: string[]
  /** 每项文字一行放不下时用省略号。 */
  ellipsis?: boolean
  /** 一打开就高亮的项（鼠标移上去的那种高亮），之后跟着鼠标和键盘走。 */
  defaultActiveKey?: string
  /** 挂上或这个值变了时，把焦点给第一项或最后一项（能点的）。下拉菜单用键盘打开时用。 */
  autoFocus?: 'first' | 'last'
  className?: string
  style?: CSSProperties
}

/**
 * 竖排的菜单：白底卡片里一列可以点的项，鼠标移到哪项哪项变灰（灰底换项时滑过去）。下拉菜单里放的就是它。
 * 键盘：上下键走、Home / End 到头尾、回车和空格点、跳过不能点的；高亮的那项和焦点是同一项（飞书样式表里 -active 和 :focus 是同一个样子）。
 */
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
  const win = useVirtual(items.length, 32, { gap: 2, height: 360 })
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
  useEffect(() => {
    if (autoFocus && win.ready) focus(autoFocus)
  }, [autoFocus, focus, win.ready])

  // 焦点在菜单里时，鼠标移到哪项焦点就跟到哪项、移出去就交给菜单本身，免得鼠标和焦点各亮一项；焦点不在菜单里时不抢
  const focusInside = () => !!listRef.current?.contains(document.activeElement)
  return (
    <ul
      ref={listNode}
      className={cx('lark-menu-normal', 'lark-menu-normal-root', 'lark-menu-normal-vertical', className)}
      style={win.enabled ? { overflowAnchor: 'none', ...style } : style}
      role="menu"
      tabIndex={-1}
      onKeyDown={nav.onKeyDown}
      onMouseLeave={() => {
        setActive(undefined)
        if (focusInside()) listRef.current?.focus({ preventScroll: true })
      }}
    >
      {glide.layer}
      {win.mapRows(
        (i) => {
          const item = items[i]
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
              // 不能点的项拿不到焦点，点它也不会亮
              tabIndex={item.disabled ? undefined : -1}
              onFocus={() => setActive(item.key)}
              onMouseEnter={(e) => {
                setActive(item.key)
                if (focusInside()) (item.disabled ? listRef.current : e.currentTarget)?.focus({ preventScroll: true })
              }}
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
