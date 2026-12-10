import { useCallback, useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import { boxSize } from './boxSize'
import { useIsomorphicLayoutEffect } from './useIsomorphicLayoutEffect'
import { prefersReducedMotion } from './useMediaQuery'

const HOLD = 4
export const GLIDE_MS = { hover: 80, selected: 160, fade: 80 }
const SPRING = 'linear(0, 0.079, 0.236, 0.403, 0.551, 0.671, 0.764, 0.833, 0.883, 0.919, 0.944, 0.962, 0.974, 0.983, 0.988, 0.992, 0.995, 0.997, 0.998, 0.998, 1)'

let curve: string | undefined
const ease = () => (curve ??= typeof CSS !== 'undefined' && CSS.supports?.('transition-timing-function', SPRING) ? SPRING : 'ease-out')

const LAYER: CSSProperties = { position: 'absolute', top: 0, left: 0, zIndex: -1, width: 0, height: 0, opacity: 0, pointerEvents: 'none' }

interface Box {
  x: number
  y: number
  w: number
  h: number
}

interface HostFrame {
  left: number
  top: number
  sx: number
  sy: number
  clientLeft: number
  clientTop: number
  scrollLeft: number
  scrollTop: number
}

const same = (a: Box | null, b: Box | null) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)

function frameOf(host: HTMLElement): HostFrame {
  const h = host.getBoundingClientRect()
  const size = boxSize(host)
  return {
    left: h.left,
    top: h.top,
    sx: (size.width ? h.width / size.width : 1) || 1,
    sy: (size.height ? h.height / size.height : 1) || 1,
    clientLeft: host.clientLeft,
    clientTop: host.clientTop,
    scrollLeft: host.scrollLeft,
    scrollTop: host.scrollTop,
  }
}

function boxOf(row: HTMLElement, frame: HostFrame): Box {
  const r = row.getBoundingClientRect()
  return {
    x: (r.left - frame.left) / frame.sx - frame.clientLeft + frame.scrollLeft,
    y: (r.top - frame.top) / frame.sy - frame.clientTop + frame.scrollTop,
    w: r.width / frame.sx,
    h: r.height / frame.sy,
  }
}

function put(el: HTMLElement | null, box: Box | null, how: 'glide' | 'snap' | 'appear', ms: number) {
  if (!el) return
  const s = el.style
  const fade = `opacity ${GLIDE_MS.fade}ms linear`
  if (!box) {
    s.transition = fade
    s.opacity = '0'
    return
  }
  if (how === 'glide' && !prefersReducedMotion()) {
    const e = ease()
    s.transition = `transform ${ms}ms ${e}, width ${ms}ms ${e}, height ${ms}ms ${e}, ${fade}`
  } else s.transition = how === 'appear' ? 'none' : fade
  s.transform = `translate(${box.x}px, ${box.y}px)`
  s.width = `${box.w}px`
  s.height = `${box.h}px`
  s.opacity = '1'
}

const focusVisible = (el: Element) => {
  try {
    return el.matches(':focus-visible')
  } catch {
    return false
  }
}

export interface GlideOptions {
  cls?: string
  look?: { hover?: CSSProperties; selected?: CSSProperties }
  tag?: 'li' | 'div' | 'span'
  hover?: 'pointer' | 'marked'
}

export const LIST_GLIDE = { hover: 'marked', look: { hover: { backgroundColor: 'var(--lark-fill-hover)', borderRadius: 4 } } } as const satisfies GlideOptions

export function useGlide({ cls, look, tag = 'span', hover = 'pointer' }: GlideOptions = {}): { ref: (host: HTMLElement | null) => () => void; layer: ReactNode } {
  const hoverEl = useRef<HTMLElement>(null)
  const pickEl = useRef<HTMLElement>(null)
  const st = useRef({
    host: null as HTMLElement | null,
    lit: null as HTMLElement | null,
    litBox: null as Box | null,
    picked: null as HTMLElement | null,
    pickBox: null as Box | null,
    inside: false,
    keys: false,
    x: 0,
    y: 0,
  })
  const marked = hover === 'marked'

  const light = useCallback(
    (row: HTMLElement | null, frame?: HostFrame) => {
      const s = st.current
      if (row === s.lit) return
      const was = s.lit
      if (!marked) {
        was?.removeAttribute('data-glide-hover')
        row?.setAttribute('data-glide-hover', '')
      }
      s.lit = row
      s.litBox = row && s.host ? boxOf(row, frame ?? frameOf(s.host)) : null
      put(hoverEl.current, s.litBox, was ? 'glide' : 'snap', GLIDE_MS.hover)
    },
    [marked],
  )

  const sync = useCallback(() => {
    const s = st.current
    const host = s.host
    if (!host) return
    const nextHover = marked ? host.querySelector<HTMLElement>('[data-glide~="hover"]') : s.lit && !host.contains(s.lit) ? null : s.lit
    const nextPicked = host.querySelector<HTMLElement>('[data-glide~="selected"]')
    const frame = nextHover || nextPicked ? frameOf(host) : undefined
    const litChanged = nextHover !== s.lit
    const litBox = nextHover && frame ? boxOf(nextHover, frame) : null
    const pickBox = nextPicked && frame ? boxOf(nextPicked, frame) : null

    if (litChanged) {
      const was = s.lit
      if (!marked) {
        was?.removeAttribute('data-glide-hover')
        nextHover?.setAttribute('data-glide-hover', '')
      }
      s.lit = nextHover
      s.litBox = litBox
      put(hoverEl.current, litBox, was ? 'glide' : 'snap', GLIDE_MS.hover)
    } else if (nextHover && !same(litBox, s.litBox)) {
      put(hoverEl.current, (s.litBox = litBox), 'snap', 0)
    }

    if (nextPicked === s.picked && same(pickBox, s.pickBox)) return
    const how = nextPicked !== s.picked ? (s.picked ? 'glide' : 'appear') : 'snap'
    s.picked = nextPicked
    s.pickBox = pickBox
    put(pickEl.current, pickBox, how, GLIDE_MS.selected)
  }, [marked])

  useIsomorphicLayoutEffect(sync)

  const off = useRef<(() => void) | null>(null)
  const attach = useCallback(
    (host: HTMLElement) => {
      const s = st.current
      const doc = host.ownerDocument
      s.host = host
      host.style.isolation = 'isolate'
      if (/^(static)?$/.test(getComputedStyle(host).position)) host.style.position = 'relative'
      const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : undefined
      resize?.observe(host)
      sync()
      const done = () => {
        resize?.disconnect()
        s.lit?.removeAttribute('data-glide-hover')
        Object.assign(s, { host: null, lit: null, litBox: null, picked: null, pickBox: null, inside: false, keys: false })
      }
      if (marked) return done

      const rowOf = (target: EventTarget | null) => {
        const row = target instanceof Element ? target.closest<HTMLElement>('[data-glide]') : null
        return row && host.contains(row) && row.getAttribute('aria-disabled') !== 'true' ? row : null
      }
      const inSeam = () => {
        if (!s.lit) return false
        const up = rowOf(doc.elementFromPoint(s.x, s.y - HOLD))
        const down = rowOf(doc.elementFromPoint(s.x, s.y + HOLD))
        return (up === s.lit && !!down && down !== s.lit) || (down === s.lit && !!up && up !== s.lit)
      }
      const track = (target: EventTarget | null) => light(rowOf(target) ?? (inSeam() ? s.lit : null))
      const onScroll = () => track(doc.elementFromPoint(s.x, s.y))
      const onMove = (e: PointerEvent) => {
        if (e.pointerType === 'touch') return
        if (!s.inside) doc.addEventListener('scroll', onScroll, { capture: true, passive: true })
        s.inside = true
        s.keys = false
        s.x = e.clientX
        s.y = e.clientY
        track(e.target)
      }
      const onLeave = () => {
        if (!s.inside) return
        s.inside = false
        doc.removeEventListener('scroll', onScroll, { capture: true })
        if (!s.keys) light(null)
      }
      const onClick = (e: MouseEvent) => {
        if (s.inside && s.lit && !rowOf(e.target)) s.lit.click()
      }
      const onFocusIn = (e: FocusEvent) => {
        const row = rowOf(e.target)
        if (!row || !focusVisible(row)) return
        s.keys = true
        light(row)
      }
      const onFocusOut = (e: FocusEvent) => {
        if (!s.keys || host.contains(e.relatedTarget as Node | null)) return
        s.keys = false
        if (!s.inside) light(null)
      }
      host.addEventListener('pointermove', onMove)
      host.addEventListener('pointerleave', onLeave)
      host.addEventListener('click', onClick)
      host.addEventListener('focusin', onFocusIn)
      host.addEventListener('focusout', onFocusOut)
      return () => {
        host.removeEventListener('pointermove', onMove)
        host.removeEventListener('pointerleave', onLeave)
        host.removeEventListener('click', onClick)
        host.removeEventListener('focusin', onFocusIn)
        host.removeEventListener('focusout', onFocusOut)
        doc.removeEventListener('scroll', onScroll, { capture: true })
        done()
      }
    },
    [light, sync, marked],
  )
  const ref = useCallback(
    (host: HTMLElement | null) => {
      off.current?.()
      off.current = host && attach(host)
      return () => {
        off.current?.()
        off.current = null
      }
    },
    [attach],
  )

  const Tag = tag
  const hoverStyle = useMemo(() => ({ ...LAYER, ...look?.hover }), [look?.hover])
  const pickStyle = useMemo(() => ({ ...LAYER, ...look?.selected }), [look?.selected])
  const layer = (
    <>
      <Tag ref={hoverEl as never} role="none" aria-hidden className={cls && `${cls} ${cls}--hover`} style={hoverStyle} />
      <Tag ref={pickEl as never} role="none" aria-hidden className={cls && `${cls} ${cls}--selected`} style={pickStyle} />
    </>
  )
  return { ref, layer }
}
