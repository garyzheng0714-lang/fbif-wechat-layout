import { useState } from 'react'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'

export { useReducedMotion, useTouch } from '../../useMediaQuery'

export function useEnter(animate: boolean) {
  const [from, setFrom] = useState(animate)
  useIsomorphicLayoutEffect(() => {
    if (!from) return
    const frame = requestAnimationFrame(() => {
      void document.body?.getBoundingClientRect()
      setFrom(false)
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  return from
}
