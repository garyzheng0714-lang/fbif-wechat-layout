import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { spacerStyle, useVirtual } from '../../useVirtual'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { moveKey, type NavMove } from '../../useListNav'
import { Dialog } from '../dialog/Dialog'
import { Divider } from '../divider/Divider'
import { iconNode } from '../icon/icon'
import { Search } from '../search/Search'
import { ScrollArea } from '../scrollArea/ScrollArea'
import { Tag } from '../tag/Tag'
import { ariaShortcut, comboKey, formatShortcut, hasModifier, isMac, matchesShortcut, parseShortcut } from './shortcut'

const C = 'lark-command-menu'
export const COMMAND_MENU_WIDTH = 'min(540px, calc(100vw - 32px))'

export interface CommandMenuItem {
  key: string
  label: string
  icon?: ReactNode
  shortcut?: string
  keywords?: string[]
  disabled?: boolean
  onSelect?: () => void
}

export interface CommandMenuGroup {
  label?: string
  items: CommandMenuItem[]
}

export interface CommandMenuProps {
  groups: CommandMenuGroup[]
  onSelect?: (item: CommandMenuItem) => void
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  shortcut?: string | null
  placeholder?: string
  emptyText?: ReactNode
  title?: string
  className?: string
  style?: CSSProperties
}

const mounted: { combo: string; isOpen: () => boolean }[] = []

const isEditable = (target: EventTarget | null) => {
  const el = target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

export function CommandMenu({
  groups,
  onSelect,
  open,
  defaultOpen = false,
  onOpenChange,
  shortcut = 'mod+k',
  placeholder = '搜索',
  emptyText = '无搜索结果',
  title = '快捷搜索',
  className,
  style,
}: CommandMenuProps) {
  const [isOpen, setOpen] = useControlled(open, defaultOpen, onOpenChange)
  const latest = useRef({ isOpen, setOpen })
  useLayoutEffect(() => {
    latest.current = { isOpen, setOpen }
  })

  useEffect(() => {
    const parsed = shortcut ? parseShortcut(shortcut) : undefined
    if (!parsed?.key) return
    const entry = { combo: comboKey(parsed), isOpen: () => latest.current.isOpen }
    mounted.push(entry)
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.repeat || e.defaultPrevented || e.isComposing || !matchesShortcut(e, parsed)) return
      if (!hasModifier(parsed) && isEditable(e.target)) return
      const peers = mounted.filter((m) => m.combo === entry.combo)
      if ((peers.find((m) => m.isOpen()) ?? peers.at(-1)) !== entry) return
      e.preventDefault()
      latest.current.setOpen(!latest.current.isOpen)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      mounted.splice(mounted.indexOf(entry), 1)
    }
  }, [shortcut])

  const opens = useRef(0)
  const wasOpen = useRef(false)
  if (isOpen && !wasOpen.current) opens.current++
  wasOpen.current = isOpen

  const id = useId()
  const titleId = `${id}-title`
  return (
    <Dialog open={isOpen} onClose={() => setOpen(false)} size="sm" centered={false} width={COMMAND_MENU_WIDTH} aria-labelledby={titleId} className={cx(C, className)} style={style}>
      <h2 id={titleId} className={`${C}__title`}>
        {title}
      </h2>
      <Panel
        key={opens.current}
        id={id}
        titleId={titleId}
        groups={groups}
        placeholder={placeholder}
        emptyText={emptyText}
        onPick={(item) => {
          item.onSelect?.()
          onSelect?.(item)
          setOpen(false)
        }}
      />
    </Dialog>
  )
}

interface PanelProps {
  id: string
  titleId: string
  groups: CommandMenuGroup[]
  placeholder: string
  emptyText: ReactNode
  onPick: (item: CommandMenuItem) => void
}

function Panel({ id, titleId, groups, placeholder, emptyText, onPick }: PanelProps) {
  const listId = `${id}-list`
  const optionId = (index: number) => `${id}-option-${index}`
  const mac = isMac()

  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const composing = useRef(false)

  const sections = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const hit = (item: CommandMenuItem) => {
      const hay = [item.label, ...(item.keywords ?? [])].join(' ').toLowerCase()
      return words.every((w) => hay.includes(w))
    }
    let index = 0
    return groups.map((g, gi) => ({ key: gi, label: g.label, rows: g.items.filter(hit).map((item) => ({ item, index: index++ })) })).filter((s) => s.rows.length > 0)
  }, [groups, query])
  const rows = useMemo(() => sections.flatMap((s) => s.rows), [sections])
  const withIcons = useMemo(() => groups.some((g) => g.items.some((item) => item.icon != null)), [groups])
  const advances = useMemo(
    () => sections.flatMap((s, gi) => s.rows.map((_, i) => 36 + (i === 0 && s.label != null ? 30 : 0) + (i < s.rows.length - 1 ? 2 : gi < sections.length - 1 ? 4 : 0))),
    [sections],
  )
  const win = useVirtual(rows.length, 38, { height: 380, known: advances })
  const navigation = useMemo(() => rows.map((r) => ({ key: r.item.key, disabled: r.item.disabled })), [rows])

  const rowsKey = useMemo(() => rows.map((r) => r.item.key).join('\u0000'), [rows])
  const firstKey = () => rows.find((r) => !r.item.disabled)?.item.key
  const [active, setActive] = useState(firstKey)
  const [shownRows, setShownRows] = useState(rowsKey)
  if (shownRows !== rowsKey) {
    setShownRows(rowsKey)
    setActive(firstKey())
  }
  const activeRow = rows.find((r) => r.item.key === active)

  const bodyRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const attach = win.ref
  const listNode = useCallback(
    (el: HTMLDivElement | null) => {
      listRef.current = el
      attach?.(el)
    },
    [attach],
  )
  const emptyRef = useRef<HTMLDivElement>(null)
  const shownHeight = useRef(0)
  useLayoutEffect(() => {
    const body = bodyRef.current
    const list = listRef.current
    const empty = emptyRef.current
    if (!body || !list || !empty) return
    body.scrollTop = 0
    if (win.enabled) win.reveal(0)
    if (rows.length > 0) shownHeight.current = Math.min(boxSize(list).height, boxSize(body).height)
    empty.style.minHeight = rows.length === 0 && shownHeight.current ? `${shownHeight.current}px` : ''
  }, [rowsKey, rows.length])

  const center = (index: number) => {
    const body = bodyRef.current
    const row = document.getElementById(optionId(index))
    if (!body || !row) return
    const view = boxSize(body).height
    const rect = body.getBoundingClientRect()
    const scale = rect.height / view || 1
    const top = (row.getBoundingClientRect().top - rect.top) / scale + body.scrollTop
    body.scrollTop = Math.max(0, Math.min(top + boxSize(row).height / 2 - view / 2, body.scrollHeight - view))
  }

  const move = (to: NavMove) => {
    const next = moveKey(navigation, active, to)
    const row = rows.find((r) => r.item.key === next)
    if (!row) return
    setActive(row.item.key)
    if (win.enabled) win.reveal(row.index, true)
    else center(row.index)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    const to: NavMove | undefined =
      e.key === 'ArrowDown' ? 'next' : e.key === 'ArrowUp' ? 'prev' : text !== '' ? undefined : e.key === 'Home' ? 'first' : e.key === 'End' ? 'last' : undefined
    if (to) {
      e.preventDefault()
      move(to)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (activeRow && !activeRow.item.disabled) onPick(activeRow.item)
    }
  }

  const pointer = useRef('')
  const pointerMoved = (e: MouseEvent) => {
    const at = `${e.clientX},${e.clientY}`
    if (at === pointer.current) return false
    pointer.current = at
    return true
  }

  return (
    <>
      <Search
        className={`${C}__input`}
        value={text}
        onChange={(value) => {
          setText(value)
          if (!composing.current) setQuery(value)
        }}
        placeholder={placeholder}
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeRow && activeRow.index >= win.start && activeRow.index < win.end ? optionId(activeRow.index) : undefined}
        autoComplete="off"
        spellCheck={false}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={(e) => {
          composing.current = false
          setQuery(e.currentTarget.value)
        }}
        onKeyDown={onKeyDown}
      />
      <Divider className={`${C}__divider`} />
      <ScrollArea ref={bodyRef} className={`${C}__body`}>
        <div ref={listNode} id={listId} role="listbox" aria-labelledby={titleId} hidden={rows.length === 0} className={`${C}__list`} onMouseDown={(e) => e.preventDefault()}>
          {win.before > 0 && <div aria-hidden="true" style={spacerStyle(win.before - 4)} />}
          {sections.map((s) => {
            const first = s.rows[0].index
            if (first >= win.end || first + s.rows.length <= win.start) return null
            const visible = s.rows.slice(Math.max(0, win.start - first), win.end - first)
            const showHeading = first >= win.start
            const labelId = `${id}-group-${s.key}`
            return (
              <div key={s.key} role="group" aria-labelledby={s.label != null ? labelId : undefined} className={`${C}__group`}>
                {s.label != null && (
                  <div id={labelId} style={showHeading ? undefined : { display: 'none' }} className={`${C}__group-label`}>
                    {s.label}
                  </div>
                )}
                {visible.map(({ item, index }) => (
                  <div
                    key={item.key}
                    id={optionId(index)}
                    role="option"
                    aria-setsize={win.enabled ? rows.length : undefined}
                    aria-posinset={win.enabled ? index + 1 : undefined}
                    aria-selected={item.key === active}
                    aria-disabled={item.disabled || undefined}
                    aria-keyshortcuts={item.shortcut ? ariaShortcut(item.shortcut, mac) : undefined}
                    className={cx(`${C}__item`, item.key === active && `${C}__item--active`, item.disabled && `${C}__item--disabled`)}
                    onMouseMove={(e) => {
                      if (pointerMoved(e) && !item.disabled) setActive(item.key)
                    }}
                    onClick={() => !item.disabled && onPick(item)}
                  >
                    {item.icon != null ? iconNode(item.icon, `${C}__item-icon`) : withIcons && <span className={`${C}__item-icon`} />}
                    <span className={`${C}__label`}>{item.label}</span>
                    {item.shortcut && (
                      <span className={`${C}__keys`} aria-hidden>
                        {formatShortcut(item.shortcut, mac).map((cap, i) => (
                          <Tag key={i} size="sm" className={`${C}__key`}>
                            {cap}
                          </Tag>
                        ))}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )
          })}
          {win.after > 0 && <div aria-hidden="true" style={spacerStyle(win.after - (sections.some((s) => s.rows[0].index === win.end) ? 0 : 2))} />}
        </div>
        <div ref={emptyRef} role="status" aria-live="polite" className={`${C}__empty`}>
          {rows.length === 0 ? emptyText : null}
        </div>
      </ScrollArea>
    </>
  )
}
