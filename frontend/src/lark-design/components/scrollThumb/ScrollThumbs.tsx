import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { shownScale } from '../../boxSize'
import { usePointerDrag } from '../../usePointerDrag'

type Axis = 'x' | 'y'
type Line = { start: number; len: number; travel: number; max: number }

const HIT = 12
const MIN = 28
const NARROW = 120
const LINGER = 1000

const lineOf = (start: number, track: number, client: number, total: number): Line => {
  const len = Math.min(track, Math.max(Math.min(MIN, track / 2), (track * client) / total))
  return { start, len, travel: track - len, max: total - client }
}

const spot = (line: Line, pos: number) => line.start + (line.max > 0 && line.travel > 0 ? (line.travel * Math.min(Math.max(pos, 0), line.max)) / line.max : 0)

export interface ScrollThumbsProps {
  scrollRef: RefObject<HTMLElement | null>
  hoverRef: RefObject<HTMLElement | null>
  inset: { left: number; right: number }
  onSync?: () => void
  onAxesChange?: (axes: { x: boolean; y: boolean }) => void
}

export function ScrollThumbs({ scrollRef, hoverRef, inset, onSync, onAxesChange }: ScrollThumbsProps) {
  const [axes, setAxes] = useState({ x: false, y: false })
  const bars = useRef<Record<Axis, HTMLDivElement | null>>({ x: null, y: null })
  const insetRef = useRef(inset)
  const onSyncRef = useRef(onSync)
  onSyncRef.current = onSync
  const onAxesChangeRef = useRef(onAxesChange)
  onAxesChangeRef.current = onAxesChange
  const state = useRef({ hover: false, moving: { x: false, y: false }, dragging: null as Axis | null, snap: null as Line | null })
  const api = useRef<{ sync: () => Record<Axis, Line>; paint: () => void; nudge: (axis: Axis) => void }>(undefined)
  const drag = usePointerDrag(axes.x || axes.y)

  useEffect(() => {
    const el = scrollRef.current
    const area = hoverRef.current
    if (!el || !area) return
    const s = state.current
    const timers: Record<Axis | 'hover', number | undefined> = { x: undefined, y: undefined, hover: undefined }
    let last = { left: el.scrollLeft, top: el.scrollTop }

    const paint = () => {
      for (const axis of ['x', 'y'] as const) {
        const bar = bars.current[axis]
        if (!bar) continue
        bar.toggleAttribute('data-show', s.hover || s.moving[axis] || s.dragging === axis)
        bar.toggleAttribute('data-active', s.dragging === axis)
      }
    }
    const sync = () => {
      const barX = bars.current.x
      const barY = bars.current.y
      if (barX) {
        barX.style.width = '0px'
        barX.style.transform = ''
      }
      if (barY) {
        barY.style.height = '0px'
        barY.style.transform = ''
      }
      const cw = el.clientWidth
      const ch = el.clientHeight
      const x = el.scrollWidth - cw > 1
      const y = el.scrollHeight - ch > 1
      setAxes((prev) => (prev.x === x && prev.y === y ? prev : { x, y }))
      const { left, right } = insetRef.current
      let x0 = left
      let x1 = cw - right
      if (x1 - x0 < NARROW) {
        x0 = 0
        x1 = cw
      }
      if (y) x1 = Math.min(x1, cw - HIT)
      const lines: Record<Axis, Line> = {
        x: lineOf(x0, x1 - x0, cw, el.scrollWidth),
        y: lineOf(0, ch - (x ? HIT : 0), ch, el.scrollHeight),
      }
      if (barX) {
        const line = s.dragging === 'x' && s.snap ? s.snap : lines.x
        barX.style.width = `${line.len}px`
        barX.style.transform = `translate(${spot(line, el.scrollLeft)}px, ${ch - HIT}px)`
      }
      if (barY) {
        const line = s.dragging === 'y' && s.snap ? s.snap : lines.y
        barY.style.height = `${line.len}px`
        barY.style.transform = `translate(${cw - HIT}px, ${spot(line, el.scrollTop)}px)`
      }
      onSyncRef.current?.()
      return lines
    }
    const nudge = (axis: Axis) => {
      s.moving[axis] = true
      window.clearTimeout(timers[axis])
      timers[axis] = window.setTimeout(() => {
        s.moving[axis] = false
        paint()
      }, LINGER)
      paint()
    }
    const onScroll = () => {
      const now = { left: el.scrollLeft, top: el.scrollTop }
      if (now.left !== last.left) nudge('x')
      if (now.top !== last.top) nudge('y')
      last = now
      sync()
    }
    const enter = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      window.clearTimeout(timers.hover)
      s.hover = true
      paint()
    }
    const leave = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      window.clearTimeout(timers.hover)
      timers.hover = window.setTimeout(() => {
        s.hover = false
        paint()
      }, LINGER)
    }

    api.current = { sync, paint, nudge }
    sync()
    el.addEventListener('scroll', onScroll, { passive: true })
    area.addEventListener('pointerenter', enter)
    area.addEventListener('pointerleave', leave)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => sync())
    ro?.observe(el)
    for (const child of Array.from(el.children)) ro?.observe(child)
    return () => {
      ro?.disconnect()
      el.removeEventListener('scroll', onScroll)
      area.removeEventListener('pointerenter', enter)
      area.removeEventListener('pointerleave', leave)
      for (const t of Object.values(timers)) window.clearTimeout(t)
      api.current = undefined
    }
  }, [scrollRef, hoverRef])

  useLayoutEffect(() => {
    insetRef.current = inset
    onAxesChangeRef.current?.(axes)
    api.current?.sync()
    api.current?.paint()
  }, [axes, inset.left, inset.right])

  const grab = (axis: Axis) => (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scrollRef.current
    const bar = bars.current[axis]
    const lines = api.current?.sync()
    if (!el || !bar || !lines || e.pointerType === 'touch' || e.button !== 0) return
    e.preventDefault()
    const s = state.current
    const snap = lines[axis]
    const rect = bar.getBoundingClientRect()
    const scale = shownScale(axis === 'x' ? rect.width : rect.height, snap.len)
    const from = axis === 'x' ? el.scrollLeft : el.scrollTop
    const origin = axis === 'x' ? e.clientX : e.clientY
    s.snap = snap
    s.dragging = axis
    api.current?.paint()
    drag(
      e.pointerId,
      (move) => {
        if (!(snap.travel > 0) || !(snap.max > 0)) return
        const delta = ((axis === 'x' ? move.clientX : move.clientY) - origin) / scale
        const next = Math.min(snap.max, Math.max(0, from + (delta * snap.max) / snap.travel))
        if (axis === 'x') el.scrollLeft = next
        else el.scrollTop = next
      },
      () => {
        s.dragging = null
        s.snap = null
        api.current?.nudge(axis)
        api.current?.sync()
      },
    )
  }

  if (!axes.x && !axes.y) return null
  return (
    <div className="lark-scroll-thumb" aria-hidden="true">
      {axes.y && <div ref={(n) => void (bars.current.y = n)} className="lark-scroll-thumb__bar lark-scroll-thumb__bar--y" onPointerDown={grab('y')} />}
      {axes.x && <div ref={(n) => void (bars.current.x = n)} className="lark-scroll-thumb__bar lark-scroll-thumb__bar--x" onPointerDown={grab('x')} />}
    </div>
  )
}
