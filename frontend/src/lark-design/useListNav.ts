import { Fragment, isValidElement, useCallback, useRef, type KeyboardEvent, type ReactNode } from 'react'

// 一列能用键盘走的项（菜单、页签），照 WAI-ARIA 的菜单、页签做法：方向键走到下一项（走到头绕回来）、Home / End 到头尾、
// 回车和空格选中，禁用的跳过。走到哪项焦点就到哪项（各项带 tabIndex，焦点跟着走），高亮靠飞书样式表里已有的 :focus 和各组件的 -active 类。
// 不加飞书骨架里没有的 role、aria 属性（pnpm structure 拿它们和真实骨架比）。

export interface NavItem<K> {
  key: K
  disabled?: boolean
}

export type NavMove = 'next' | 'prev' | 'first' | 'last'

/**
 * 从 current 走一步到能用的那一项：next / prev 跳过禁用的，走到头绕回来；current 不在里面时 next 从头、prev 从尾开始。
 * 一项能用的都没有时是 undefined。下拉选择框里上下键高亮也用它。
 */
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
  /** 按顺序排的项；看不见的（比如被收进“更多”的页签）别放进来。 */
  items: readonly NavItem<K>[]
  /** 竖排用上下键，横排用左右键。 */
  orientation: 'vertical' | 'horizontal'
  /** 拿焦点前先把还没挂上的项滚进可见区。 */
  reveal?: (key: K) => void
  /** 用键盘走到了哪一项（焦点已经过去了）。 */
  onMove?: (key: K) => void
}

export interface ListNav<K> {
  /** 挂在每一项上的 ref，按项的 key 记下它的元素。 */
  ref: (key: K) => (el: HTMLElement | null) => void
  /** 挂在装着这些项的外层上：方向键、Home / End、回车、空格。 */
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void
  /** 把焦点给第一项、最后一项（能用的），比如用键盘打开菜单时。 */
  focus: (to: 'first' | 'last') => void
  /** 把焦点给指定的一项（比如树形导航里按左键回到上一级）。 */
  focusKey: (key: K) => void
}

/** 一列项的键盘操作。回车、空格等于点一下焦点所在的那一项（走各项自己的点击），所以选中的逻辑只写在点击里一处。 */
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
      // 只管焦点在这些项上、或在外层本身上（比如菜单）时按的键；里面再弹出来的东西（页签“更多”的菜单）冒上来的不管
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

// 文本和纯排版标签随时能重新画；自定义组件、输入框或持有元素引用的调用方可能把状态存在里面。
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

/** 把高亮项滚进它的滚动容器可视范围（只滚容器本身，不连带滚外面的整页）。 */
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

// 退场中重开，仍用原来的元素；退场结束后再开，在绑定元素时恢复位置。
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
