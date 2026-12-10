import { useLayoutEffect, useRef } from 'react'

/** 只跟随按下的那根指针。取消、失焦、禁用或卸载时解除整组监听。 */
export function usePointerDrag(enabled: boolean) {
  const stop = useRef<() => void>(undefined)
  useLayoutEffect(() => () => stop.current?.(), [enabled])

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
    stop.current = () => {
      controller.abort()
      stop.current = undefined
    }
    window.addEventListener('pointermove', event => { if (event.pointerId === pointerId) move(event) }, options)
    window.addEventListener('pointerup', event => { if (event.pointerId === pointerId) end(true) }, options)
    window.addEventListener('pointercancel', event => { if (event.pointerId === pointerId) end(false) }, options)
    window.addEventListener('blur', () => end(false), options)
  }
}
