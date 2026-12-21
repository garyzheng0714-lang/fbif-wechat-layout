import { ChevronDown } from '../../icons'
import { memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { boxSize, shownScale } from '../../boxSize'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useListNav } from '../../useListNav'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Overflow } from '../overflow/Overflow'
import type { PopupControl } from '../popup/usePopup'

export interface TabItem {
  key: string
  label: ReactNode
  children?: ReactNode
  disabled?: boolean
}

export interface TabsProps {
  items: TabItem[]
  activeKey?: string
  defaultActiveKey?: string
  onChange?: (key: string) => void
  size?: 'md' | 'lg'
  more?: Pick<PopupControl, 'trigger' | 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'>
  maxCount?: number
  className?: string
  style?: CSSProperties
}

type Ink = { width: number; left: number; top: number }

const MORE: unique symbol = Symbol('更多')
const tabKey = (tab: TabItem) => tab.key

interface TabButtonProps {
  item: TabItem
  active: boolean
  entry: boolean
  hidden: boolean
  bind: (el: HTMLElement | null) => void
  activeRef: RefObject<HTMLDivElement | null>
  select: (key: string) => void
}

const TabButton = memo(function TabButton({ item, active, entry, hidden, bind, activeRef, select }: TabButtonProps) {
  const attach = useCallback((el: HTMLDivElement | null) => {
    if (hidden) return
    if (active) activeRef.current = el
    bind(el)
  }, [hidden, active, activeRef, bind])
  return (
    <div>
      <div
        ref={attach}
        className={cx('lark-tabs__tab', 'lark-tabs__tab--line', active && 'lark-tabs__tab--active', item.disabled && 'lark-tabs__tab--disabled')}
        style={{ marginRight: 28 }}
        role="tab"
        aria-selected={active}
        aria-disabled={item.disabled || undefined}
        tabIndex={hidden || item.disabled ? undefined : entry ? 0 : -1}
        onClick={() => { if (!active && !item.disabled) select(item.key) }}
      >
        {item.label}
      </div>
    </div>
  )
})

export function Tabs({ items, activeKey, defaultActiveKey, onChange, size = 'md', more, maxCount, className, style }: TabsProps) {
  const [active, setActive] = useControlled(activeKey, defaultActiveKey ?? items[0]?.key ?? '', onChange)
  const [moreOpen, setMoreOpen] = useControlled(more?.open, more?.defaultOpen ?? false, more?.onOpenChange)
  const [visibleCount, setVisibleCount] = useState(items.length)
  const [ink, setInk] = useState<Ink>()
  const inkRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const moreFocus = useRef<HTMLElement | null>(null)
  const current = items.find((t) => t.key === active)
  const choose = (t: TabItem) => {
    if (!t.disabled && t.key !== active) setActive(t.key)
  }

  const shown = items.slice(0, visibleCount)
  const collapsed = shown.length < items.length
  const nav = useListNav<string | typeof MORE>({
    items: [...shown.map((t) => ({ key: t.key, disabled: t.disabled })), ...(collapsed ? [{ key: MORE as typeof MORE }] : [])],
    orientation: 'horizontal',
    onMove: (key) => {
      const t = items.find((x) => x.key === key)
      if (t) choose(t)
    },
  })
  const entry = shown.some((t) => t.key === active && !t.disabled) ? active : collapsed && current ? MORE : shown.find((t) => !t.disabled)?.key
  const wasCollapsed = useRef(collapsed)
  useLayoutEffect(() => {
    const expanded = wasCollapsed.current && !collapsed
    wasCollapsed.current = collapsed
    if (!expanded) return
    if (moreOpen) setMoreOpen(false)
    const last = moreFocus.current
    moreFocus.current = null
    if (!last) return
    const doc = last.ownerDocument
    if (doc.activeElement !== last && doc.activeElement !== doc.body) return
    moreRef.current?.closest('[role="tablist"]')?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]')?.focus({ preventScroll: true })
  }, [collapsed, moreOpen, setMoreOpen])

  const bindTab = nav.ref
  const renderTab = useCallback((item: TabItem, _: number, hidden: boolean) => (
    <TabButton item={item} active={item.key === active} entry={item.key === entry} hidden={hidden}
      bind={bindTab(item.key)} activeRef={activeRef} select={setActive} />
  ), [active, entry, bindTab, setActive])

  useLayoutEffect(() => {
    const target = activeRef.current ?? (current ? moreRef.current : null)
    const measure = () => {
      const line = inkRef.current
      const box = line?.offsetParent
      if (!line || !box || !target) return setInk(undefined)
      const b = box.getBoundingClientRect()
      const t = target.getBoundingClientRect()
      const real = boxSize(box)
      const sx = shownScale(b.width, real.width)
      const sy = shownScale(b.height, real.height)
      const border = getComputedStyle(box)
      const next = {
        width: t.width / sx,
        left: (t.left - b.left) / sx - (parseFloat(border.borderLeftWidth) || 0),
        top: (t.bottom - b.top) / sy - (parseFloat(border.borderTopWidth) || 0) - boxSize(line).height,
      }
      setInk((p) => (p && p.width === next.width && p.left === next.left && p.top === next.top ? p : next))
    }
    measure()
    if (!target || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(target)
    return () => ro.disconnect()
  }, [active, current, visibleCount, items, maxCount, size, className, style, moreOpen])

  return (
    <div className={cx('lark-tabs', 'lark-tabs--type-line', `lark-tabs--size-${size}`, className)} style={style}>
      <div className="lark-tabs__tab-bar-holder lark-tabs__tab-bar-nav">
        <div className="lark-tabs__tab-bar-wrap" role="tablist" onKeyDown={nav.onKeyDown}>
          <Overflow
            items={items}
            itemKey={tabKey}
            maxCount={maxCount}
            onVisibleChange={setVisibleCount}
            renderItem={renderTab}
            renderRest={(hidden) => (
              <div className="lark-tabs__tab-bar__operation lark-tabs__tab-bar__operation--enable">
                <div
                  ref={moreRef}
                  onFocusCapture={(e) => { moreFocus.current = e.target }}
                  onBlurCapture={(e) => { if (e.relatedTarget || !e.currentTarget.closest('[inert]')) moreFocus.current = null }}
                  className={cx('lark-tabs__tab-bar-more', moreOpen && 'lark-tabs__tab-bar-more--show', hidden.some((t) => t.key === active) && 'lark-tabs__tab-bar-more--selected')}
                >
                  <Dropdown
                    trigger={more?.trigger ?? 'hover'}
                    inline={more?.inline}
                    container={more?.container}
                    open={moreOpen && hidden.length > 0}
                    onOpenChange={setMoreOpen}
                    menu={{
                      items: hidden.map((t) => ({ key: t.key, label: t.label, disabled: t.disabled })),
                      selectedKeys: [active],
                      onClick: setActive,
                    }}
                  >
                    <div className="lark-tabs__tab-bar-more-body" ref={nav.ref(MORE)} tabIndex={entry === MORE ? 0 : -1}>
                      <span>更多</span>
                      {iconNode(<ChevronDown />)}
                    </div>
                  </Dropdown>
                </div>
              </div>
            )}
          >
            <div ref={inkRef} className="lark-tabs__tab-bar-ink lark-tabs__tab-bar-ink-animated" style={ink} />
          </Overflow>
        </div>
        <div className="lark-tabs__tab-bar-holder-divider" />
      </div>
      <div className="lark-tabs__content">
        <div className="lark-tabs__pane">{current?.children}</div>
      </div>
    </div>
  )
}
