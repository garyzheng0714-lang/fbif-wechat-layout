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

// 快捷搜索面板：照用户的老组件库 Fluid Functionalism 的 CommandMenu（弹窗版）搭，里面换成本库的组件和设计变量。
// 按快捷键（默认 ⌘K / Ctrl+K）或调用方的按钮打开，上面搜索框，下面分组的选项；上下键走、回车选、退出键关，搜不到显示一行灰字。
// 外层是库里的 Dialog（遮罩、动效、退出键、点外面关、焦点圈在里面、关了焦点还回去、锁页面滚动），这里只管搜索框和列表。
// 数字在 参考/老组件库实测/快捷搜索面板-关键尺寸.json（每个数写了出处），样式在同目录 commandMenu.css，tests/command-menu.test.mjs 核对。

const C = 'lark-command-menu'
/** 宽 540，窗口窄了左右各留 16。 */
export const COMMAND_MENU_WIDTH = 'min(540px, calc(100vw - 32px))'

export interface CommandMenuItem {
  /** 整个面板里不重复。 */
  key: string
  /** 行上的字，搜索时拿它比。 */
  label: string
  /** 行前面的单色线条图标（Lucide）；有一行带图标，没带的那几行也留出这一格。 */
  icon?: ReactNode
  /** 行右边的键帽提示，写成 'mod+n'（mod 在苹果电脑上画 ⌘，别的系统 Ctrl）或现成的 '⌘N'。只是提示，这个键要调用方自己绑。 */
  shortcut?: string
  /** 搜这些词也能找到这一行。 */
  keywords?: string[]
  disabled?: boolean
  /** 选中这一行（回车或点它）时调，之后面板自己关上。 */
  onSelect?: () => void
}

export interface CommandMenuGroup {
  /** 组名，组上面一行小灰字；不给就不带。 */
  label?: string
  items: CommandMenuItem[]
}

export interface CommandMenuProps {
  groups: CommandMenuGroup[]
  /** 选中任意一行时调，在这一行自己的 onSelect 之后。 */
  onSelect?: (item: CommandMenuItem) => void
  /** 开着还是关着（受控）；不给就自己记，从 defaultOpen 开始。 */
  open?: boolean
  defaultOpen?: boolean
  /** 快捷键、选中一行、退出键、点外面都会调。 */
  onOpenChange?: (open: boolean) => void
  /** 在页面任何地方按它开、再按关；默认 'mod+k'，给 null 不绑键。 */
  shortcut?: string | null
  placeholder?: string
  /** 搜不到时的那行字。 */
  emptyText?: ReactNode
  /** 读屏软件念的面板名字，不显示。 */
  title?: string
  /** 落在弹窗（role=dialog 那一层）上。 */
  className?: string
  style?: CSSProperties
}

// 页面上同时挂着几个面板、绑了同一个键时只有一个接：开着的先接（这一下是关它），都关着就最后挂上的那个接
const mounted: { combo: string; isOpen: () => boolean }[] = []

const isEditable = (target: EventTarget | null) => {
  const el = target as HTMLElement | null
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
}

/**
 * 快捷搜索面板。调用方给分组的选项和选中后做什么，开关、快捷键、搜索、键盘、滚动都在里面：
 * 焦点一直在搜索框里，上下键在能用的行之间走（走到头绕回来，禁用的跳过），框里没字时 Home / End 到头尾，回车选中，退出键关；
 * 每次搜索结果变了，高亮回到第一个能用的行、列表滚回顶部；搜不到时面板保持刚才的高度，灰字居中。
 */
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
  // 全局按键监听只在换键时重挂（重挂会排到最后、改变谁接这个键），开关状态从这里读最新的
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
      // 带修饰键的组合在哪都能按；光一个键的不抢输入框里的字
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

  // 第几次打开
  const opens = useRef(0)
  const wasOpen = useRef(false)
  if (isOpen && !wasOpen.current) opens.current++
  wasOpen.current = isOpen

  const id = useId()
  const titleId = `${id}-title`
  return (
    // sm 档只定了宽 420，被下面的宽盖掉；默认的 md 档带最小高 128，搜不到时会把面板撑高
    <Dialog open={isOpen} onClose={() => setOpen(false)} size="sm" centered={false} width={COMMAND_MENU_WIDTH} aria-labelledby={titleId} className={cx(C, className)} style={style}>
      <h2 id={titleId} className={`${C}__title`}>
        {title}
      </h2>
      {/* 每打开一次换一个新的：搜索框是空的、高亮在第一行、焦点在搜索框里，关上的动画还没走完就重开也一样 */}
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

  // 框里的字和拿去搜的字分开：用输入法拼字时不搜，选完字再搜
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const composing = useRef(false)

  // 每个词都出现在行字或别名里就算搜到，顺序不变（不按匹配程度重排，免得光标下的行跳走）；没有行的组整组不显示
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
  // 每行占的高度含后面的间距；每组第一行再算上自己的组标题。
  const advances = useMemo(
    () => sections.flatMap((s, gi) => s.rows.map((_, i) => 36 + (i === 0 && s.label != null ? 30 : 0) + (i < s.rows.length - 1 ? 2 : gi < sections.length - 1 ? 4 : 0))),
    [sections],
  )
  const win = useVirtual(rows.length, 38, { height: 380, known: advances })
  const navigation = useMemo(() => rows.map((r) => ({ key: r.item.key, disabled: r.item.disabled })), [rows])

  // 高亮跟着行的 key 走；搜出来的行一变（比的是有哪些行，不是数组本身），回到第一个能用的行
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
    // 搜不到时保持上一次列表露出来的高度，灰字落在刚才行的位置，面板不随每个字一跳一跳
    if (rows.length > 0) shownHeight.current = Math.min(boxSize(list).height, boxSize(body).height)
    empty.style.minHeight = rows.length === 0 && shownHeight.current ? `${shownHeight.current}px` : ''
  }, [rowsKey, rows.length])

  // 用键盘走到的行停在列表可见区的正中（两头到底为止）；不用 scrollIntoView，它会连页面一起滚
  const center = (index: number) => {
    const body = bodyRef.current
    const row = document.getElementById(optionId(index))
    if (!body || !row) return
    const view = boxSize(body).height
    const rect = body.getBoundingClientRect()
    // 弹窗打开动画里有缩放，量到的位置先换回没缩放的数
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
    // 输入法拼字时的按键归输入法（回车是选字、上下是翻候选）；Safari 选完字那一下报 229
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

  // 鼠标真动了才换高亮：键盘滚列表时行从不动的鼠标底下滑过，不算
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
        {/* 点行时焦点不离开搜索框 */}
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
                      // 键帽只给眼睛看，读屏念 aria-keyshortcuts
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
        {/* 一直挂着、只换里面的字，读屏软件才会念出“搜不到” */}
        <div ref={emptyRef} role="status" aria-live="polite" className={`${C}__empty`}>
          {rows.length === 0 ? emptyText : null}
        </div>
      </ScrollArea>
    </>
  )
}