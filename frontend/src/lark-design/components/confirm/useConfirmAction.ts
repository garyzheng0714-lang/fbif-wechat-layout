import { useRef, useState } from 'react'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'

type Action = 'ok' | 'cancel'

export function useConfirmAction(open: boolean) {
  const session = useRef<symbol>(undefined)
  const pending = useRef<Action | null>(null)
  const [busy, setBusy] = useState<Action | null>(null)
  useIsomorphicLayoutEffect(() => {
    if (open) {
      session.current = Symbol()
      setBusy(pending.current)
    }
    return () => { session.current = undefined }
  }, [open])

  const run = async (action: Action, callback?: () => unknown, close?: () => void) => {
    const started = session.current
    if (!started || pending.current) return
    pending.current = action
    try {
      const result = callback?.()
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        if (session.current) setBusy(action)
        await result
      }
    } catch {
      return
    } finally {
      pending.current = null
      if (session.current) setBusy(null)
    }
    if (session.current === started) close?.()
  }

  return { busy, pending, run }
}
