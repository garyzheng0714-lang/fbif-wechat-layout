import { useCallback, useRef, useState, type HTMLAttributes, type Ref } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { useJoinedRef } from '../../refs'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'

export interface AffixProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  offsetTop?: number
  offsetBottom?: number
  target?: () => HTMLElement | Window | null
  onChange?: (affixed: boolean) => void
  ref?: Ref<HTMLDivElement>
}

type Fixed = { top?: number; bottom?: number; left: number; width: number; height: number }

const edgesOf = (t: HTMLElement | Window) => {
  if (!('getBoundingClientRect' in t)) return { top: 0, bottom: window.innerHeight }
  const { top, bottom } = t.getBoundingClientRect()
  return { top, bottom }
}

export function Affix({ offsetTop, offsetBottom, target, onChange, className, style, children, ref, ...rest }: AffixProps) {
  const holder = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement | null>(null)
  const raf = useRef(0)
  const [fixed, setFixed] = useState<Fixed | null>(null)
  const latest = useRef({ offsetTop, offsetBottom, target, onChange, affixed: false })
  latest.current = { ...latest.current, offsetTop, offsetBottom, target, onChange }

  const setInner = useJoinedRef(inner, ref)

  const update = useCallback(() => {
    const el = holder.current
    const content = inner.current
    if (!el || !content) return
    const { offsetTop, offsetBottom, target, onChange } = latest.current
    const scroller = target?.() ?? window
    const area = edgesOf(scroller)
    const box = el.getBoundingClientRect()
    const { width } = boxSize(el)
    const { height } = boxSize(content)
    const top = offsetBottom === undefined && offsetTop === undefined ? 0 : offsetTop
    let next: Fixed | null = null
    if (top !== undefined && box.top - area.top < top) next = { top: area.top + top, left: box.left, width, height }
    else if (offsetBottom !== undefined && area.bottom - box.top - height < offsetBottom)
      next = { bottom: window.innerHeight - area.bottom + offsetBottom, left: box.left, width, height }
    setFixed((prev) =>
      prev === next ||
      (prev &&
        next &&
        prev.top === next.top &&
        prev.bottom === next.bottom &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.height === next.height)
        ? prev
        : next,
    )
    const affixed = next !== null
    if (affixed !== latest.current.affixed) {
      latest.current.affixed = affixed
      onChange?.(affixed)
    }
  }, [])

  const schedule = useCallback(() => {
    if (raf.current) return
    raf.current = requestAnimationFrame(() => {
      raf.current = 0
      update()
    })
  }, [update])

  useIsomorphicLayoutEffect(() => {
    update()
    const onScroll = (e: Event) => {
      const el = holder.current
      if (!el) return
      if (e?.target instanceof Node && !e.target.contains(el) && e.target !== latest.current.target?.()) return
      schedule()
    }
    const listen = { capture: true, passive: true }
    window.addEventListener('scroll', onScroll, listen)
    window.addEventListener('resize', schedule)
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    if (resize) {
      if (inner.current) resize.observe(inner.current)
      if (holder.current) resize.observe(holder.current)
    }
    return () => {
      window.removeEventListener('scroll', onScroll, listen)
      window.removeEventListener('resize', schedule)
      resize?.disconnect()
      if (raf.current) {
        cancelAnimationFrame(raf.current)
        raf.current = 0
      }
    }
  }, [target, update, schedule])

  useIsomorphicLayoutEffect(update, [offsetTop, offsetBottom, update])

  return (
    <div ref={holder} style={fixed ? { width: fixed.width, height: fixed.height } : undefined}>
      <div
        {...rest}
        ref={setInner}
        className={cx(fixed && 'lark-affix', className)}
        style={fixed ? { top: fixed.top, bottom: fixed.bottom, left: fixed.left, width: fixed.width, ...style } : style}
      >
        {children}
      </div>
    </div>
  )
}
