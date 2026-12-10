import { useRef, useState, type KeyboardEvent } from 'react'
import { boxSize } from './boxSize'
import { useIsomorphicLayoutEffect } from './useIsomorphicLayoutEffect'

export const isImeEvent = (event: KeyboardEvent) => event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229

export function useTypedWidth(enabled: boolean, text: string) {
  const measure = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(6)
  useIsomorphicLayoutEffect(() => {
    if (!enabled || !measure.current) return
    setWidth(Math.ceil(boxSize(measure.current).width) + 2)
  }, [enabled, text])
  return { measure, width }
}
