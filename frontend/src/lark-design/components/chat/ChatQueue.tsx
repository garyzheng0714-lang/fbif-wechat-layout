import { CornerDownRight, Pencil, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'
import { useEnter, useReducedMotion } from './motion'

// 排队的消息：对方还在回时发出的话，在输入框上面叠成一摞，回完了一条条自动发出去。
// 骨架照老组件库 Fluid Functionalism 的 QueuedStack（components/queued-stack.tsx）：
// 收着时只看得见最前面一张，后面最多露两层边（每层往上 12、缩 5%）；鼠标移上来或键盘进来就展开成一列，每张隔 8。
// 左边 40 宽的一格放一个拐弯箭头（超过三张时前面带总数），卡片左右各让 40，正好居中在输入框上面。
// 改和删两个按钮鼠标移到卡片上（或键盘停在卡片上）才出来；双击、回车也是改（拉回输入框），Delete 删，Alt+上下键换顺序。
// 老组件库能拖着换顺序，这里先没做（见 参考/老组件库实测/对话界面-关键尺寸.json 的“排队”）。

export interface QueuedMessage {
  id: string
  text: string
}

/** 卡片高、露边、每层缩多少、展开后的间隔、最多露几层，照老组件库。 */
export const QUEUE = { cardHeight: 44, peek: 12, scale: 0.05, gap: 8, maxPeek: 2 } as const

/** 收着时这一摞多高：最前面一张加露出来的边。 */
export const collapsedHeight = (count: number) => QUEUE.cardHeight + Math.min(Math.max(count - 1, 0), QUEUE.maxPeek) * QUEUE.peek
/** 展开后多高：每张一个高加中间的间隔。 */
export const expandedHeight = (count: number) => count * QUEUE.cardHeight + Math.max(count - 1, 0) * QUEUE.gap

export interface ChatQueueProps {
  items: QueuedMessage[]
  /** 拉回输入框改（改按钮、双击、回车）。 */
  onEdit: (item: QueuedMessage) => void
  onRemove: (item: QueuedMessage) => void
  /** 换了顺序（Alt+上下键）。不给就不能换。 */
  onReorder?: (items: QueuedMessage[]) => void
  className?: string
}

export function ChatQueue({ items, onEdit, onRemove, onReorder, className }: ChatQueueProps) {
  const still = useReducedMotion()
  const count = items.length
  const hidden = Math.max(0, count - (QUEUE.maxPeek + 1))

  // 收着时又进来一条：整摞往上一弹再落回去，不然露边满了以后加进来看不出变化
  const last = useRef(count)
  const [bump, setBump] = useState(false)
  useLayoutEffect(() => {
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

  // 键盘删了、换了顺序以后，焦点落回卡片上（换顺序时元素会被挪走，焦点会丢）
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
    if (event.key === 'Enter' || event.key === 'F2') {
      event.preventDefault()
      onEdit(item)
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      focusNext.current = index
      onRemove(item)
    } else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      // 往上是往后排（离输入框远），往下是往前排
      move(index, event.key === 'ArrowUp' ? 1 : -1)
    }
  }

  return (
    <div
      className={cx('lark-chat-queue', still && 'lark-chat-still', className)}
      style={{ height: collapsedHeight(count), '--lark-chat-queue-expanded': `${expandedHeight(count)}px` } as CSSProperties}
    >
      <div className={cx('lark-chat-queue__stack', bump && 'lark-chat-queue__stack--bump')}>
        <span className="lark-chat-queue__gutter" aria-hidden="true">
          {hidden > 0 && <span className="lark-chat-queue__count">{count}</span>}
          {iconNode(<CornerDownRight />)}
        </span>
        <ul ref={list} className="lark-chat-queue__list" aria-label={`排队中的消息，共 ${count} 条`}>
          {items.map((item, i) => (
            <Card key={item.id} item={item} index={i} onEdit={onEdit} onRemove={onRemove} onKeyDown={(e) => onKey(e, item, i)} still={still} />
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
  onKeyDown,
  still,
}: {
  item: QueuedMessage
  index: number
  onEdit: (item: QueuedMessage) => void
  onRemove: (item: QueuedMessage) => void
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
      onDoubleClick={() => onEdit(item)}
      onKeyDown={onKeyDown}
    >
      <span className="lark-chat-queue__text">{item.text}</span>
      <span className="lark-chat-queue__actions">
        <Tooltip title="编辑">
          <Button variant="icon" size="sm" icon={<Pencil />} aria-label={`编辑排队的消息：${item.text}`} onClick={() => onEdit(item)} />
        </Tooltip>
        <Tooltip title="删除">
          <Button variant="icon" size="sm" icon={<X />} aria-label={`删除排队的消息：${item.text}`} onClick={() => onRemove(item)} />
        </Tooltip>
      </span>
    </li>
  )
}
