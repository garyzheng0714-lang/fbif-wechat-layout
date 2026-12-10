import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/**
 * 进出场走到哪一步。和飞书一样按 react-transition-group 的规矩走：
 * 一挂上就显示的叫 appear（出现），退场途中又打开的叫 enter（进场），关上叫 exit（退场），走完退场是 exited（该从页面拿掉了）。
 */
export type TransitionPhase =
  | 'appear'
  | 'appear-active'
  | 'appear-done'
  | 'enter'
  | 'enter-active'
  | 'enter-done'
  | 'exit'
  | 'exit-active'
  | 'exited'

/** 出现、进场、退场各走多少毫秒。 */
export interface TransitionTimeout {
  appear: number
  enter: number
  exit: number
}

// 同一帧开始动的弹层先一起确认起始样式，再一起换类名，只让浏览器结算一次布局。
const nextFrame = new Set<() => void>()
let frame: number | undefined
export function afterTransitionFrame(activate: () => void) {
  nextFrame.add(activate)
  frame ??= requestAnimationFrame(() => {
    frame = undefined
    const ready = [...nextFrame]
    nextFrame.clear()
    void document.body.offsetHeight
    for (const start of ready) start()
  })
  return () => {
    nextFrame.delete(activate)
    if (!nextFrame.size && frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
    }
  }
}

/**
 * 跟着 show 走完一整套进出场：show 变 true 先挂 -appear（或 -enter），下一帧换成 -active 开始过渡，时长到了换 -done；
 * show 变 false 走 -exit、-exit-active，时长到了变成 exited，调 onExited。返回当前这一步，配 transitionClass 用。
 * 从页面上拿掉之后再打开算“出现”，和飞书量到的一样（打开后身上是 -appear-done 加 -enter-done）。
 * 一挂上就显示的，第一次渲染给走完的样子（服务端和浏览器一样，水合对得上；pnpm structure 比的也是它），
 * 挂上页面后、画出来之前再从 -appear 开始走一遍出现的动效。服务端不跑这一步。
 */
export function useTransition(show: boolean, timeout: TransitionTimeout, onExited?: () => void): TransitionPhase {
  const [phase, setPhase] = useState<TransitionPhase>(show ? 'appear-done' : 'exited')
  const [last, setLast] = useState(show)
  useLayoutEffect(() => {
    // 只在挂上时走一次
    if (show) setPhase('appear')
  }, [])
  // show 变了当场换步骤（React 推荐的“跟着上一次的值算”的写法），不多渲染一轮
  if (show !== last) {
    setLast(show)
    setPhase(show ? (phase === 'exited' ? 'appear' : 'enter') : phase === 'exited' ? 'exited' : 'exit')
  }
  const latest = useRef({ timeout, onExited })
  latest.current = { timeout, onExited }

  useEffect(() => {
    if (phase === 'appear' || phase === 'enter' || phase === 'exit') {
      // 等一帧，元素这时已经在页面上（弹窗外面那层 Portal 是挂上之后才渲染里面的）；
      // 先逼浏览器把起始样子算出来，再换 -active，过渡才会动
      return afterTransitionFrame(() => setPhase(`${phase}-active`))
    }
    if (phase === 'appear-active' || phase === 'enter-active' || phase === 'exit-active') {
      const kind = phase.slice(0, -'-active'.length) as 'appear' | 'enter' | 'exit'
      const timer = setTimeout(() => {
        if (kind !== 'exit') return setPhase(`${kind}-done`)
        setPhase('exited')
        latest.current.onExited?.()
      }, latest.current.timeout[kind])
      return () => clearTimeout(timer)
    }
  }, [phase])

  return phase
}

/** 某一步该挂的类名，和 react-transition-group 一样：-active 时连着起始那个类一起挂，出现走完时 -appear-done 和 -enter-done 一起挂。 */
export function transitionClass(prefix: string, phase: TransitionPhase): string {
  switch (phase) {
    case 'appear-active':
    case 'enter-active':
    case 'exit-active':
      return `${prefix}-${phase.slice(0, -'-active'.length)} ${prefix}-${phase}`
    case 'appear-done':
      return `${prefix}-appear-done ${prefix}-enter-done`
    case 'exited':
      return `${prefix}-exit-done`
    default:
      return `${prefix}-${phase}`
  }
}
