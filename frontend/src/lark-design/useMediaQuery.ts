import { useCallback, useSyncExternalStore } from 'react'

/** 窗口现在合不合这条媒体查询，变了就重画；服务端渲染时当不合（按宽屏出）。 */
export function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () => matchMedia(query).matches, () => false)
}
