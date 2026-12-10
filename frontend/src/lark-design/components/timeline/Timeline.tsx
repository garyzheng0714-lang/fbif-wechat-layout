import type { HTMLAttributes, Key, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export type TimelineStatus = 'default' | 'success' | 'warning' | 'error' | 'pending'

export interface TimelineItem {
  key: Key
  title?: ReactNode
  description?: ReactNode
  label?: ReactNode
  opposite?: ReactNode
  status?: TimelineStatus
  dot?: ReactNode
}

export interface TimelineProps extends HTMLAttributes<HTMLUListElement> {
  items: TimelineItem[]
  mode?: 'left' | 'right' | 'alt-left' | 'alt-right'
  space?: 'sm' | 'md' | 'lg'
}

export function Timeline({ items, mode = 'left', space = 'md', className, ...rest }: TimelineProps) {
  const alt = mode === 'alt-left' || mode === 'alt-right'
  const noLabel = items.every((item) => item.opposite == null)
  return (
    <ul {...rest} className={cx('lark-timeline', `lark-timeline--space-${space}`, noLabel && 'lark-timeline--no-label', className)}>
      {items.map((item, i) => {
        const status = item.status ?? 'default'
        const position = alt && ((i % 2 === 0) === (mode === 'alt-left') ? 'left' : 'right')
        const custom = item.dot != null
        return (
          <li
            key={item.key}
            className={cx(
              'lark-timeline-item',
              `lark-timeline-item--mode-${mode}`,
              position && `lark-timeline-item--position-${position}`,
              status === 'pending' ? 'lark-timeline-item--pending lark-timeline-item--status-notarrived' : status !== 'default' && `lark-timeline-item--status-${status}`,
              custom && 'lark-timeline-item--custom-dot',
              i === items.length - 1 && 'lark-timeline-item-last',
            )}
          >
            <div className="lark-timeline-item__oppsite-content">{item.opposite}</div>
            <div className="lark-timeline-item__seperator">
              {custom ? iconNode(item.dot, 'lark-timeline-item__dot--custom') : <div className="lark-timeline-item__dot" />}
              <div className="lark-timeline-item__tail" />
            </div>
            <div className="lark-timeline-item__content">
              {item.title != null && <div className="lark-timeline-item__title">{item.title}</div>}
              {item.description != null && <div className="lark-timeline-item__des">{item.description}</div>}
              {item.label != null && <div className="lark-timeline-item__label">{item.label}</div>}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
