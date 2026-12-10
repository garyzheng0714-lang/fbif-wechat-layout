import { Fragment, isValidElement, useCallback, useRef, type KeyboardEvent, type ReactNode } from 'react'

export interface NavItem<K> {
  key: K
  disabled?: boolean
}

export type NavMove = 'next' | 'prev' | 'first' | 'last'

export function moveKey<K>(items: readonly NavItem<K>[], current: K | undefined, move: NavMove): K | undefined {
  const n = items.length
  const at = items.findIndex((x) => x.key === current)
  const start = move === 'first' || (move === 'next' && at < 0) ? -1 : move === 'last' || (move === 'prev' && at < 0) ? n : at
  const step = move === 'next' || move === 'first' ? 1 : -1
  const wrap = move === 'next' || move === 'prev'
  for (let i = 1; i <= n; i++) {
    const j = wrap ? (((start + step * i) % n) + n) % n : start + step * i
    if (j < 0 || j >= n) return undefined
    if (!items[j].disabled) return items[j].key
  }
  return undefined
}

const MOVES: Record<'vertical' | 'horizontal', Record<string, NavMove>> = {
  vertical: { ArrowDown: 'next', ArrowUp: 'prev', Home: 'first', End: 'last' },
  horizontal: { ArrowRight: 'next', ArrowLeft: 'prev', Home: 'first', End: 'last' },
}

export interface ListNavOptions<K> {
  items: readonly NavItem<K>[]
  orientation: 'vertical' | 'horizontal'
  reveal?: (key: K) => void
  onMove?: (key: K) => void
}

export interface ListNav<K> {
  ref: (key: K) => (el: HTMLElement | null) => void
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void
  focus: (to: 'first' | 'last') => void
  focusKey: (key: K) => void
}

export function useListNav<K>({ items, orientation, onMove, reveal }: ListNavOptions<K>): ListNav<K> {
  const nodes = useRef(new Map<K, HTMLElement>())
  const owners = useRef(new WeakMap<Element, K>())
  const pendingFocus = useRef<K | undefined>(undefined)
  const refs = useRef(new Map<K, (el: HTMLElement | null) => void>())
  const latest = useRef({ items, orientation, onMove, reveal })
  latest.current = { items, orientation, onMove, reveal }

  const ref = useCallback((key: K) => {
    let r = refs.current.get(key)
    if (!r) {
      r = (el) => {
        if (el) {
          refs.current.set(key, r!)
          nodes.current.set(key, el)
          owners.current.set(el, key)
          if (pendingFocus.current === key) {
            pendingFocus.current = undefined
            el.focus({ preventScroll: true })
            latest.current.onMove?.(key)
          }
        } else {
          const previous = nodes.current.get(key)
          if (previous) owners.current.delete(previous)
          nodes.current.delete(key)
          refs.current.delete(key)
        }
      }
      refs.current.set(key, r)
    }
    return r
  }, [])

  const go = useCallback((key: K | undefined) => {
    if (key === undefined) return
    latest.current.reveal?.(key)
    const el = nodes.current.get(key)
    if (!el) {
      if (latest.current.reveal) pendingFocus.current = key
      return
    }
    pendingFocus.current = undefined
    el.focus({ preventScroll: true })
    latest.current.onMove?.(key)
  }, [])

  const keyOf = (el: Element | null) => {
    for (let node = el; node; node = node.parentElement) {
      const key = owners.current.get(node)
      if (key !== undefined) return key
    }
    return undefined
  }

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      if (e.defaultPrevented || e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
      const { items, orientation } = latest.current
      const current = keyOf(document.activeElement)
      if (current === undefined && document.activeElement !== e.currentTarget) return
      if (e.key === 'Enter' || e.key === ' ') {
        const item = items.find((x) => x.key === current)
        if (!item || item.disabled) return
        e.preventDefault()
        nodes.current.get(item.key)?.click()
        return
      }
      const move = MOVES[orientation][e.key]
      if (!move) return
      e.preventDefault()
      go(moveKey(items, current, move))
    },
    [go],
  )

  const focus = useCallback((to: 'first' | 'last') => go(moveKey(latest.current.items, undefined, to)), [go])

  return { ref, onKeyDown, focus, focusKey: go }
}

const LABEL_TAGS = new Set(['span', 'div', 'b', 'strong', 'small', 'em', 'i', 's', 'u', 'br', 'svg', 'path', 'g'])

export function canUnmountLabel(label: ReactNode): boolean {
  if (label == null || typeof label !== 'object') return true
  if (Array.isArray(label)) return label.every(canUnmountLabel)
  if (!isValidElement<{ children?: ReactNode; ref?: unknown; contentEditable?: unknown; dangerouslySetInnerHTML?: unknown }>(label)) return false
  return (
    (label.type === Fragment || (typeof label.type === 'string' && LABEL_TAGS.has(label.type))) &&
    !label.props.ref &&
    !label.props.contentEditable &&
    !label.props.dangerouslySetInnerHTML &&
    canUnmountLabel(label.props.children)
  )
}

export interface PopupListMemory {
  top?: number
  active?: string
}

export function scrollIntoContainer(container: HTMLElement | null, item: HTMLElement | null) {
  if (!container || !item) return
  const cr = container.getBoundingClientRect()
  const ir = item.getBoundingClientRect()
  if (cr.height > 0 && ir.height > 0 && container.clientHeight > 0) {
    const sy = container.clientHeight ? cr.height / container.clientHeight : 1
    const top = (ir.top - cr.top) / (sy || 1) - container.clientTop + container.scrollTop
    const bottom = top + ir.height / (sy || 1)
    if (top < container.scrollTop) container.scrollTop = top
    else if (bottom > container.scrollTop + container.clientHeight) container.scrollTop = bottom - container.clientHeight
    return
  }
  item.scrollIntoView?.({ block: 'nearest' })
}

export function usePopupListRef<T extends HTMLElement>(memory: PopupListMemory | undefined, attach?: (node: T | null) => void) {
  return useCallback(
    (node: T | null) => {
      attach?.(node)
      if (!node) return
      if (memory?.top !== undefined) node.scrollTop = memory.top
      const record = () => {
        if (memory) memory.top = node.scrollTop
      }
      if (memory) node.addEventListener('scroll', record, { passive: true })
      return () => {
        node.removeEventListener('scroll', record)
        record()
        attach?.(null)
      }
    },
    [memory, attach],
  )
}
