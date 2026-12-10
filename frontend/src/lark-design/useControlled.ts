import { useCallback, useState } from 'react'

/** 受控和不受控两种用法合成一个：外面传了值就听外面的，没传就自己记。 */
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
