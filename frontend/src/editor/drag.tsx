import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { GripVertical } from 'lucide-react'

// 编辑器里共用的拖动：跟住指针（裁剪框平移也用）、按把手上下拖动排序（更多文章卡片、FoodTalks 拖尾片段）。

/** 跟住按下的那根指针，直到松开（completed=true）或取消、失焦（false）。 */
export function followPointer(pointerId: number, move: (event: PointerEvent) => void, finish?: (completed: boolean) => void) {
  const controller = new AbortController()
  const options = { signal: controller.signal }
  const end = (completed: boolean) => {
    controller.abort()
    finish?.(completed)
  }
  window.addEventListener('pointermove', event => event.pointerId === pointerId && move(event), options)
  window.addEventListener('pointerup', event => event.pointerId === pointerId && end(true), options)
  window.addEventListener('pointercancel', event => event.pointerId === pointerId && end(false), options)
  window.addEventListener('blur', () => end(false), options)
}

/** 指针在第几个之前（按各项中线算），过了最后一个中线就是末尾。 */
export function dropSlot(clientY: number, rects: Pick<DOMRect, 'top' | 'height'>[]): number {
  const slot = rects.findIndex(rect => clientY < rect.top + rect.height / 2)
  return slot < 0 ? rects.length : slot
}

/** 把第 from 个插到第 slot 个前面后，它落在第几位；没挪动给 null。 */
export function dropTarget(from: number, slot: number): number | null {
  if (slot === from || slot === from + 1) return null
  return slot > from ? slot - 1 : slot
}

/**
 * 按把手拖动排序：列表里每项带 data-drag-key，松手时插到蓝线那里，调 onMove(key, 新位置)。
 * itemClass 给每项拼上拖动中、蓝线在上、蓝线在下的样式名。
 */
export function useDragSort(onMove: (key: string, to: number) => void) {
  const listRef = useRef<HTMLDivElement>(null)
  const [dragKey, setDragKey] = useState<string | null>(null)
  const [slot, setSlot] = useState<number | null>(null)
  const start = (key: string, index: number, event: ReactPointerEvent) => {
    if (event.button !== 0) return
    const list = listRef.current
    if (!list) return
    event.preventDefault()
    let target = index
    setDragKey(key)
    setSlot(index)
    followPointer(
      event.pointerId,
      move => {
        const rects = Array.from(list.querySelectorAll<HTMLElement>('[data-drag-key]')).map(el => el.getBoundingClientRect())
        target = dropSlot(move.clientY, rects)
        setSlot(target)
      },
      completed => {
        setDragKey(null)
        setSlot(null)
        const to = completed ? dropTarget(index, target) : null
        if (to != null) onMove(key, to)
      },
    )
  }
  const itemClass = (key: string, index: number, count: number) =>
    [
      'ed-sortable-item',
      dragKey === key && 'is-dragging',
      dragKey !== key && slot === index && 'is-drop-before',
      slot === count && index === count - 1 && 'is-drop-after',
    ]
      .filter(Boolean)
      .join(' ')
  return { listRef, dragKey, start, itemClass }
}

/** 拖动把手：按住它上下拖。 */
export function DragGrip({ onPointerDown }: { onPointerDown: (event: ReactPointerEvent) => void }) {
  return (
    <span className="ed-grip" aria-label="拖动排序" onPointerDown={onPointerDown}>
      <GripVertical aria-hidden />
    </span>
  )
}
