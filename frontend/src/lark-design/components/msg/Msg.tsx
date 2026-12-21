import { Children, Fragment, isValidElement, useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterTransitionFrame } from '../../useTransition'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'

export type MsgPlacement = 'top' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight'

const DURATION = 400

export interface MsgProps {
  placement?: MsgPlacement
  top?: number
  sticky?: boolean
  animation?: string
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

type Shown = { key: string; element: ReactElement; leaving: boolean }

function merge(shown: Shown[], incoming: ReactElement[]): Shown[] {
  const byKey = new Map(incoming.map((element) => [element.key!, element]))
  const kept = shown.map((s) => (byKey.has(s.key) ? { ...s, element: byKey.get(s.key)!, leaving: false } : { ...s, leaving: true }))
  const known = new Set(shown.map((s) => s.key))
  return [...kept, ...incoming.filter((element) => !known.has(element.key!)).map((element) => ({ key: element.key!, element, leaving: false }))]
}

export const Msg: (props: MsgProps) => ReactElement = Messages

function Messages({ placement = 'top', top = placement === 'top' ? 32 : undefined, sticky, animation = 'notification-animation', className, style, children, onEmpty }: MsgProps & { onEmpty?: () => void }) {
  const incoming = () => Children.toArray(children).filter(isValidElement)
  const [shown, setShown] = useState<Shown[]>(() => incoming().map((element) => ({ key: element.key!, element, leaving: false })))
  const [last, setLast] = useState(children)
  if (children !== last) {
    setLast(children)
    setShown(merge(shown, incoming()))
  }

  useEffect(() => {
    if (!shown.length) onEmpty?.()
  }, [shown.length, onEmpty])

  return (
    <div
      className={cx('lark-msg-manager', `lark-msg-manager--${placement}`, sticky && 'lark-msg-manager--sticky', className)}
      style={top !== undefined ? { top, ...style } : style}
    >
      {shown.map((s) => (
        <MsgItem key={s.key} animation={animation} leaving={s.leaving} onLeft={() => setShown((list) => list.filter((x) => x.key !== s.key))}>
          {s.element}
        </MsgItem>
      ))}
    </div>
  )
}

type Phase = 'enter' | 'enter-active' | 'enter-done' | 'exit' | 'exit-active'

function MsgItem({ animation, leaving, onLeft, children }: { animation: string; leaving: boolean; onLeft: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<Phase>('enter')
  const [height, setHeight] = useState<number>()
  const left = useRef(onLeft)
  left.current = onLeft

  useEffect(() => {
    void ref.current?.offsetHeight
    setPhase('enter-active')
    const timer = setTimeout(() => setPhase((p) => (p === 'enter-active' ? 'enter-done' : p)), DURATION)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!leaving) return
    setHeight(ref.current ? boxSize(ref.current).height : undefined)
    setPhase('exit')
    const cancelFrame = afterTransitionFrame(() => {
      setHeight(0)
      setPhase('exit-active')
    })
    const timer = setTimeout(() => left.current(), DURATION)
    return () => {
      cancelFrame()
      clearTimeout(timer)
      setHeight(undefined)
      setPhase('enter-done')
    }
  }, [leaving])

  return (
    <div ref={ref} className={cx('lark-msg-manager-item', `${animation}-${phase}`)} style={height !== undefined ? { height } : undefined}>
      {children}
    </div>
  )
}

type Hub = { root: Root; holder: HTMLElement; release: () => void; items: { key: number; content: ReactNode }[]; props: MsgProps }
const hubs = new Map<string, Hub>()
const timers = new Set<ReturnType<typeof setTimeout>>()
let nextKey = 0

export interface OpenMsgOptions {
  placement?: MsgPlacement
  duration?: number
  animation?: string
}

export function openMsg(content: ReactNode, { placement = 'top', duration = 3000, animation = 'notification-animation' }: OpenMsgOptions = {}) {
  const id = `${animation}:${placement}`
  let hub = hubs.get(id)
  if (!hub) {
    const holder = document.createElement('div')
    document.body.appendChild(holder)
    const root = createRoot(holder)
    const release = () => queueMicrotask(() => {
      const current = hubs.get(id)
      if (current?.root !== root || current.items.length) return
      hubs.delete(id)
      root.unmount()
      holder.remove()
    })
    hub = { root, holder, release, items: [], props: { placement, animation } }
    hubs.set(id, hub)
  }
  const h = hub
  const render = () =>
    h.root.render(
      <Messages {...h.props} onEmpty={h.release}>
        {h.items.map((item) => (
          <Fragment key={item.key}>{item.content}</Fragment>
        ))}
      </Messages>,
    )
  const key = nextKey++
  h.items = [...h.items, { key, content }]
  render()
  let timer: ReturnType<typeof setTimeout> | undefined
  const close = () => {
    clearTimeout(timer)
    if (timer) timers.delete(timer)
    if (!h.items.some((item) => item.key === key)) return
    h.items = h.items.filter((item) => item.key !== key)
    render()
  }
  if (duration > 0) {
    timer = setTimeout(close, duration)
    timers.add(timer)
  }
  return close
}

export function closeAllMsg() {
  for (const timer of timers) clearTimeout(timer)
  timers.clear()
  for (const hub of hubs.values()) {
    hub.items = []
    hub.root.unmount()
    hub.holder.remove()
  }
  hubs.clear()
}
