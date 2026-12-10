import { useCallback, useEffect, useRef, useState } from 'react'
import { closeLayer, isTopLayer, openLayer, type Layer } from './layers'

interface ScrollLock {
  count: number
  overflow: string
  paddingRight: string
}

const scrollLocks = new WeakMap<Document, ScrollLock>()

function lockScroll(doc: Document) {
  const body = doc.body
  if (!body) return
  const existing = scrollLocks.get(doc)
  if (existing && existing.count > 0) {
    existing.count++
    return
  }
  const state: ScrollLock = { count: 1, overflow: body.style.overflow, paddingRight: body.style.paddingRight }
  scrollLocks.set(doc, state)
  const win = doc.defaultView
  const bar = win ? win.innerWidth - doc.documentElement.clientWidth : 0
  if (bar > 0) {
    const pad = parseFloat(win?.getComputedStyle(body).paddingRight ?? '0') || 0
    body.style.paddingRight = `${pad + bar}px`
  }
  body.style.overflow = 'hidden'
}

function unlockScroll(doc: Document) {
  const state = scrollLocks.get(doc)
  if (!state) return
  state.count = Math.max(0, state.count - 1)
  if (state.count > 0) return
  scrollLocks.delete(doc)
  if (!doc.body) return
  doc.body.style.overflow = state.overflow
  doc.body.style.paddingRight = state.paddingRight
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

function trap(e: KeyboardEvent, panel: HTMLElement) {
  const items = panel.querySelectorAll<HTMLElement>(FOCUSABLE)
  const visibleEdge = (fromStart: boolean) => {
    for (let i = fromStart ? 0 : items.length - 1; i >= 0 && i < items.length; i += fromStart ? 1 : -1) {
      if (items[i].getClientRects().length) return items[i]
    }
  }
  const edge = visibleEdge(e.shiftKey)
  if (!edge) {
    e.preventDefault()
    panel.focus()
    return
  }
  const active = panel.ownerDocument.activeElement
  if (active === edge || !panel.contains(active) || (e.shiftKey && active === panel)) {
    e.preventDefault()
    visibleEdge(!e.shiftKey)?.focus()
  }
}

export interface OverlayOptions {
  trapFocus?: boolean
}

export function useOverlay(open: boolean, onClose: (() => void) | undefined, { trapFocus = false }: OverlayOptions = {}) {
  const panel = useRef<HTMLElement | null>(null)
  const layer = useRef<Layer | null>(null)
  const [doc, setDoc] = useState<Document | null>(() => (typeof document !== 'undefined' ? document : null))
  const latest = useRef({ open, onClose, trapFocus })
  latest.current = { open, onClose, trapFocus }

  const focusPanel = useCallback(() => {
    const el = panel.current
    if (!el) return
    const owner = el.ownerDocument
    if (latest.current.open && layer.current && isTopLayer(layer.current) && !el.contains(owner.activeElement)) {
      el.focus({ preventScroll: true })
    }
  }, [])

  const setPanel = useCallback(
    (el: HTMLElement | null) => {
      if (!el && layer.current) return
      panel.current = el
      if (el && el.ownerDocument !== doc) setDoc(el.ownerDocument)
      focusPanel()
    },
    [doc, focusPanel],
  )

  useEffect(() => {
    if (!open || !doc) return
    const active = doc.activeElement
    const restore = active && typeof (active as HTMLElement).focus === 'function' ? (active as HTMLElement) : null
    const me = openLayer({
      restore,
      panel: () => panel.current,
      takesFocus: true,
      doc,
    })
    layer.current = me
    lockScroll(doc)
    focusPanel()
    const onKey = (e: KeyboardEvent) => {
      if (!isTopLayer(me) || e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      const { onClose, trapFocus } = latest.current
      if (e.key === 'Escape' && onClose) {
        e.preventDefault()
        onClose()
      } else if (e.key === 'Tab' && trapFocus && panel.current) trap(e, panel.current)
    }
    doc.addEventListener('keydown', onKey)
    return () => {
      doc.removeEventListener('keydown', onKey)
      layer.current = null
      unlockScroll(doc)
      closeLayer(me)
      if (!panel.current?.isConnected) panel.current = null
    }
  }, [open, doc, focusPanel])

  return setPanel
}
