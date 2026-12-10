import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type Key, type ReactNode } from 'react'
import { cx } from '../../cx'

// 放得下时“更多”排在最后，飞书写的就是这个数
const indexKey = (_: unknown, index: number) => index
const LAST = 2147483647
// 收起的项和放得下时的“更多”都照样摆着，只是压成 0 高、点不到（飞书也是），这样随时量得到它们多宽。
// 容器是折行的：它们排在“更多”后面，被挤到第二行，0 高不占地方
const COLLAPSED: CSSProperties = { height: 0, overflowY: 'hidden', pointerEvents: 'none' }

export interface OverflowProps<T> {
  items: readonly T[]
  /** 每一项的唯一键，默认用下标。 */
  itemKey?: (item: T, index: number) => Key
  /** 第三个参数是这一项是不是被收起来了（收起的项还在页面上，只是看不见）。 */
  renderItem: (item: T, index: number, collapsed: boolean) => ReactNode
  /** 放不下时顶替后面几项的那一块（比如“更多”），参数是被收起来的项。不给就不收起，全部摆出来、放不下折行（下拉选择多选时那样）。 */
  renderRest?: (hidden: T[]) => ReactNode
  /** 固定只显示前几项，其余收进 renderRest，不再按宽度量（服务端渲染也摆得出收起的样子）。 */
  maxCount?: number
  /** 永远跟在最后一个显示的项后面的东西（比如面包屑的当前页）。 */
  suffix?: ReactNode
  /** 尾巴那一层另加的类名和样式。 */
  suffixClassName?: string
  suffixStyle?: CSSProperties
  /** 显示出来的项数变了时告诉外面。 */
  onVisibleChange?: (count: number) => void
  className?: string
  style?: CSSProperties
  /** 摆在最后、不参与收起的东西（比如页签下面那条线）。 */
  children?: ReactNode
}

/** 放一排东西，放不下时把后面的收进 renderRest。页签和面包屑都套着它。 */
export function Overflow<T>({
  items,
  itemKey = indexKey,
  renderItem,
  renderRest,
  maxCount,
  suffix,
  suffixClassName,
  suffixStyle,
  onVisibleChange,
  className,
  style,
  children,
}: OverflowProps<T>) {
  const rootRef = useRef<HTMLDivElement>(null)
  const restRef = useRef<HTMLDivElement>(null)
  const suffixRef = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<{ count: number; left?: number }>({ count: Infinity })
  // 没有“更多”可收的就不收起；给了 maxCount 就按它，不量
  const responsive = renderRest != null && maxCount === undefined
  const count = Math.min(maxCount ?? (responsive ? layout.count : Infinity), items.length)
  const collapsed = count < items.length

  const widths = useRef(new Map<Element, number>())
  const order = useRef<Element[]>([])
  const measure = () => {
    if (!rootRef.current) return
    const width = (el: Element | null) => (el ? (widths.current.get(el) ?? 0) : 0)
    const room = width(rootRef.current) - width(suffixRef.current)
    const sizes = order.current
    let next = sizes.length
    let used = sizes.reduce((sum, el) => sum + width(el), 0)
    if (used > room + 0.5) {
      next = 0
      used = width(restRef.current)
      while (next < sizes.length && used + width(sizes[next]) <= room + 0.5) used += width(sizes[next++])
    }
    const left = suffixRef.current ? used : undefined
    setLayout((p) => (p.count === next && p.left === left ? p : { count: next, left }))
  }
  const observer = useRef<ResizeObserver | null>(null)
  useLayoutEffect(() => {
    if (!responsive || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (widths.current.has(entry.target)) widths.current.set(entry.target, entry.borderBoxSize?.[0]?.inlineSize ?? entry.target.getBoundingClientRect().width)
      }
      measure()
    })
    observer.current = ro
    return () => {
      ro.disconnect()
      observer.current = null
      widths.current.clear()
    }
  }, [responsive])
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!responsive || !root) return
    const nodes = Array.from(root.children).filter((el) => el.classList.contains('lark-overflow__item'))
    order.current = nodes
    const tracked = new Set<Element>([root, ...nodes])
    if (restRef.current) tracked.add(restRef.current)
    if (suffixRef.current) tracked.add(suffixRef.current)
    for (const el of widths.current.keys()) {
      if (!tracked.has(el)) {
        observer.current?.unobserve(el)
        widths.current.delete(el)
      }
    }
    for (const el of tracked) {
      if (widths.current.has(el) && observer.current) continue
      widths.current.set(el, el.getBoundingClientRect().width)
      observer.current?.observe(el, { box: 'border-box' })
    }
    measure()
  })

  const reported = useRef<number>(undefined)
  useLayoutEffect(() => {
    if (reported.current === count) return
    reported.current = count
    onVisibleChange?.(count)
  })

  const renderedItems = useMemo(
    () =>
      items.map((item, i) => (
        <div key={itemKey(item, i)} className="lark-overflow__item" style={i < count ? { order: i } : { order: i, ...COLLAPSED }} aria-hidden={i < count ? undefined : true}>
          {renderItem(item, i, i >= count)}
        </div>
      )),
    [items, count, renderItem, itemKey],
  )

  return (
    <div ref={rootRef} className={cx('lark-overflow', className)} style={style}>
      {renderedItems}
      {renderRest && (
        // 收起时“更多”的 order 和最后一个显示的项一样，紧跟在它后面（飞书量到的就是这样：收起的项被挤到第二行）
        <div ref={restRef} className="lark-overflow__rest" style={collapsed ? { order: count - 1 } : { order: LAST, ...COLLAPSED }} aria-hidden={collapsed ? undefined : true}>
          {renderRest(items.slice(count))}
        </div>
      )}
      {suffix != null && (
        <div
          ref={suffixRef}
          className={cx('lark-overflow__suffix', suffixClassName)}
          // 会收起时尾巴按量出来的位置贴在最后一项后面；不收起时就是排在最后的普通一项
          style={responsive ? { order: 0, position: 'absolute', left: layout.left, ...suffixStyle } : { order: items.length, ...suffixStyle }}
        >
          {suffix}
        </div>
      )}
      {children}
    </div>
  )
}