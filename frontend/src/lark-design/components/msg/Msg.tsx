import { Children, Fragment, isValidElement, useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterTransitionFrame } from '../../useTransition'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'

export type MsgPlacement = 'top' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight'

/** 进场、退场各走 0.4 秒，和飞书样式表里消息这一格高度、下外边距的过渡一样长。 */
const DURATION = 400

export interface MsgProps {
  /** 放在窗口哪里：顶上居中（默认）、四个角。 */
  placement?: MsgPlacement
  /** 顶上居中那个离窗口顶多远，飞书后台量到的是 32。四个角固定离边 16。 */
  top?: number
  /** 放进某个容器里、跟着容器走，而不是贴着整个窗口（容器自己要 position: relative）。 */
  sticky?: boolean
  /** 每条消息进出场的类名前缀：通知用 notification-animation（默认），提示用 toast--animation。 */
  animation?: string
  className?: string
  style?: CSSProperties
  /** 每条消息，各自带 key；拿掉一条，它会先走完退场再消失。 */
  children?: ReactNode
}

type Shown = { key: string; element: ReactElement; leaving: boolean }

/** 新的 children 和正在显示的合到一起：还在的换成新内容，没了的标成退场中，新来的排到最后。 */
function merge(shown: Shown[], incoming: ReactElement[]): Shown[] {
  const byKey = new Map(incoming.map((element) => [element.key!, element]))
  const kept = shown.map((s) => (byKey.has(s.key) ? { ...s, element: byKey.get(s.key)!, leaving: false } : { ...s, leaving: true }))
  const known = new Set(shown.map((s) => s.key))
  return [...kept, ...incoming.filter((element) => !known.has(element.key!)).map((element) => ({ key: element.key!, element, leaving: false }))]
}

/**
 * 弹出消息的容器：一个位置一个，固定在窗口顶上或四个角，消息一条条往下排，进出场带动效。
 * 飞书后台的提示和通知都放在这里面；没有消息时它是空的。要在任意地方弹一条，用 openMsg。
 */
export const Msg: (props: MsgProps) => ReactElement = Messages

function Messages({ placement = 'top', top = placement === 'top' ? 32 : undefined, sticky, animation = 'notification-animation', className, style, children, onEmpty }: MsgProps & { onEmpty?: () => void }) {
  const incoming = () => Children.toArray(children).filter(isValidElement)
  const [shown, setShown] = useState<Shown[]>(() => incoming().map((element) => ({ key: element.key!, element, leaving: false })))
  const [last, setLast] = useState(children)
  // children 变了就当场合并（React 推荐的“跟着上一次的值算”的写法），不多渲染一轮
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
      // 飞书把离顶的距离写在元素上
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

/**
 * 一条消息外面那一格。进场：先挂 -enter，下一帧换 -enter-active，走完换 -enter-done；
 * 退场：先把当前高度写死、挂 -exit，下一帧高度改成 0、换 -exit-active，样式表里的高度过渡就把它收起来，走完再拿掉。
 */
function MsgItem({ animation, leaving, onLeft, children }: { animation: string; leaving: boolean; onLeft: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<Phase>('enter')
  const [height, setHeight] = useState<number>()
  const left = useRef(onLeft)
  left.current = onLeft

  useEffect(() => {
    // 读一下尺寸，让浏览器先把 -enter 的样子算出来，换 -enter-active 时过渡才会动
    void ref.current?.offsetHeight
    setPhase('enter-active')
    // 进场没走完就开始退场的（比如一闪而过的载入提示），不能再把它改回进场完成，不然退到一半又亮回来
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
      // 退到一半又被加回来：恢复原样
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

// ---------- 在任意地方弹一条 ----------

type Hub = { root: Root; release: () => void; items: { key: number; content: ReactNode }[]; props: MsgProps }
const hubs = new Map<string, Hub>()
let nextKey = 0

export interface OpenMsgOptions {
  placement?: MsgPlacement
  /** 多少毫秒后自己收起，默认 3000；0 是不自己收，等调用返回的关闭函数。 */
  duration?: number
  /** 同 Msg 的 animation。 */
  animation?: string
}

/**
 * 弹一条消息，返回关掉它的函数。每个位置第一次用时在页面最外层挂一个 Msg（和飞书后台一样是 body 下面单独一层），以后都往里加。
 */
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
    hub = { root, release, items: [], props: { placement, animation } }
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
    if (!h.items.some((item) => item.key === key)) return
    h.items = h.items.filter((item) => item.key !== key)
    render()
  }
  if (duration > 0) timer = setTimeout(close, duration)
  return close
}
