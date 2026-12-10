import { useCallback, useSyncExternalStore } from 'react'

const REDUCE_QUERY = '(prefers-reduced-motion: reduce)'
const TOUCH_QUERY = '(hover: none)'
const cache = new WeakMap<typeof window.matchMedia, Map<string, MediaQueryList>>()

function queryList(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  const fn = window.matchMedia
  let bucket = cache.get(fn)
  if (!bucket) {
    bucket = new Map()
    cache.set(fn, bucket)
  }
  let list = bucket.get(query)
  if (!list) {
    list = fn.call(window, query)
    bucket.set(query, list)
  }
  return list
}

export function prefersReducedMotion(): boolean {
  return queryList(REDUCE_QUERY)?.matches ?? false
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = queryList(query)
      if (!list) return () => {}
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query],
  )
  const snapshot = useCallback(() => queryList(query)?.matches ?? false, [query])
  return useSyncExternalStore(subscribe, snapshot, () => false)
}

export const useReducedMotion = () => useMediaQuery(REDUCE_QUERY)

export const useTouch = () => useMediaQuery(TOUCH_QUERY)
