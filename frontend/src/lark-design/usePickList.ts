import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { LIST_GLIDE, useGlide } from './useGlide'
import { isImeEvent } from './useInputWidth'
import { moveKey, scrollIntoContainer, usePopupListRef, type PopupListMemory } from './useListNav'
import { useVirtual } from './useVirtual'

const GLIDE = { ...LIST_GLIDE, tag: 'div' } as const

export interface PickItem {
  value: string
  disabled?: boolean
}

export interface PickListOptions<T extends PickItem> {
  items: readonly T[]
  open: boolean
  setOpen: (open: boolean) => void
  filter: (items: readonly T[], query: string) => readonly T[]
  preferred?: string
  rowHeight: number
  gap: number
  listHeight: number
  rowSelector: string
  onPick: (item: T) => void
}

export interface PickList<T extends PickItem> {
  search: string
  setSearch: (search: string) => void
  type: (search: string) => void
  shown: readonly T[]
  active: string | undefined
  setActive: (value: string) => void
  activeIndex: number
  win: { enabled: boolean; start: number; end: number; before: number; after: number }
  glideLayer: ReactNode
  menuRef: (node: HTMLDivElement | null) => (() => void) | undefined
  listId: string
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => boolean
}

const firstEnabled = <T extends PickItem>(items: readonly T[]) => items.find((item) => !item.disabled)?.value

export function usePickList<T extends PickItem>({ items, open, setOpen, filter, preferred, rowHeight, gap, listHeight, rowSelector, onPick }: PickListOptions<T>): PickList<T> {
  const [search, setSearch] = useState('')
  const [frozen, setFrozen] = useState('')
  const firstActive = () => preferred ?? firstEnabled(items)
  const [active, setActive] = useState<string | undefined>(() => (open ? firstActive() : undefined))
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setActive(firstActive())
    else {
      setFrozen(search)
      setSearch('')
      setActive(undefined)
    }
  }

  const query = open ? search : frozen
  const shown = useMemo(() => filter(items, query), [filter, items, query])
  const nav = useMemo(() => shown.map((item) => ({ key: item.value, disabled: item.disabled })), [shown])
  const win = useVirtual(shown.length, rowHeight, { gap, height: listHeight })
  const glide = useGlide(GLIDE)
  const attachVirtual = win.ref
  const attachGlide = glide.ref
  const menuEl = useRef<HTMLDivElement | null>(null)
  const memory = useRef<PopupListMemory>({})
  const pendingScroll = useRef<string | undefined>(undefined)
  const attachMenu = useCallback(
    (node: HTMLDivElement | null) => {
      menuEl.current = node
      attachVirtual?.(node)
      attachGlide(node)
    },
    [attachVirtual, attachGlide],
  )
  const menuRef = usePopupListRef(memory.current, attachMenu)
  const listId = useId()
  const activeIndex = useMemo(() => shown.findIndex((item) => item.value === active), [active, shown])
  const { reveal } = win
  const previousSearch = useRef(search)
  const wasOpenForScroll = useRef(false)

  useLayoutEffect(() => {
    const filtered = search !== previousSearch.current
    previousSearch.current = search
    const justOpened = open && !wasOpenForScroll.current
    wasOpenForScroll.current = open
    if (!open) {
      pendingScroll.current = undefined
      return
    }
    let current = active
    if (filtered && !shown.some((item) => item.value === active)) {
      const next = firstEnabled(shown)
      if (next !== undefined) {
        current = next
        setActive(next)
      }
    }
    if (win.enabled) {
      if (win.ready && (filtered || memory.current.top === undefined)) reveal(Math.max(0, shown.findIndex((item) => item.value === current)))
      return
    }
    const target = pendingScroll.current ?? (filtered || (justOpened && memory.current.top === undefined) ? current : undefined)
    pendingScroll.current = undefined
    if (target === undefined || !menuEl.current) return
    const idx = shown.findIndex((item) => item.value === target)
    if (idx < 0) return
    scrollIntoContainer(menuEl.current, menuEl.current.querySelectorAll<HTMLElement>(rowSelector)[idx] ?? null)
  }, [open, search, shown, active, win.ready, win.enabled, reveal, rowSelector])

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeEvent(e)) return true
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        return true
      }
      const next = moveKey(nav, active, e.key === 'ArrowDown' ? 'next' : 'prev')
      if (next !== undefined) {
        setActive(next)
        if (win.enabled) reveal(shown.findIndex((item) => item.value === next))
        else pendingScroll.current = next
      }
      return true
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const item = shown.find((x) => x.value === active && !x.disabled)
      if (open && item) onPick(item)
      else setOpen(!open)
      return true
    }
    return false
  }

  const type = (next: string) => {
    setSearch(next)
    if (!open) setOpen(true)
  }

  return {
    search,
    setSearch,
    type,
    shown,
    active,
    setActive,
    activeIndex,
    win,
    glideLayer: glide.layer,
    menuRef,
    listId,
    onKeyDown,
  }
}
