import { cloneElement, useMemo, useRef, type ComponentPropsWithRef, type ReactElement, type ReactNode } from 'react'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'
import { scrollIntoContainer } from '../../useListNav'
import { spacerStyle, useVirtual } from '../../useVirtual'
import { useJoinedRef } from '../../refs'

interface VirtualRowsProps<T> extends Omit<ComponentPropsWithRef<'div'>, 'children'> {
  items: readonly T[]
  rowKeys?: readonly string[]
  estimate?: number
  viewport?: number
  gap?: number
  activeIndex?: number
  retain?: (item: T) => boolean
  leading?: ReactNode
  empty?: ReactNode
  children: (item: T, index: number) => ReactElement<{ 'data-lark-index'?: number }>
}

export function VirtualRows<T>({
  items,
  rowKeys,
  estimate = 32,
  viewport,
  gap = 0,
  activeIndex = -1,
  retain,
  leading,
  empty,
  ref,
  children,
  ...rest
}: VirtualRowsProps<T>) {
  const host = useRef<HTMLDivElement>(null)
  const win = useVirtual(items.length, estimate, { height: viewport, keys: rowKeys, margins: true, gap })
  const tracked = useJoinedRef<HTMLDivElement>(host, win.ref)
  const attach = useJoinedRef(tracked, ref)
  const positions = useMemo(() => {
    if (!retain) return null
    const map = new Map<string | number, number>()
    for (let i = 0; i < items.length; i++) map.set(rowKeys ? rowKeys[i] : i, i)
    return map
  }, [retain, items, rowKeys])
  const retained = useRef(new Set<string | number>())
  const keep: number[] = []
  if (activeIndex >= 0) keep.push(activeIndex)
  if (win.enabled && positions) {
    for (const key of retained.current) {
      const idx = positions.get(key)
      if (idx !== undefined) keep.push(idx)
    }
  }
  const mounted: number[] = []
  const content = !items.length
    ? empty
    : win.mapRows(
        (i) => {
          mounted.push(i)
          const row = children(items[i], i)
          return win.enabled ? cloneElement(row, { 'data-lark-index': i }) : row
        },
        (height, i) => <div key={'space:' + i} aria-hidden="true" style={spacerStyle(Math.max(0, height - gap))} />,
        keep,
      )
  useIsomorphicLayoutEffect(() => {
    if (!retain || !positions) {
      retained.current.clear()
      return
    }
    for (const key of retained.current) if (!positions.has(key)) retained.current.delete(key)
    for (const i of mounted) {
      const item = items[i]
      if (item !== undefined && retain(item)) retained.current.add(rowKeys ? rowKeys[i] : i)
    }
  }, [items, rowKeys, retain, positions, win.start, win.end])
  useIsomorphicLayoutEffect(() => {
    if (activeIndex < 0 || !host.current) return
    if (win.enabled) win.reveal(activeIndex)
    else scrollIntoContainer(host.current, host.current.children[activeIndex] as HTMLElement | null)
  }, [activeIndex, win.enabled, win.reveal])
  return (
    <div {...rest} ref={attach} style={win.enabled ? { overflowAnchor: 'none', ...rest.style } : rest.style}>
      {leading}
      {content}
    </div>
  )
}
