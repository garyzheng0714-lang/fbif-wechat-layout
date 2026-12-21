import { useCallback, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type Key, type ReactNode, type Ref } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { useJoinedRef } from '../../refs'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'

const indexKey = (_: unknown, index: number) => index
const LAST = 2147483647
const COLLAPSED: CSSProperties = { height: 0, overflowY: 'hidden', pointerEvents: 'none' }

export interface OverflowProps<T> extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  items: readonly T[]
  itemKey?: (item: T, index: number) => Key
  renderItem: (item: T, index: number, collapsed: boolean) => ReactNode
  renderRest?: (hidden: T[]) => ReactNode
  maxCount?: number
  suffix?: ReactNode
  suffixClassName?: string
  suffixStyle?: CSSProperties
  onVisibleChange?: (count: number) => void
  children?: ReactNode
  ref?: Ref<HTMLDivElement>
}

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
  ref,
  ...rest
}: OverflowProps<T>) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const restRef = useRef<HTMLDivElement>(null)
  const suffixRef = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<{ count: number; left?: number }>({ count: Infinity })
  const responsive = renderRest != null && maxCount === undefined
  const count = Math.min(maxCount ?? (responsive ? layout.count : Infinity), items.length)
  const collapsed = count < items.length
  const hasSuffix = suffix != null

  const setRoot = useJoinedRef(rootRef, ref)

  const widths = useRef(new Map<Element, number>())
  const order = useRef<Element[]>([])
  const measure = useCallback(() => {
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
  }, [])

  const observer = useRef<ResizeObserver | null>(null)
  useIsomorphicLayoutEffect(() => {
    if (!responsive || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (widths.current.has(entry.target)) widths.current.set(entry.target, entry.borderBoxSize?.[0]?.inlineSize ?? boxSize(entry.target).width)
      }
      measure()
    })
    observer.current = ro
    return () => {
      ro.disconnect()
      observer.current = null
      widths.current.clear()
    }
  }, [responsive, measure])

  useIsomorphicLayoutEffect(() => {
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
      widths.current.set(el, boxSize(el).width)
      observer.current?.observe(el, { box: 'border-box' })
    }
    measure()
  }, [responsive, items, maxCount, hasSuffix, measure])

  const reported = useRef<number>(undefined)
  useIsomorphicLayoutEffect(() => {
    if (reported.current === count) return
    reported.current = count
    onVisibleChange?.(count)
  }, [count, onVisibleChange])

  const renderedItems = useMemo(
    () =>
      items.map((item, i) => (
        <div key={itemKey(item, i)} className="lark-overflow__item" style={i < count ? { order: i } : { order: i, ...COLLAPSED }} aria-hidden={i < count ? undefined : true} inert={i >= count}>
          {renderItem(item, i, i >= count)}
        </div>
      )),
    [items, count, renderItem, itemKey],
  )

  return (
    <div {...rest} ref={setRoot} className={cx('lark-overflow', className)} style={style}>
      {renderedItems}
      {renderRest && (
        <div ref={restRef} className="lark-overflow__rest" style={collapsed ? { order: count - 1 } : { order: LAST, ...COLLAPSED }} aria-hidden={collapsed ? undefined : true} inert={!collapsed}>
          {renderRest(items.slice(count))}
        </div>
      )}
      {suffix != null && (
        <div
          ref={suffixRef}
          className={cx('lark-overflow__suffix', suffixClassName)}
          style={responsive ? { order: 0, position: 'absolute', left: layout.left, ...suffixStyle } : { order: items.length, ...suffixStyle }}
        >
          {suffix}
        </div>
      )}
      {children}
    </div>
  )
}
