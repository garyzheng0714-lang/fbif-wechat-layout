import { useLayoutEffect, useRef, useState } from 'react'

/** 一次打开只允许一个待确认操作，关掉或卸载后忽略这个操作的迟到结果。 */
export function useConfirmAction(open: boolean) {
  const pending = useRef<symbol>(undefined)
  const [busy, setBusy] = useState<'ok' | 'cancel' | null>(null)
  useLayoutEffect(() => {
    setBusy(null)
    return () => { pending.current = undefined }
  }, [open])

  const run = async (action: 'ok' | 'cancel', callback?: () => unknown, close?: () => void) => {
    if (!open || pending.current) return
    const token = Symbol()
    pending.current = token
    let succeeded = false
    try {
      const result = callback?.()
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        setBusy(action)
        await result
      }
      succeeded = true
    } catch {
      return
    } finally {
      if (pending.current === token) {
        pending.current = undefined
        setBusy(null)
        if (succeeded) close?.()
      }
    }
  }
  return { busy, run }
}
