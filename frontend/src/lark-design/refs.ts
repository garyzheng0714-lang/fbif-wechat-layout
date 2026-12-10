import { useMemo, type Ref, type RefCallback } from 'react'

function attach<T>(ref: Ref<T> | undefined, node: T) {
  if (typeof ref === 'function') {
    const cleanup = ref(node)
    return typeof cleanup === 'function' ? cleanup : () => ref(null)
  }
  if (ref) {
    ref.current = node
    return () => {
      ref.current = null
    }
  }
}

function clear<T>(ref: Ref<T> | undefined) {
  if (typeof ref === 'function') ref(null)
  else if (ref) ref.current = null
}

export function useJoinedRef<T>(first: Ref<T> | undefined, second: Ref<T> | undefined) {
  return useMemo<RefCallback<T>>(
    () => (node) => {
      if (node == null) {
        clear(second)
        clear(first)
        return
      }
      const releaseFirst = attach(first, node)
      const releaseSecond = attach(second, node)
      return () => {
        releaseSecond?.()
        releaseFirst?.()
      }
    },
    [first, second],
  )
}
