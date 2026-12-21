import { Close, CornerDownRight, Pencil } from '../../icons'
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type Ref,
} from 'react'
import { cx } from '../../cx'
import { useJoinedRef } from '../../refs'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { useEnter, useReducedMotion, useTouch } from './motion'

export interface QueuedMessage {
  id: string
  text: string
}

export const QUEUE = { cardHeight: 44, peek: 12, scale: 0.05, gap: 8, maxPeek: 2 } as const

export const collapsedHeight = (count: number) => QUEUE.cardHeight + Math.min(Math.max(count - 1, 0), QUEUE.maxPeek) * QUEUE.peek
export const expandedHeight = (count: number) => count * QUEUE.cardHeight + Math.max(count - 1, 0) * QUEUE.gap

export interface ChatQueueProps extends HTMLAttributes<HTMLDivElement> {
  items: QueuedMessage[]
  onEdit: (item: QueuedMessage) => void
  onRemove: (item: QueuedMessage) => void
  onReorder?: (items: QueuedMessage[]) => void
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

export function ChatQueue({ items, onEdit, onRemove, onReorder, className, style, ref, ...rest }: ChatQueueProps) {
  const still = useReducedMotion()
  const touch = useTouch()
  const count = items.length
  const hidden = Math.max(0, count - (QUEUE.maxPeek + 1))
  const [open, setOpen] = useState(false)
  const expanded = touch && open && count > 0

  const box = useRef<HTMLDivElement | null>(null)
  const setBox = useJoinedRef(box, ref)

  useEffect(() => {
    if (!touch || !count) setOpen(false)
  }, [touch, count])

  useEffect(() => {
    if (!expanded) return
    const close = (event: Event) => {
      if (event.target instanceof Node && box.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [expanded])

  const last = useRef(count)
  const [bump, setBump] = useState(false)
  useIsomorphicLayoutEffect(() => {
    const before = last.current
    last.current = count
    if (count > before && before > 0 && !still) setBump(true)
  }, [count, still])
  useEffect(() => {
    if (!bump) return
    const frame = requestAnimationFrame(() => {
      void document.body.getBoundingClientRect()
      setBump(false)
    })
    return () => cancelAnimationFrame(frame)
  }, [bump])

  const list = useRef<HTMLUListElement>(null)
  const focusNext = useRef<string | number | null>(null)
  useEffect(() => {
    const want = focusNext.current
    focusNext.current = null
    if (want == null || !list.current) return
    const cards = [...list.current.querySelectorAll<HTMLElement>('.lark-chat-queue__card')]
    const target = typeof want === 'string' ? cards.find((c) => c.dataset.queueId === want) : cards[Math.min(want, cards.length - 1)]
    target?.focus()
  })

  if (!count) return null

  const move = (index: number, by: number) => {
    const to = index + by
    if (!onReorder || to < 0 || to >= count) return
    const next = [...items]
    const [moved] = next.splice(index, 1)
    next.splice(to, 0, moved)
    focusNext.current = moved.id
    onReorder(next)
  }
  const onKey = (event: KeyboardEvent<HTMLLIElement>, item: QueuedMessage, index: number) => {
    if (event.target !== event.currentTarget) return
    if (expanded && event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    } else if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault()
      onEdit(item)
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      focusNext.current = index
      onRemove(item)
    } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      move(index, event.key === 'ArrowUp' ? 1 : -1)
    }
  }

  return (
    <div
      ref={setBox}
      {...rest}
      className={cx('lark-chat-queue', touch && 'lark-chat-queue--touch', still && 'lark-chat-still', className)}
      style={{ height: collapsedHeight(count), '--lark-chat-queue-expanded': `${expandedHeight(count)}px`, ...style } as CSSProperties}
    >
      <div className={cx('lark-chat-queue__stack', expanded && 'lark-chat-queue__stack--open', bump && 'lark-chat-queue__stack--bump')}>
        <span className="lark-chat-queue__gutter" aria-hidden="true">
          {hidden > 0 && <span className="lark-chat-queue__count">{count}</span>}
          {iconNode(<CornerDownRight />)}
        </span>
        <ul ref={list} className="lark-chat-queue__list" aria-label={`排队中的消息，共 ${count} 条`}>
          {items.map((item, i) => (
            <Card
              key={item.id}
              item={item}
              index={i}
              onEdit={onEdit}
              onRemove={onRemove}
              onTap={
                touch
                  ? (e) => {
                      if ((e.target as Element).closest('.lark-chat-queue__actions')) return
                      setOpen((v) => !v)
                    }
                  : undefined
              }
              onKeyDown={(e) => onKey(e, item, i)}
              still={still}
            />
          ))}
        </ul>
      </div>
    </div>
  )
}

function Card({
  item,
  index,
  onEdit,
  onRemove,
  onTap,
  onKeyDown,
  still,
}: {
  item: QueuedMessage
  index: number
  onEdit: (item: QueuedMessage) => void
  onRemove: (item: QueuedMessage) => void
  onTap?: (event: MouseEvent<HTMLLIElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLLIElement>) => void
  still: boolean
}) {
  const from = useEnter(!still)
  const peek = Math.min(index, QUEUE.maxPeek)
  return (
    <li
      tabIndex={0}
      data-queue-id={item.id}
      className={cx('lark-chat-queue__card', index > QUEUE.maxPeek && 'lark-chat-queue__card--deep', from && 'lark-chat-queue__card--from')}
      style={{ '--i': index, '--peek': peek, zIndex: 100 - index } as CSSProperties}
      onClick={onTap}
      onDoubleClick={() => onEdit(item)}
      onKeyDown={onKeyDown}
    >
      <span className="lark-chat-queue__text">{item.text}</span>
      <span className="lark-chat-queue__actions">
        <Button
          variant="icon"
          size="sm"
          icon={<Pencil />}
          aria-label={`编辑排队的消息：${item.text}`}
          tooltip="编辑"
          onClick={(e) => {
            e.stopPropagation()
            onEdit(item)
          }}
        />
        <Button
          variant="icon"
          size="sm"
          icon={<Close />}
          aria-label={`删除排队的消息：${item.text}`}
          tooltip="删除"
          onClick={(e) => {
            e.stopPropagation()
            onRemove(item)
          }}
        />
      </span>
    </li>
  )
}
