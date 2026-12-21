import { ArrowDown } from '../../icons'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
} from 'react'
import { cx } from '../../cx'
import { useJoinedRef } from '../../refs'
import { useControlled } from '../../useControlled'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'
import { spacerStyle, useVirtual } from '../../useVirtual'
import { Button } from '../button/Button'
import { ChatInput } from './ChatInput'
import { ChatMessage } from './ChatMessage'
import { ChatQueue, type QueuedMessage } from './ChatQueue'
import { useReducedMotion } from './motion'
import { ThinkingIndicator, ThinkingSteps, type ThinkingStepsProps } from './Thinking'

export interface ChatMessageData {
  id: string
  from: 'user' | 'assistant'
  content?: ReactNode
  thinking?: Omit<ThinkingStepsProps, 'className' | 'style'>
  time?: ReactNode
  actions?: ReactNode
}

export type ChatStatus = 'idle' | 'submitted' | 'streaming' | 'error'

export interface ChatProps extends HTMLAttributes<HTMLDivElement> {
  messages: ChatMessageData[]
  onSend: (text: string) => void
  status?: ChatStatus
  onStop?: () => void
  queue?: QueuedMessage[]
  onQueueChange?: (queue: QueuedMessage[]) => void
  draft?: string
  defaultDraft?: string
  onDraftChange?: (text: string) => void
  placeholder?: string
  disabled?: boolean
  tools?: ReactNode
  empty?: ReactNode
  label?: string
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

export const END_THRESHOLD = 24
export const ANCHOR_PEEK = 16
export const GLIDE_MS = 240
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '])

let queued = 0
const queueId = () => `q-${Date.now().toString(36)}-${(queued++).toString(36)}`

export function Chat({
  messages,
  onSend,
  status = 'idle',
  onStop,
  queue,
  onQueueChange,
  draft,
  defaultDraft = '',
  onDraftChange,
  placeholder,
  disabled = false,
  tools,
  empty,
  label = '对话',
  className,
  style,
  ref,
  ...rest
}: ChatProps) {
  const busy = status === 'submitted' || status === 'streaming'
  const [items, setItems] = useControlled(queue, [], onQueueChange)
  const [text, setText] = useControlled(draft, defaultDraft, onDraftChange)
  const input = useRef<HTMLTextAreaElement>(null)
  const [announce, setAnnounce] = useState('')

  const itemsRef = useRef(items)
  itemsRef.current = items
  const setQueue = (next: QueuedMessage[]) => {
    itemsRef.current = next
    setItems(next)
  }

  const turnPending = useRef(false)
  const queuePaused = useRef(false)
  const prevBusy = useRef(busy)
  if (status !== 'idle') turnPending.current = false
  const dispatch = (value: string) => {
    turnPending.current = true
    onSend(value)
  }

  const send = (value: string) => {
    queuePaused.current = false
    if (busy) return setQueue([...itemsRef.current, { id: queueId(), text: value }])
    if (itemsRef.current.length) {
      const [head, ...restItems] = itemsRef.current
      setQueue([...restItems, { id: queueId(), text: value }])
      return dispatch(head.text)
    }
    dispatch(value)
  }

  const handleStop = onStop
    ? () => {
        queuePaused.current = true
        onStop()
      }
    : undefined

  const sent = useRef<string | null>(null)
  useEffect(() => {
    const wasBusy = prevBusy.current
    prevBusy.current = busy
    if (!wasBusy && busy) queuePaused.current = false
    if (!items.length) queuePaused.current = false
    if (status !== 'idle' || !items.length || disabled || turnPending.current || queuePaused.current) return
    const [head, ...restItems] = items
    if (sent.current === head.id) return
    sent.current = head.id
    setQueue(restItems)
    setAnnounce(restItems.length ? `已发出排队的消息，还剩 ${restItems.length} 条` : '已发出排队的消息')
    dispatch(head.text)
  })

  const edit = (item: QueuedMessage) => {
    setQueue(itemsRef.current.filter((q) => q.id !== item.id))
    setText(text.trim() ? `${item.text}\n${text}` : item.text)
    input.current?.focus()
  }
  const remove = (item: QueuedMessage) => {
    const next = itemsRef.current.filter((q) => q.id !== item.id)
    setQueue(next)
    if (!next.length) input.current?.focus()
  }

  let anchor: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].from === 'user') {
      anchor = messages[i].id
      break
    }
  }
  const lastMessage = messages[messages.length - 1]
  const waiting =
    busy &&
    (!lastMessage ||
      lastMessage.from === 'user' ||
      ((lastMessage.content == null || lastMessage.content === '') && lastMessage.thinking == null))

  const root = useRef<HTMLDivElement | null>(null)
  const setRoot = useJoinedRef(root, ref)

  return (
    <div ref={setRoot} {...rest} className={cx('lark-chat', className)} style={style}>
      <Scroller label={label} busy={busy} anchor={anchor} root={root} empty={messages.length ? null : empty} messages={messages} waiting={waiting} />
      <div className="lark-chat__footer">
        <ChatQueue items={items} onEdit={edit} onRemove={remove} onReorder={setQueue} />
        <ChatInput ref={input} value={text} onValueChange={setText} onSend={send} busy={busy} onStop={handleStop} placeholder={placeholder} disabled={disabled} tools={tools} />
      </div>
      <div className="lark-chat-sr-only" role="status" aria-live="polite">
        {announce}
      </div>
    </div>
  )
}

const maxTop = (el: HTMLElement) => el.scrollHeight - el.clientHeight

const Scroller = memo(function Scroller({
  label,
  busy,
  anchor,
  root,
  empty,
  messages,
  waiting,
}: {
  label: string
  busy: boolean
  anchor: string | undefined
  root: { current: HTMLDivElement | null }
  empty: ReactNode
  messages: ChatMessageData[]
  waiting: boolean
}) {
  const still = useReducedMotion()
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const spacer = useRef<HTMLDivElement>(null)
  const anchorEl = useRef<HTMLElement | null>(null)
  const follow = useRef(true)
  const written = useRef(-1)
  const glide = useRef(0)
  const ready = useRef(false)
  const roActive = useRef(false)
  const stillRef = useRef(still)
  stillRef.current = still
  const [atEnd, setAtEnd] = useState(true)

  const writeTop = useCallback((top: number) => {
    const el = viewport.current
    if (!el) return
    if (el.scrollTop !== top) el.scrollTop = top
    written.current = el.scrollTop
  }, [])
  const syncAtEnd = useCallback(() => {
    const el = viewport.current
    if (el) setAtEnd(maxTop(el) - el.scrollTop <= END_THRESHOLD)
  }, [])

  const sizeSpacer = useCallback(() => {
    const el = viewport.current
    const box = content.current
    const pad = spacer.current
    if (!el || !box || !pad) return
    const a = anchorEl.current
    let height = 0
    if (a && box.contains(a)) {
      const top = el.getBoundingClientRect().top - el.scrollTop
      const anchorTop = a.getBoundingClientRect().top - top
      const contentEnd = box.getBoundingClientRect().bottom - top + (parseFloat(getComputedStyle(el).paddingBottom) || 0)
      height = Math.max(0, anchorTop - ANCHOR_PEEK + el.clientHeight - contentEnd)
    }
    if (pad.style.height !== `${height}px`) pad.style.height = `${height}px`
  }, [])

  const stopGlide = useCallback(() => {
    cancelAnimationFrame(glide.current)
    glide.current = 0
  }, [])

  const glideToEnd = useCallback(() => {
    const el = viewport.current
    if (!el) return
    stopGlide()
    follow.current = true
    if (stillRef.current) {
      writeTop(maxTop(el))
      return syncAtEnd()
    }
    const start = el.scrollTop
    const t0 = performance.now()
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / GLIDE_MS)
      const eased = 1 - (1 - p) ** 3
      writeTop(start + (maxTop(el) - start) * eased)
      if (p < 1) glide.current = requestAnimationFrame(step)
      else {
        glide.current = 0
        syncAtEnd()
      }
    }
    glide.current = requestAnimationFrame(step)
  }, [stopGlide, syncAtEnd, writeTop])

  const refresh = useCallback(() => {
    const el = viewport.current
    if (!el) return
    const gutter = Math.max(0, Math.round(el.getBoundingClientRect().width - el.clientWidth))
    if (root.current?.style.getPropertyValue('--lark-chat-gutter') !== `${gutter}px`) {
      root.current?.style.setProperty('--lark-chat-gutter', `${gutter}px`)
    }
    sizeSpacer()
    if (follow.current && !glide.current) writeTop(maxTop(el))
    syncAtEnd()
  }, [root, sizeSpacer, syncAtEnd, writeTop])

  useIsomorphicLayoutEffect(() => {
    const el = viewport.current
    let observer: ResizeObserver | undefined
    roActive.current = false
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        roActive.current = true
        refresh()
      })
      if (el) observer.observe(el)
      if (content.current) observer.observe(content.current)
    }
    refresh()
    ready.current = true
    return () => {
      ready.current = false
      roActive.current = false
      stopGlide()
      observer?.disconnect()
    }
  }, [refresh, stopGlide])

  useIsomorphicLayoutEffect(() => {
    if (ready.current) refresh()
  }, [messages.length, waiting, empty, refresh])

  useEffect(() => {
    if (roActive.current) return
    const el = viewport.current
    if (!el) return
    if (follow.current && !glide.current) writeTop(maxTop(el))
    syncAtEnd()
  }, [messages, syncAtEnd, writeTop])

  const lastAnchor = useRef(anchor)
  useIsomorphicLayoutEffect(() => {
    if (anchor === lastAnchor.current) return
    lastAnchor.current = anchor
    const rows = content.current ? [...content.current.children] : []
    const el = anchor != null ? (rows.find((row) => (row as HTMLElement).dataset.chatRow === anchor) as HTMLElement | undefined) : undefined
    anchorEl.current = el ?? null
    if (!el) return refresh()
    sizeSpacer()
    glideToEnd()
  }, [anchor, glideToEnd, refresh, sizeSpacer])

  useIsomorphicLayoutEffect(() => {
    const el = viewport.current
    if (!el) return
    const onScroll = () => {
      if (Math.abs(el.scrollTop - written.current) < 1) return
      follow.current = maxTop(el) - el.scrollTop <= END_THRESHOLD
      syncAtEnd()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [syncAtEnd])

  const interrupt = () => {
    if (!glide.current) return
    stopGlide()
    const el = viewport.current
    if (el) follow.current = maxTop(el) - el.scrollTop <= END_THRESHOLD
    syncAtEnd()
  }

  return (
    <div className={cx('lark-chat__scroller', still && 'lark-chat-still')}>
      <div
        ref={viewport}
        className="lark-chat__viewport lark-scrollArea lark-scrollArea-y"
        role="region"
        aria-label={label}
        tabIndex={0}
        onWheel={interrupt}
        onTouchStart={interrupt}
        onPointerDown={interrupt}
        onKeyDown={(event) => {
          if (SCROLL_KEYS.has(event.key)) interrupt()
        }}
      >
        <MessageLog content={content} busy={busy} messages={messages} anchor={anchor} waiting={waiting} />
        <div ref={spacer} className="lark-chat__spacer" aria-hidden="true" />
      </div>
      {empty != null && <div className="lark-chat__empty">{empty}</div>}
      <div className={cx('lark-chat__jump', !atEnd && 'lark-chat__jump--shown')}>
        <Button variant="outlined" shape="circle" size="md" icon={<ArrowDown />} aria-label="回到最新" onClick={glideToEnd} />
      </div>
    </div>
  )
})

const MessageRow = memo(function MessageRow({ message, index, animate }: { message: ChatMessageData; index?: number; animate: boolean }) {
  return (
    <ChatMessage
      data-chat-row={message.id}
      data-lark-index={index}
      from={message.from}
      time={message.time}
      actions={message.actions}
      animate={animate}
      thinking={message.thinking && <ThinkingSteps {...message.thinking} />}
    >
      {message.content}
    </ChatMessage>
  )
}, (previous, next) => {
  const a = previous.message, b = next.message
  return previous.index === next.index && (a === b || (a.id === b.id && a.from === b.from && a.content === b.content
    && a.time === b.time && a.actions === b.actions && a.thinking === b.thinking))
})

function MessageLog({
  messages,
  busy,
  content,
  anchor,
  waiting,
}: {
  messages: ChatMessageData[]
  busy: boolean
  content: { current: HTMLDivElement | null }
  anchor?: string
  waiting: boolean
}) {
  const positions = useMemo(() => new Map(messages.map((m, i) => [m.id, i])), [messages])
  const keys = useMemo(() => Array.from(positions.keys()), [positions])
  const win = useVirtual(messages.length, 64, { tail: true, gap: 8, keys })
  const attach = win.ref
  const log = useCallback(
    (node: HTMLDivElement | null) => {
      content.current = node
      attach?.(node)
    },
    [content, attach],
  )
  const seen = useRef<Set<string> | null>(null)
  seen.current ??= new Set(positions.keys())
  const retained = useRef(new Set<string>())
  const keep: number[] = []
  if (win.enabled) {
    for (const id of retained.current) {
      const index = positions.get(id)
      if (index !== undefined) keep.push(index)
    }
    const lastUser = anchor === undefined ? undefined : positions.get(anchor)
    if (lastUser !== undefined) keep.push(lastUser)
  }
  const mounted: ChatMessageData[] = []
  const children = win.mapRows(
    (i) => {
      const message = messages[i]
      mounted.push(message)
      return <MessageRow key={`row:${message.id}`} message={message} index={win.enabled ? i : undefined} animate={!seen.current!.has(message.id)} />
    },
    (height, i) => <div key={`space:${i}`} aria-hidden="true" style={spacerStyle(Math.max(0, height - 8))} />,
    keep,
  )
  useIsomorphicLayoutEffect(() => {
    for (const id of retained.current) if (!positions.has(id)) retained.current.delete(id)
    for (const m of mounted) {
      seen.current!.add(m.id)
      if ((typeof m.content === 'object' && m.content != null) || m.thinking || m.actions != null || (typeof m.time === 'object' && m.time != null)) retained.current.add(m.id)
    }
  }, [messages, positions, win.start, win.end])
  return (
    <div ref={log} className="lark-chat__log" role="log" aria-busy={busy || undefined}>
      {children}
      {waiting && <ThinkingIndicator />}
    </div>
  )
}
