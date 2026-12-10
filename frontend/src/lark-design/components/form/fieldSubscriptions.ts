import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react'

export function fieldSubscriptions() {
  const listeners = new Map<string, Set<() => void>>()
  return {
    subscribe(name: string, listener: () => void) {
      let set = listeners.get(name)
      if (!set) {
        set = new Set()
        listeners.set(name, set)
      }
      set.add(listener)
      return () => {
        set.delete(listener)
        if (!set.size) listeners.delete(name)
      }
    },
    notify(name: string) {
      listeners.get(name)?.forEach(listener => listener())
    },
  }
}

const idle = () => {}
export function useFieldSnapshot<T>(source: ReturnType<typeof fieldSubscriptions> | undefined, name: string | undefined, read: () => T) {
  const subscribe = useCallback((listener: () => void) => name !== undefined && source ? source.subscribe(name, listener) : idle, [source, name])
  return useSyncExternalStore(subscribe, read, read)
}

export function useGroupSelection(values: readonly string[]) {
  const [group] = useState(() => ({
    subscriptions: fieldSubscriptions(),
    values,
    checked: new Set(values),
  }))
  useLayoutEffect(() => {
    if (values === group.values) return
    const previous = group.checked
    const next = new Set(values)
    group.values = values
    group.checked = next
    for (const key of previous) if (!next.has(key)) group.subscriptions.notify(key)
    for (const key of next) if (!previous.has(key)) group.subscriptions.notify(key)
  }, [values, group])
  return group
}
