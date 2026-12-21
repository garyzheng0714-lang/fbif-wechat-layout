import { useEffect, useRef, useState } from 'react'
import { useIsomorphicLayoutEffect } from './useIsomorphicLayoutEffect'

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

export interface TransitionTimeout {
  appear: number
  enter: number
  exit: number
}

const nextFrame = new Set<() => void>()
let frame: number | undefined

export function afterTransitionFrame(activate: () => void) {
  nextFrame.add(activate)
  frame ??= requestAnimationFrame(() => {
    frame = undefined
    const ready = [...nextFrame]
    nextFrame.clear()
    void document.body?.offsetHeight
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

export function useTransition(show: boolean, timeout: TransitionTimeout, onExited?: () => void): TransitionPhase {
  const [phase, setPhase] = useState<TransitionPhase>(show ? 'appear-done' : 'exited')
  const [last, setLast] = useState(show)
  const latest = useRef({ timeout, onExited })
  latest.current = { timeout, onExited }
  useIsomorphicLayoutEffect(() => {
    if (show) setPhase('appear')
    else latest.current.onExited?.()
  }, [])
  if (show !== last) {
    setLast(show)
    setPhase(show ? (phase === 'exited' ? 'appear' : 'enter') : phase === 'exited' ? 'exited' : 'exit')
  }

  useEffect(() => {
    if (phase === 'appear' || phase === 'enter' || phase === 'exit') {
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
