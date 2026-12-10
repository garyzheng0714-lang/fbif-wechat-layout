import { ChevronDown } from 'lucide-react'
import { memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { boxSize } from '../../boxSize'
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
  /** 选中时下面显示的内容。页签只当切换器用、内容放在外面时可以不写。 */
  children?: ReactNode
  disabled?: boolean
}

export interface TabsProps {
  items: TabItem[]
  activeKey?: string
  defaultActiveKey?: string
  onChange?: (key: string) => void
  /** 中号 14 号字，大号 16 号字。 */
  size?: 'md' | 'lg'
  /** 放不下时“更多”弹出的菜单怎么打开（默认鼠标移上去）、挂在哪，也可以从外面管开没开。 */
  more?: Pick<PopupControl, 'trigger' | 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'>
  /** 固定只显示前几个页签，其余收进“更多”，不再按宽度量。 */
  maxCount?: number
  className?: string
  style?: CSSProperties
}

type Ink = { width: number; left: number; top: number }

// 键盘走到“更多”时用的键，和页签的键分开（页签的键是字符串）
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
        tabIndex={hidden || item.disabled ? undefined : entry ? 0 : -1}
        onClick={() => { if (!active && !item.disabled) select(item.key) }}
      >
        {item.label}
      </div>
    </div>
  )
})

/**
 * 线条样式的页签：点一下切换，下面那条蓝线跟着滑过去；放不下的页签收进“更多”。
 * 键盘（WAI-ARIA 页签的做法）：Tab 进来落在选中的页签上，左右键换到上一个、下一个（跳过禁用的，到头绕回来），Home / End 到头尾，
 * 回车、空格选中焦点所在的页签；“更多”排在最后，在它上面按回车、空格、下键打开菜单。
 */
export function Tabs({ items, activeKey, defaultActiveKey, onChange, size = 'md', more, maxCount, className, style }: TabsProps) {
  const [active, setActive] = useControlled(activeKey, defaultActiveKey ?? items[0]?.key ?? '', onChange)
  // “更多”菜单开着时外面那层挂 --show，所以开没开要在这里记
  const [moreOpen, setMoreOpen] = useControlled(more?.open, more?.defaultOpen ?? false, more?.onOpenChange)
  // 显示出来几项：被收起的可能正好是选中的那项（要重新量下划线），键盘也只在显示出来的里面走
  const [visibleCount, setVisibleCount] = useState(items.length)
  const [ink, setInk] = useState<Ink>()
  const inkRef = useRef<HTMLDivElement>(null)
  const activeRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)
  const current = items.find((t) => t.key === active)
  const choose = (t: TabItem) => {
    if (!t.disabled && t.key !== active) setActive(t.key)
  }

  // 键盘：显示出来的页签加上“更多”，左右键走到哪个就选中哪个（“更多”只给焦点）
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
  // Tab 键进来时落在哪：选中的页签；它被收进了“更多”就是“更多”；都不是就是第一个能用的
  const entry = shown.some((t) => t.key === active && !t.disabled) ? active : collapsed && current ? MORE : shown.find((t) => !t.disabled)?.key

  const bindTab = nav.ref
  const renderTab = useCallback((item: TabItem, _: number, hidden: boolean) => (
    <TabButton item={item} active={item.key === active} entry={item.key === entry} hidden={hidden}
      bind={bindTab(item.key)} activeRef={activeRef} select={setActive} />
  ), [active, entry, bindTab, setActive])

  // 下划线的宽和位置是量出来写在元素上的（飞书也是），对准选中的页签；选中的被收进“更多”时对准“更多”。
  // 尺寸一律按排版算出来的取（boxSize、getBoundingClientRect），不读 offsetHeight、clientLeft 这类元素自报的数（有的浏览器报小）
  useLayoutEffect(() => {
    const target = activeRef.current ?? (current ? moreRef.current : null)
    const measure = () => {
      const line = inkRef.current
      // 下划线是绝对定位的，位置相对于它的定位容器（offsetParent 只用来找这个容器，不量尺寸）
      const box = line?.offsetParent
      if (!line || !box || !target) return setInk(undefined)
      const b = box.getBoundingClientRect()
      const t = target.getBoundingClientRect()
      const border = getComputedStyle(box)
      const next = {
        width: t.width,
        left: t.left - b.left - (parseFloat(border.borderLeftWidth) || 0),
        top: t.bottom - b.top - (parseFloat(border.borderTopWidth) || 0) - boxSize(line).height,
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
        <div className="lark-tabs__tab-bar-wrap" onKeyDown={nav.onKeyDown}>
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
                  className={cx('lark-tabs__tab-bar-more', moreOpen && 'lark-tabs__tab-bar-more--show', hidden.some((t) => t.key === active) && 'lark-tabs__tab-bar-more--selected')}
                >
                  <Dropdown
                    trigger={more?.trigger ?? 'hover'}
                    inline={more?.inline}
                    container={more?.container}
                    open={moreOpen}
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
