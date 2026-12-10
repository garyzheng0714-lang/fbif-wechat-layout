import { useCallback, useMemo, useRef, useState } from 'react'
import { boxSize } from './boxSize'
import { useIsomorphicLayoutEffect } from './useIsomorphicLayoutEffect'

type RowKey = string | number

class Heights {
  private readonly tree: Float64Array
  private readonly sizes = new Map<number, number>()
  private readonly seen: Map<number, number>[] = []
  private readonly guess: number[] = []
  readonly count: number
  readonly estimate: number
  readonly known?: readonly number[]
  readonly keys?: readonly RowKey[]
  readonly adapt: boolean
  readonly kinds?: readonly number[]
  constructor(
    count: number,
    estimate: number,
    known?: readonly number[],
    keys?: readonly RowKey[],
    previous?: Heights | null,
    adapt = false,
    kinds?: readonly number[],
  ) {
    this.count = count
    this.estimate = estimate
    this.known = known
    this.keys = keys
    this.adapt = adapt
    this.kinds = kinds
    this.tree = new Float64Array(count + 1)
    if (known) for (let i = 0; i < count; i++) this.tree[i + 1] = this.tree[i] + known[i]
    if (adapt && !known && previous?.adapt && previous.estimate === estimate) {
      this.guess = previous.guess.slice()
      let any = false
      for (let i = 0; i < count; i++) {
        const delta = this.guessOf(i) - estimate
        if (delta) any = true
        this.tree[i + 1] = delta
      }
      if (any)
        for (let i = 1; i <= count; i++) {
          const parent = i + (i & -i)
          if (parent <= count) this.tree[parent] += this.tree[i]
        }
    }
    if (keys && previous?.keys && previous.sizes.size) {
      const measured = new Map(Array.from(previous.sizes, ([i, size]) => [previous.keys![i], size]))
      keys.forEach((key, i) => {
        const size = measured.get(key)
        if (size !== undefined) this.set(i, size)
      })
    }
  }
  private guessOf(index: number) {
    return this.guess[this.kinds?.[index] ?? 0] ?? this.estimate
  }
  private add(index: number, delta: number) {
    for (let i = index + 1; i <= this.count; i += i & -i) this.tree[i] += delta
  }
  set(index: number, height: number) {
    if (!(height > 0) || index < 0 || index >= this.count) return false
    const old = this.sizes.get(index)
    const delta = height - (old ?? this.guessOf(index))
    if (old !== undefined && Math.abs(delta) < 0.1) return false
    this.sizes.set(index, height)
    if (delta) this.add(index, delta)
    const retuned = this.adapt && !this.known && this.learn(this.kinds?.[index] ?? 0, old, height)
    return retuned || Math.abs(delta) >= 0.1
  }
  private learn(kind: number, old: number | undefined, height: number) {
    const seen = (this.seen[kind] ??= new Map())
    const round = (n: number) => Math.round(n * 10) / 10
    if (old !== undefined) seen.set(round(old), (seen.get(round(old)) ?? 1) - 1)
    const h = round(height)
    const times = (seen.get(h) ?? 0) + 1
    seen.set(h, times)
    const now = this.guess[kind] ?? this.estimate
    if (times < 3 || Math.abs(h - now) < 0.5 || times <= (seen.get(round(now)) ?? 0)) return false
    this.guess[kind] = h
    this.tree.fill(0)
    for (let i = 0; i < this.count; i++) {
      const size = this.sizes.get(i) ?? this.guessOf(i)
      this.tree[i + 1] = size - this.estimate
    }
    for (let i = 1; i <= this.count; i++) {
      const parent = i + (i & -i)
      if (parent <= this.count) this.tree[parent] += this.tree[i]
    }
    return true
  }
  offset(index: number) {
    if (this.known) return this.tree[index]
    let result = index * this.estimate
    for (let i = index; i > 0; i -= i & -i) result += this.tree[i]
    return result
  }
  index(top: number) {
    let low = 0,
      high = this.count
    while (low < high) {
      const mid = (low + high) >>> 1
      if (this.offset(mid + 1) <= top) low = mid + 1
      else high = mid
    }
    return low
  }
}

interface Options {
  height?: number
  threshold?: number
  gap?: number
  margins?: boolean
  tail?: boolean
  keys?: readonly RowKey[]
  known?: readonly number[]
  adapt?: boolean
  kinds?: readonly number[]
}

const BUFFER = 4
const same = (a?: readonly unknown[], b?: readonly unknown[]) => a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]))
export function useVirtual(
  count: number,
  estimate: number,
  { height = 600, threshold = 40, gap = 0, tail = false, known, keys, margins = false, adapt = false, kinds }: Options = {},
) {
  const enabled = count >= threshold
  const previous = useRef<Heights | null>(null)
  const model = useMemo(() => {
    const old = previous.current
    const n = enabled ? count : 0
    const order = enabled ? keys : undefined
    const sorts = enabled ? kinds : undefined
    if (old && old.count === n && old.estimate === estimate && old.known === known && old.adapt === adapt && same(old.keys, order) && same(old.kinds, sorts)) return old
    return (previous.current = new Heights(n, estimate, known, order, old, adapt, sorts))
  }, [enabled, count, estimate, known, keys, adapt, kinds])
  const [root, attach] = useState<HTMLElement | null>(null)
  const [view, setView] = useState<{ top: number; height: number; lean: number } | null>(null)
  const [, revise] = useState(0)
  const port = useRef<HTMLElement | null>(null)
  const origin = useRef(0)
  const observer = useRef<ResizeObserver | null>(null)
  const focused = useRef<number | undefined>(undefined)
  const watching = useRef(new Set<Element>())
  const fallback = tail ? Math.max(0, model.offset(model.count) - height) : 0
  const viewHeight = view?.height ?? height
  const top = view?.top ?? fallback
  const lean = view?.lean ?? (tail ? -viewHeight / 2 : viewHeight / 2)
  const span = useCallback(
    (y: number, h: number, l: number) =>
      [Math.max(0, Math.min(count - 1, model.index(y - h / 2 + l)) - BUFFER), Math.min(count, model.index(y + h * 1.5 + l) + BUFFER + 1)] as const,
    [model, count],
  )
  const [start, end] = enabled ? span(top, viewHeight, lean) : [0, count]
  const current = useRef({ top, height: viewHeight, lean })
  const publish = useCallback(
    (y: number, h: number) => {
      const previous = current.current
      const l = Math.max(-h / 2, Math.min(h / 2, previous.lean + 2 * (y - previous.top)))
      current.current = { top: y, height: h, lean: l }
      const a = span(previous.top, previous.height, previous.lean),
        b = span(y, h, l)
      if (a[0] === b[0] && a[1] === b[1]) return
      setView(current.current)
    },
    [span],
  )
  const drawn = useRef({ start, end })
  const held = enabled && port.current && (drawn.current.start !== start || drawn.current.end !== end) ? port.current.scrollTop : null
  useIsomorphicLayoutEffect(() => {
    drawn.current = { start, end }
    const host = port.current
    if (held !== null && host && Math.abs(host.scrollTop - held) > 1) host.scrollTop = held
  })

  useIsomorphicLayoutEffect(() => {
    if (!root || !enabled) return
    const ancestors: HTMLElement[] = []
    for (let el: HTMLElement | null = root; el && el !== document.body; el = el.parentElement) {
      const css = getComputedStyle(el)
      if (/(auto|scroll|hidden|overlay)/.test(css.overflowY || css.overflow || css.overflowX)) ancestors.push(el)
    }
    const sync = () => {
      const rect = root.getBoundingClientRect()
      const host =
        ancestors.find((el) => el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 0) ??
        ancestors.find((el) => el.clientHeight > 0 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) ??
        (!rect.width && !rect.height ? ancestors[0] : null) ??
        null
      port.current = host
      let y: number, h: number
      if (!rect.height && !rect.width) {
        y = host?.scrollTop ?? current.current.top
        h = host?.clientHeight || height
      } else if (host === root && host.clientHeight > 0 && host.clientHeight <= (window.innerHeight || host.clientHeight)) {
        y = host.scrollTop
        h = host.clientHeight
      } else {
        let first = 0,
          last = window.innerHeight
        for (const el of ancestors) {
          if (!el.clientHeight) continue
          const t = el.getBoundingClientRect().top + el.clientTop
          first = Math.max(first, t)
          last = Math.min(last, t + el.clientHeight)
        }
        const contentTop = rect.top + (root === host ? -host.scrollTop + host.clientTop : 0)
        y = Math.max(0, first - contentTop)
        h = Math.max(1, last - Math.max(first, contentTop))
      }
      origin.current =
        !rect.height && !rect.width
          ? 0
          : host === root
            ? 0
            : host
              ? host.scrollTop + rect.top - host.getBoundingClientRect().top - host.clientTop
              : window.scrollY + rect.top
      publish(y, h)
    }
    const trackFocus = (target: EventTarget | null) => {
      let row = target instanceof HTMLElement && root.contains(target) ? target : null
      while (row && row.parentElement !== root) row = row.parentElement
      focused.current = row?.dataset.larkIndex === undefined ? undefined : Number(row.dataset.larkIndex)
    }
    const focusIn = (event: FocusEvent) => trackFocus(event.target)
    const focusOut = (event: FocusEvent) => trackFocus(event.relatedTarget)
    trackFocus(document.activeElement)
    root.addEventListener('focusin', focusIn)
    root.addEventListener('focusout', focusOut)
    sync()
    const targets = [...ancestors, window]
    for (const el of targets) el.addEventListener('scroll', sync, { passive: true })
    window.addEventListener('resize', sync)
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const anchorIndex = Math.min(model.count, model.index(current.current.top))
            const oldAnchor = model.offset(anchorIndex)
            let changed = false
            for (const entry of entries) {
              const index = (entry.target as HTMLElement).dataset.larkIndex
              if (index === undefined || model.known) continue
              const size = entry.borderBoxSize?.[0]?.blockSize ?? boxSize(entry.target).height
              let extra = gap
              if (margins) {
                const style = getComputedStyle(entry.target)
                extra += (parseFloat(style.marginTop) || 0) + (parseFloat(style.marginBottom) || 0)
              }
              if (size > 0 && model.set(Number(index), size + extra)) changed = true
            }
            if (changed) {
              const shift = model.offset(anchorIndex) - oldAnchor
              if (shift && root.getBoundingClientRect().height) {
                if (port.current) port.current.scrollTop += shift
                else window.scrollBy(0, shift)
              }
              revise((n) => n + 1)
            }
            sync()
          })
        : null
    observer.current = ro
    for (const el of new Set([root, ...ancestors])) ro?.observe(el)
    return () => {
      for (const el of targets) el.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
      root.removeEventListener('focusin', focusIn)
      root.removeEventListener('focusout', focusOut)
      ro?.disconnect()
      watching.current.clear()
      observer.current = null
    }
  }, [root, enabled, model, height, gap, margins, publish])

  useIsomorphicLayoutEffect(() => {
    if (!root || !enabled || model.known || !observer.current) return
    const rows = new Set(Array.from(root.children).filter((el) => el.hasAttribute('data-lark-index')))
    for (const el of watching.current) if (!rows.has(el)) observer.current.unobserve(el)
    for (const el of rows) if (!watching.current.has(el)) observer.current.observe(el, { box: 'border-box' })
    watching.current = rows
  })

  const reveal = useCallback(
    (index: number, center = false) => {
      if (!enabled || index < 0 || index >= count) return
      const { top, height } = current.current
      const a = model.offset(index),
        b = model.offset(index + 1)
      const target = center ? (a + b - height) / 2 : a < top ? a : b > top + height ? b - height : top
      const y = Math.max(0, Math.min(target, model.offset(count) - height))
      if (y === top) return
      if (port.current) port.current.scrollTop = y + origin.current
      else if (root?.getBoundingClientRect().height) window.scrollTo(window.scrollX, y + origin.current)
      current.current = { top: y, height, lean: current.current.lean }
      setView(current.current)
    },
    [count, enabled, model, root],
  )

  function mapRows<R>(row: (index: number) => R, spacer: (height: number, from: number) => R, keep: readonly number[] = []) {
    const outside = [...new Set([...keep, focused.current].filter((i): i is number => i !== undefined && i >= 0 && i < count && (i < start || i >= end)))].sort(
      (a, b) => a - b,
    )
    const children: R[] = []
    let cursor = 0
    const fill = (first: number, last: number) => {
      if (first > cursor) children.push(spacer(model.offset(first) - model.offset(cursor), cursor))
      for (let i = first; i < last; i++) children.push(row(i))
      cursor = last
    }
    for (const i of outside) if (i < start) fill(i, i + 1)
    fill(start, end)
    for (const i of outside) if (i >= end) fill(i, i + 1)
    if (cursor < count) children.push(spacer(model.offset(count) - model.offset(cursor), cursor))
    return children
  }

  return {
    enabled,
    ready: !enabled || root !== null,
    ref: enabled ? attach : undefined,
    start,
    end,
    before: enabled ? model.offset(start) : 0,
    after: enabled ? model.offset(count) - model.offset(end) : 0,
    mapRows,
    reveal,
  }
}

export const spacerStyle = (height: number) => ({ height, flex: 'none', pointerEvents: 'none' }) as const
