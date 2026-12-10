import { useCallback, useState } from 'react'

export function useControlled<T>(controlled: T | undefined, initial: T, onChange?: (next: T) => void) {
  const [inner, setInner] = useState(initial)
  const value = controlled !== undefined ? controlled : inner
  const owned = controlled === undefined
  const set = useCallback((next: T) => {
    if (owned) setInner(next)
    onChange?.(next)
  }, [owned, onChange])
  return [value, set] as const
}
