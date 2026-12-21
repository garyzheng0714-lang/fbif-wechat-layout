import { useRef } from 'react'
import { useIsomorphicLayoutEffect } from './useIsomorphicLayoutEffect'

export function usePointerDrag(enabled: boolean) {
  const stop = useRef<(cancelled?: boolean) => void>(undefined)
  useIsomorphicLayoutEffect(() => () => stop.current?.(true), [enabled])

  return (pointerId: number, move: (event: PointerEvent) => void, finish?: (completed: boolean) => void) => {
    if (!enabled) return
    stop.current?.()
    const controller = new AbortController()
    const options = { signal: controller.signal }
    const end = (completed: boolean) => {
      controller.abort()
      stop.current = undefined
      finish?.(completed)
    }
    stop.current = (cancelled) => {
      controller.abort()
      stop.current = undefined
      if (cancelled) finish?.(false)
    }
    window.addEventListener('pointermove', (event) => {
      if (event.pointerId === pointerId) move(event)
    }, options)
    window.addEventListener('pointerup', (event) => {
      if (event.pointerId === pointerId) end(true)
    }, options)
    window.addEventListener('pointercancel', (event) => {
      if (event.pointerId === pointerId) end(false)
    }, options)
    window.addEventListener('blur', () => end(false), options)
  }
}
