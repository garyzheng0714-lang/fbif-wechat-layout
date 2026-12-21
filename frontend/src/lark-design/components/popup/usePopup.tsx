import { useJoinedRef } from '../../refs'
import {
  arrow as arrowMiddleware,
  autoUpdate,
  computePosition,
  flip,
  getOverflowAncestors,
  hide as hideMiddleware,
  offset,
  platform,
  shift,
  size as sizeMiddleware,
  type Placement,
} from '@floating-ui/dom'
import { boxSize } from '../../boxSize'
import { closeLayer, isTopLayer, openLayer } from '../../layers'
import {
  cloneElement,
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { isImeEvent } from '../../useInputWidth'
import { useTransition, type TransitionPhase } from '../../useTransition'
import { useMountPoint } from '../portal/Portal'

export type PopupPlacement =
  | 'top'
  | 'topLeft'
  | 'topRight'
  | 'topCenter'
  | 'bottom'
  | 'bottomLeft'
  | 'bottomRight'
  | 'bottomCenter'
  | 'left'
  | 'leftTop'
  | 'leftBottom'
  | 'right'
  | 'rightTop'
  | 'rightBottom'

export type PopupTrigger = 'hover' | 'click' | 'focus'

export interface PopupControl {
  trigger?: PopupTrigger | PopupTrigger[]
  placement?: PopupPlacement
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  disabled?: boolean
  inline?: boolean
  container?: HTMLElement
}

interface PopupOptions extends PopupControl {
  prefix: string
  motion: 'ud-tooltip-zoom' | 'ud-slide-up'
  gap: number
  arrow?: boolean
  matchWidth?: boolean
  openClass?: string | false
  unmountOnExit?: boolean | 'after-exit'
  canClose?: () => boolean
  closeOnEscape?: boolean
  hint?: boolean
}

export interface Popup {
  open: boolean
  setOpen: (open: boolean) => void
  contains: (node: EventTarget | null) => boolean
  render: (trigger: ReactElement, content: ReactNode, root?: HTMLAttributes<HTMLDivElement>) => ReactNode
}

const MOTION_MS = { appear: 200, enter: 200, exit: 200 }
const HOVER_DELAY = 100
const EDGE_PADDING = 8
const ARROW_PADDING = 8
const ARROW_LONG = 16
const ARROW_SHORT = 8
const ARROW_PATH = {
  bottom: 'M0 0L6.5 6.5Q8 8 9.5 6.5L16 0',
  top: 'M0 8L6.5 1.5Q8 0 9.5 1.5L16 8',
  right: 'M0 0L6.5 6.5Q8 8 6.5 9.5L0 16',
  left: 'M8 0L1.5 6.5Q0 8 1.5 9.5L8 16',
} as const

interface TriggerScope {
  covered: boolean
  busy: boolean
}

const FREE: TriggerScope = { covered: false, busy: false }
const Scope = createContext<TriggerScope>(FREE)

type Side = 'top' | 'bottom' | 'left' | 'right'
const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }

const measured = { ...platform, getDimensions: boxSize }

function toFloating(p: PopupPlacement): Placement {
  const [, side, align] = /^(top|bottom|left|right)(Left|Right|Top|Bottom|Center)?$/.exec(p)!
  if (!align || align === 'Center') return side as Placement
  return `${side}-${align === 'Left' || align === 'Top' ? 'start' : 'end'}` as Placement
}

function fromFloating(p: Placement, center: boolean): PopupPlacement {
  const [side, align] = p.split('-') as [Side, 'start' | 'end' | undefined]
  const vertical = side === 'top' || side === 'bottom'
  if (!align) return (center && vertical ? `${side}Center` : side) as PopupPlacement
  return `${side}${align === 'start' ? (vertical ? 'Left' : 'Top') : vertical ? 'Right' : 'Bottom'}` as PopupPlacement
}

function motionClass(motion: string, phase: TransitionPhase) {
  switch (phase) {
    case 'appear':
    case 'enter':
      return `${motion} ${motion}-${phase}`
    case 'appear-active':
    case 'enter-active': {
      const kind = phase.slice(0, -'-active'.length)
      return `${motion} ${motion}-${kind} ${motion}-${phase}`
    }
    case 'exit':
      return `${motion} ${motion}-leave`
    case 'exit-active':
      return `${motion} ${motion}-leave ${motion}-leave-active`
    default:
      return undefined
  }
}

function chain<E>(a: ((e: E) => void) | undefined, b: (e: E) => void) {
  return (e: E) => {
    a?.(e)
    b(e)
  }
}

interface Position {
  x: number
  y: number
  placement: Placement
  arrow?: number
  width: number
  maxWidth?: number
  maxHeight?: number
  hidden?: boolean
}

type TriggerProps = {
  ref?: Ref<HTMLElement>
  className?: string
  role?: string
  disabled?: boolean
  onKeyDown?: (e: ReactKeyboardEvent<HTMLElement>) => void
  onClick?: (e: SyntheticEvent) => void
  onMouseEnter?: (e: SyntheticEvent) => void
  onMouseLeave?: (e: SyntheticEvent) => void
  onPointerEnter?: (e: PointerEvent) => void
  onPointerLeave?: (e: PointerEvent) => void
  onFocus?: (e: FocusEvent) => void
  onBlur?: (e: FocusEvent) => void
  onPointerDown?: (e: SyntheticEvent) => void
}

function TriggerElement({ element, anchor }: { element: ReactElement<TriggerProps>; anchor: Ref<HTMLElement> }) {
  const ref = useJoinedRef(anchor, element.props.ref)
  return cloneElement(element, { ref })
}

export function usePopup(options: PopupOptions): Popup {
  const { prefix, motion, gap, arrow = false, matchWidth = false, inline = false, container, placement = 'bottomLeft', unmountOnExit = false, closeOnEscape = true, hint = false } = options
  const hasTrigger = (trigger: PopupTrigger) => Array.isArray(options.trigger) ? options.trigger.includes(trigger) : options.trigger === trigger
  const openClass = options.openClass ?? `${prefix}-open`

  const scope = useContext(Scope)
  const disabled = !!options.disabled || (hint && (scope.covered || scope.busy))
  const blocked = hint && disabled
  const [open, set] = useControlled(options.open, options.defaultOpen ?? false, options.onOpenChange)
  const shown = open && !disabled
  const latest = useRef({ open: shown, set, canClose: options.canClose, blocked })
  latest.current = { open: shown, set, canClose: options.canClose, blocked }
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const change = useCallback((next: boolean) => {
    clearTimeout(timer.current)
    if (next && latest.current.blocked) return
    if (!next && latest.current.canClose?.() === false) return
    if (next !== latest.current.open) latest.current.set(next)
  }, [])
  useEffect(() => {
    if (blocked && open) latest.current.set(false)
  }, [blocked, open])
  const inner = useMemo(() => ({ covered: hint || scope.covered, busy: scope.busy || (!hint && shown) }), [scope.covered, scope.busy, hint, shown])

  const later = (next: boolean) => {
    clearTimeout(timer.current)
    if (next !== latest.current.open) timer.current = setTimeout(() => change(next), HOVER_DELAY)
  }
  useEffect(() => () => clearTimeout(timer.current), [])

  const phase = useTransition(shown, MOTION_MS)
  const [retained, setRetained] = useState(false)
  if (!unmountOnExit && shown && !retained) setRetained(true)
  const visible = phase !== 'exited'
  const opened = visible || shown || (!unmountOnExit && retained)
  const [round, setRound] = useState(0)
  const [wasShown, setWasShown] = useState(shown)
  if (unmountOnExit === true && shown !== wasShown) {
    setWasShown(shown)
    if (shown) setRound(round + 1)
  }
  const holder = useMountPoint(opened && !inline, container)

  const anchor = useRef<HTMLElement | null>(null)
  const [openAnchor, setOpenAnchor] = useState<HTMLElement | null>(null)
  const [floating, setFloating] = useState<HTMLElement | null>(null)
  const [arrowEl, setArrowEl] = useState<HTMLElement | null>(null)
  const [pos, setPos] = useState<Position | null>(null)

  useLayoutEffect(() => {
    const reference = anchor.current
    if (!visible || !reference || !floating) return
    let alive = true
    let revision = 0
    let pending = false
    const update = () => {
      revision++
      if (pending) return
      pending = true
      queueMicrotask(() => {
        pending = false
        if (!alive) return
        const request = revision
        const bounds: { width?: number; height?: number } = {}
        const middleware = [
          offset(gap),
          flip({ padding: EDGE_PADDING, fallbackStrategy: 'bestFit' }),
          shift({ padding: EDGE_PADDING }),
          sizeMiddleware({
            padding: EDGE_PADDING,
            apply({ availableWidth, availableHeight, elements }) {
              if (!alive || request !== revision) return
              bounds.width = availableWidth > 0 ? Math.max(80, Math.floor(availableWidth)) : undefined
              bounds.height = availableHeight > 0 ? Math.max(72, Math.floor(availableHeight)) : undefined
              if (bounds.width !== undefined) elements.floating.style.setProperty('--lark-popup-max-width', `${bounds.width}px`)
              else elements.floating.style.removeProperty('--lark-popup-max-width')
              if (bounds.height !== undefined) elements.floating.style.setProperty('--lark-popup-max-height', `${bounds.height}px`)
              else elements.floating.style.removeProperty('--lark-popup-max-height')
            },
          }),
          ...(arrowEl ? [arrowMiddleware({ element: arrowEl, padding: ARROW_PADDING })] : []),
          hideMiddleware(),
        ]
        void computePosition(reference, floating, {
          placement: toFloating(placement), strategy: 'absolute', platform: measured, middleware,
        }).then(({ x, y, placement: actual, middlewareData }) => {
          if (!alive || request !== revision) return
          const a = middlewareData.arrow
          const vertical = actual.startsWith('top') || actual.startsWith('bottom')
          const refRect = reference.getBoundingClientRect()
          const hasLayout =
            (refRect.width > 0 || refRect.height > 0) &&
            (document.documentElement.clientHeight > 0 || document.documentElement.clientWidth > 0)
          const hidden = hasLayout && !!middlewareData.hide?.referenceHidden
          const next: Position = {
            x: Math.round(x),
            y: Math.round(y),
            placement: actual,
            arrow: a ? Math.round((vertical ? a.x ?? 0 : a.y ?? 0) + ARROW_LONG / 2) : undefined,
            width: matchWidth ? boxSize(reference).width : 0,
            maxWidth: bounds.width,
            maxHeight: bounds.height,
            hidden,
          }
          setPos((p) =>
            p &&
            p.x === next.x &&
            p.y === next.y &&
            p.placement === next.placement &&
            p.arrow === next.arrow &&
            p.width === next.width &&
            p.maxWidth === next.maxWidth &&
            p.maxHeight === next.maxHeight &&
            p.hidden === next.hidden
              ? p
              : next,
          )
        })
      })
    }
    const ancestors = new Set([...getOverflowAncestors(reference), ...getOverflowAncestors(floating)])
    for (const el of ancestors) {
      el.addEventListener('scroll', update, { passive: true })
      el.addEventListener('resize', update)
    }
    const stop = autoUpdate(reference, floating, update, { ancestorScroll: false, ancestorResize: false })
    return () => {
      alive = false
      for (const el of ancestors) {
        el.removeEventListener('scroll', update)
        el.removeEventListener('resize', update)
      }
      stop()
    }
  }, [visible, openAnchor, floating, arrowEl, placement, gap, matchWidth])

  const inside = useRef<Event | null>(null)
  const markInside = (e: SyntheticEvent) => {
    inside.current = e.nativeEvent
  }
  const panel = useRef(floating)
  panel.current = floating
  useEffect(() => {
    if (!shown) return
    const doc = anchor.current?.ownerDocument ?? document
    const me = hint ? null : openLayer({ doc, restore: anchor.current, panel: () => panel.current, takesFocus: false })
    const onDown = (e: globalThis.PointerEvent) => {
      if (inside.current !== e) change(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (!closeOnEscape || e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || (me && !isTopLayer(me))) return
      e.preventDefault()
      change(false)
    }
    doc.addEventListener('pointerdown', onDown)
    doc.addEventListener('keydown', onKey, true)
    return () => {
      doc.removeEventListener('pointerdown', onDown)
      doc.removeEventListener('keydown', onKey, true)
      if (me) closeLayer(me)
    }
  }, [shown, change, closeOnEscape, openAnchor, hint])

  const triggerRef = useCallback((el: HTMLElement | null) => {
    anchor.current = el
    if (latest.current.open) setOpenAnchor(el)
  }, [])

  const render: Popup['render'] = (trigger, content, root = {}) => {
    const t = trigger as ReactElement<TriggerProps>
    const p = t.props
    const click = hasTrigger('click') && !disabled
    const focus = hasTrigger('focus') && !disabled
    const element = cloneElement(t, {
      className: cx(p.className, shown && openClass) || undefined,
      onPointerDown: shown ? chain(p.onPointerDown, markInside) : p.onPointerDown,
      ...(hasTrigger('hover') && !disabled
        ? hint
          ? {
              onPointerEnter: chain(p.onPointerEnter, (e: PointerEvent) => e.pointerType !== 'touch' && later(true)),
              onPointerLeave: chain(p.onPointerLeave, () => later(false)),
            }
          : { onMouseEnter: chain(p.onMouseEnter, () => later(true)), onMouseLeave: chain(p.onMouseLeave, () => later(false)) }
        : null),
      ...(click ? { onClick: chain(p.onClick, () => change(!latest.current.open)) } : null),
      ...(focus
        ? {
            onFocus: chain(p.onFocus, (e: FocusEvent) => (!hint || (e.target as Element).matches(':focus-visible')) && change(true)),
            onBlur: chain(p.onBlur, () => change(false)),
          }
        : null),
      ...(focus && !click && !hint && p.role === 'button' && !p.disabled
        ? {
            onKeyDown: chain(p.onKeyDown, (e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              if (e.defaultPrevented || isImeEvent(e) || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
              const el = e.currentTarget
              if (e.target !== el || el.isContentEditable || el.matches('button, a[href], input, textarea, select, [contenteditable], [aria-disabled="true"]')) return
              e.preventDefault()
              change(true)
            }),
          }
        : null),
    })

    const bound = (
      <Scope.Provider value={inner}>
        <TriggerElement element={element} anchor={triggerRef} />
      </Scope.Provider>
    )
    if (!opened) return bound

    const actual = pos?.placement ?? toFloating(placement)
    const side = actual.split('-')[0] as Side
    const vertical = side === 'top' || side === 'bottom'
    const arrowSide = OPPOSITE[side]
    const [w, h] = vertical ? [ARROW_LONG, ARROW_SHORT] : [ARROW_SHORT, ARROW_LONG]
    const center = pos?.arrow ?? 0

    const style = {
      ...(matchWidth && pos ? { minWidth: pos.width } : null),
      ...(pos ? { left: pos.x, top: pos.y } : !inline ? { left: 0, top: 0 } : null),
      ...(pos?.maxWidth !== undefined ? { '--lark-popup-max-width': `${pos.maxWidth}px` } : null),
      ...(pos?.maxHeight !== undefined ? { '--lark-popup-max-height': `${pos.maxHeight}px` } : null),
      ...(pos?.hidden ? { visibility: 'hidden', pointerEvents: 'none' } : null),
      ...(shown ? null : { pointerEvents: 'none' }),
      ...root.style,
    } as CSSProperties
    const box = (
      <div
        {...root}
        ref={setFloating}
        className={cx(
          prefix,
          root.className,
          `${prefix}-placement-${fromFloating(actual, /Center$/.test(placement))}`,
          phase === 'exited' && `${prefix}-hidden`,
          motionClass(motion, phase),
        )}
        style={style}
        onPointerDown={chain(root.onPointerDown, markInside)}
        onMouseEnter={hasTrigger('hover') ? chain(root.onMouseEnter, () => later(true)) : root.onMouseEnter}
        onMouseLeave={hasTrigger('hover') ? chain(root.onMouseLeave, () => later(false)) : root.onMouseLeave}
      >
        <Scope.Provider value={FREE}>
          <Fragment key={round}>{content}</Fragment>
        </Scope.Provider>
        {arrow && (
          <div
            ref={setArrowEl}
            className={`${prefix}__arrow ${prefix}__arrow-${arrowSide}`}
            style={{ ...(vertical ? { left: center } : { top: center }), width: w, height: h }}
          >
            <svg className={`${prefix}__arrow__streamline`} style={{ position: 'absolute', left: 0, top: 0 }} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
              <path className={`${prefix}__arrow__streamline__content`} d={ARROW_PATH[arrowSide]} />
            </svg>
          </div>
        )}
      </div>
    )

    if (inline) {
      return (
        <>
          {bound}
          {box}
        </>
      )
    }
    return (
      <>
        {bound}
        {holder && createPortal(<div>{box}</div>, holder)}
      </>
    )
  }

  const contains: Popup['contains'] = (node) =>
    node instanceof Node && [anchor.current, panel.current].some((el) => !!el?.contains(node))

  return { open: shown, setOpen: change, contains, render }
}
