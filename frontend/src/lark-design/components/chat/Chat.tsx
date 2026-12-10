import { ArrowDown } from 'lucide-react'
import { memo, useCallback, useMemo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { spacerStyle, useVirtual } from '../../useVirtual'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { Button } from '../button/Button'
import { ChatInput } from './ChatInput'
import { ChatMessage } from './ChatMessage'
import { ChatQueue, type QueuedMessage } from './ChatQueue'
import { useReducedMotion } from './motion'
import { ThinkingIndicator, ThinkingSteps, type ThinkingStepsProps } from './Thinking'

// 一整个对话：上面消息滚动区，下面输入框，对方回着话时再发的话在输入框上面排队。
// 调用方只管给消息和发送回调（再给个状态就有思考中、停止、排队）；跟着滚到底、长高的输入框、键盘、排队自动发出都在里面。
// 骨架照老组件库 Fluid Functionalism：滚动区是 ui/message-scroller.tsx，输入框是 ui/input-message.tsx，排队是 components/queued-stack.tsx。
// 数字都在 参考/老组件库实测/对话界面-关键尺寸.json 里。

/** 一条消息。 */
export interface ChatMessageData {
  id: string
  from: 'user' | 'assistant'
  /** 正文：字符串原样显示（保留换行）；对方回的可以是几块内容（文字、代码块、确认卡片）排成一列。 */
  content?: ReactNode
  /** 回复前的思考过程，显示在正文上面，可以展开收起。 */
  thinking?: Omit<ThinkingStepsProps, 'className' | 'style'>
  /** 时间，只有自己发的显示。 */
  time?: ReactNode
  /** 下面一行的图标按钮。 */
  actions?: ReactNode
}

/**
 * 对方回到哪了，和 AI SDK 的 useChat 一样：idle 空闲，submitted 发出去了还没开始回（显示思考中），streaming 正在回，error 出错了。
 * submitted、streaming 时再发的话进排队；回到 idle 排队的第一条自动发出；error 时排队先停着，等回到 idle 或再发一条。
 */
export type ChatStatus = 'idle' | 'submitted' | 'streaming' | 'error'

export interface ChatProps {
  messages: ChatMessageData[]
  /** 发一条（包括排队的那些轮到时自动发出）。 */
  onSend: (text: string) => void
  status?: ChatStatus
  /** 点停止。 */
  onStop?: () => void
  /** 受控的排队。不给就自己管。 */
  queue?: QueuedMessage[]
  onQueueChange?: (queue: QueuedMessage[]) => void
  /** 受控的草稿。 */
  draft?: string
  defaultDraft?: string
  onDraftChange?: (text: string) => void
  placeholder?: string
  disabled?: boolean
  /** 输入框下面一行左边放的按钮。 */
  tools?: ReactNode
  /** 还没有消息时滚动区正中放的东西。 */
  empty?: ReactNode
  /** 读屏念的滚动区名字，默认“对话”。 */
  label?: string
  className?: string
  style?: CSSProperties
}

/** 离底不到这么多（像素）算在最底下，照老组件库。 */
export const END_THRESHOLD = 24
/** 刚发出的那条滑到顶上时，上面留多少露出前一条，照老组件库。 */
export const ANCHOR_PEEK = 16
/** 滑到底用多久（毫秒）：老组件库是 0.24 秒、不回弹的弹簧，这里用同样时长的缓出。 */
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
}: ChatProps) {
  const busy = status === 'submitted' || status === 'streaming'
  const [items, setItems] = useControlled(queue, [], onQueueChange)
  const [text, setText] = useControlled(draft, defaultDraft, onDraftChange)
  const input = useRef<HTMLTextAreaElement>(null)
  const [announce, setAnnounce] = useState('')

  // 总拿最新的排队：一轮里连着改几次（排进去又马上发出去）不会拿到旧的
  const itemsRef = useRef(items)
  itemsRef.current = items
  const setQueue = (next: QueuedMessage[]) => {
    itemsRef.current = next
    setItems(next)
  }

  // 发出一条就锁住，等这一轮真的开始了（状态离开空闲）才放下一条：调用方晚一点才切到生成中时，排着的不会一口气全发出去
  const turnPending = useRef(false)
  if (status !== 'idle') turnPending.current = false
  const dispatch = (value: string) => {
    turnPending.current = true
    onSend(value)
  }

  const send = (value: string) => {
    if (busy) return setQueue([...itemsRef.current, { id: queueId(), text: value }])
    // 出错后排队停着：再发一条时先把排着的发出去，新的排到最后，顺序不乱
    if (itemsRef.current.length) {
      const [head, ...rest] = itemsRef.current
      setQueue([...rest, { id: queueId(), text: value }])
      return dispatch(head.text)
    }
    dispatch(value)
  }

  // 回到空闲，排队的第一条自动发出去；同一条只发一次（开发时 React 会把副作用跑两遍）
  const sent = useRef<string | null>(null)
  useEffect(() => {
    if (status !== 'idle' || !items.length || disabled || turnPending.current) return
    const [head, ...rest] = items
    if (sent.current === head.id) return
    sent.current = head.id
    setQueue(rest)
    setAnnounce(rest.length ? `已发出排队的消息，还剩 ${rest.length} 条` : '已发出排队的消息')
    dispatch(head.text)
  })

  const edit = (item: QueuedMessage) => {
    setQueue(itemsRef.current.filter((q) => q.id !== item.id))
    // 框里已经写了一半的不丢：拿回来的放前面，写了一半的接在后面
    setText(text.trim() ? `${item.text}\n${text}` : item.text)
    input.current?.focus()
  }
  const remove = (item: QueuedMessage) => {
    const next = itemsRef.current.filter((q) => q.id !== item.id)
    setQueue(next)
    if (!next.length) input.current?.focus()
  }

  // 从尾部找最近一次提问，回复每多一个字都不用复制整段对话。
  let anchor: string | undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].from === 'user') {
      anchor = messages[i].id
      break
    }
  }
  const lastMessage = messages[messages.length - 1]
  // 发出去了还没回、或者回复还是空的，在最后放一行“思考中”
  const waiting = busy && (!lastMessage || lastMessage.from === 'user' || ((lastMessage.content == null || lastMessage.content === '') && lastMessage.thinking == null))

  const root = useRef<HTMLDivElement>(null)
  return (
    <div ref={root} className={cx('lark-chat', className)} style={style}>
      <Scroller label={label} busy={busy} anchor={anchor} root={root} empty={messages.length ? null : empty} messages={messages} waiting={waiting} />
      <div className="lark-chat__footer">
        <ChatQueue items={items} onEdit={edit} onRemove={remove} onReorder={setQueue} />
        <ChatInput ref={input} value={text} onValueChange={setText} onSend={send} busy={busy} onStop={onStop} placeholder={placeholder} disabled={disabled} tools={tools} />
      </div>
      <div className="lark-chat-sr-only" role="status" aria-live="polite">
        {announce}
      </div>
    </div>
  )
}

const maxTop = (el: HTMLElement) => el.scrollHeight - el.clientHeight

/**
 * 消息滚动区，照老组件库的 MessageScroller：
 * - 打开时就在最底下；在最底下时内容长了跟着到底，往上翻过（离底超过 24）就不再拽回去，底部中间出一个回到最新的圆按钮。
 * - 发出一条新的，那条滑到顶上（上面露 16 看得见前一条），回复在它下面长；底下垫一块空白让它滑得上去，回复长满一屏后空白收没，接着跟到底。
 * - 滑动途中滚轮、触摸、按住、方向键翻页，当场停下，交给人。
 * 位置都用 getBoundingClientRect 量（见 src/boxSize.ts，不读 offsetWidth、offsetHeight）。
 * 顺带量滚动条占了多宽，写到对话最外层的 --lark-chat-gutter 上，输入框右边让出同样宽，和消息栏左右对齐。
 */
function Scroller({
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
  const stillRef = useRef(still)
  stillRef.current = still
  const [atEnd, setAtEnd] = useState(true)

  const writeTop = useCallback((top: number) => {
    const el = viewport.current
    if (!el) return
    if (el.scrollTop !== top) el.scrollTop = top
    // 浏览器会把位置取整、夹在能滚的范围里，记下实际落到哪，收到滚动事件时认得出是自己滚的
    written.current = el.scrollTop
  }, [])
  const syncAtEnd = useCallback(() => {
    const el = viewport.current
    if (el) setAtEnd(maxTop(el) - el.scrollTop <= END_THRESHOLD)
  }, [])

  /** 垫多少空白：让刚发出的那条在滚到底时正好停在顶上往下 16 的地方。 */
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

  /** 滑到底。每一帧重新读底在哪，滑的途中回复又长了也追得上。 */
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

  /** 尺寸变了（内容长了、窗口变了）：重垫空白，跟着的话到底，再量一遍滚动条宽。 */
  const refresh = useCallback(() => {
    const el = viewport.current
    if (!el) return
    const gutter = Math.max(0, Math.round(el.getBoundingClientRect().width - el.clientWidth))
    if (root.current?.style.getPropertyValue('--lark-chat-gutter') !== `${gutter}px`) root.current?.style.setProperty('--lark-chat-gutter', `${gutter}px`)
    sizeSpacer()
    if (follow.current && !glide.current) writeTop(maxTop(el))
    syncAtEnd()
  }, [root, sizeSpacer, syncAtEnd, writeTop])

  // 挂上：画出来之前就滚到底；之后尺寸一变就 refresh
  useLayoutEffect(() => {
    const el = viewport.current
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => refresh())
      if (el) observer.observe(el)
      if (content.current) observer.observe(content.current)
    }
    refresh()
    ready.current = true
    return () => {
      ready.current = false
      stopGlide()
      observer?.disconnect()
    }
  }, [refresh, stopGlide])

  // 每次重新渲染（新消息、回复长了一截）也跟一次，不全靠尺寸监听（它在下一帧前才报）
  useLayoutEffect(() => {
    if (ready.current) refresh()
  })

  // 新的一轮开始：那条滑到顶上。打开时就有的不算，打开时停在真正的底
  const lastAnchor = useRef(anchor)
  useLayoutEffect(() => {
    if (anchor === lastAnchor.current) return
    lastAnchor.current = anchor
    const rows = content.current ? [...content.current.children] : []
    const el = anchor != null ? (rows.find((row) => (row as HTMLElement).dataset.chatRow === anchor) as HTMLElement | undefined) : undefined
    anchorEl.current = el ?? null
    if (!el) return refresh()
    sizeSpacer()
    glideToEnd()
  }, [anchor, glideToEnd, refresh, sizeSpacer])

  useLayoutEffect(() => {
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

  /** 人接手了：停下滑动，按停下的位置重新看还跟不跟。 */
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
        {/* 读屏：一条条新消息会被念出来；正在回时先不念，回完一次念完 */}
        <MessageLog content={content} busy={busy} messages={messages} anchor={anchor} waiting={waiting} />
        <div ref={spacer} className="lark-chat__spacer" aria-hidden="true" />
      </div>
      {empty != null && <div className="lark-chat__empty">{empty}</div>}
      <div className={cx('lark-chat__jump', !atEnd && 'lark-chat__jump--shown')}>
        <Button variant="outlined" shape="circle" size="md" icon={<ArrowDown />} aria-label="回到最新" onClick={glideToEnd} />
      </div>
    </div>
  )
}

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
  // 进场动效只读挂上那一刻的值。调用方重建消息对象时，仍按实际显示的内容决定是否重画。
  return previous.index === next.index && (a === b || (a.id === b.id && a.from === b.from && a.content === b.content
    && a.time === b.time && a.actions === b.actions && a.thinking === b.thinking))
})

// 看过的交互卡片保留在原位，翻到别处再回来时仍保留答复、选择和展开状态。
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
  useLayoutEffect(() => {
    for (const id of retained.current) if (!positions.has(id)) retained.current.delete(id)
    for (const m of mounted) {
      seen.current!.add(m.id)
      if ((typeof m.content === 'object' && m.content != null) || m.thinking || m.actions != null || (typeof m.time === 'object' && m.time != null)) retained.current.add(m.id)
    }
  })
  return (
    <div ref={log} className="lark-chat__log" role="log" aria-busy={busy || undefined}>
      {children}
      {waiting && <ThinkingIndicator />}
    </div>
  )
}
