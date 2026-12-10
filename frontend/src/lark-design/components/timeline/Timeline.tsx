import type { HTMLAttributes, Key, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

// 结构是照飞书样式表的选择器推的，量过的后台页面里没找到实例：
// ul.ud__timeline > li.ud__timeline-item > div.__oppsite-content + div.__seperator(div.__dot + div.__tail) + div.__content(__title、__des、__label)。
// 左右换边全靠 flex-direction 反过来，所以三块的先后不随 mode 变；中间那根线是绝对定位的，靠 justify-content 居中。
// 推的几处：label 放在正文这一侧、描述下面（飞书样式表只给了它灰色，看不出在哪边）；pending 用飞书的 --pending 再加 --status-notarrived，
// 字和点都是灰的；“oppsite”是飞书类名原来的拼法，照抄。

export type TimelineStatus = 'default' | 'success' | 'warning' | 'error' | 'pending'

export interface TimelineItem {
  key: Key
  title?: ReactNode
  description?: ReactNode
  /** 灰色小字，一般写时间。 */
  label?: ReactNode
  /** 线另一侧的内容；整条时间线都没有时，正文贴着线左边铺满。 */
  opposite?: ReactNode
  status?: TimelineStatus
  /** 换掉圆点，比如放一个 Lucide 图标。 */
  dot?: ReactNode
}

export interface TimelineProps extends HTMLAttributes<HTMLUListElement> {
  items: TimelineItem[]
  /** left 正文在线右边；right 正文在线左边；alt-left、alt-right 一条一边轮着来，分别从右边、左边开始。 */
  mode?: 'left' | 'right' | 'alt-left' | 'alt-right'
  /** 每条之间的距离：16、24、32。 */
  space?: 'sm' | 'md' | 'lg'
}

export function Timeline({ items, mode = 'left', space = 'md', className, ...rest }: TimelineProps) {
  const alt = mode === 'alt-left' || mode === 'alt-right'
  const noLabel = items.every((item) => item.opposite == null)
  return (
    <ul {...rest} className={cx('lark-timeline', `lark-timeline--space-${space}`, noLabel && 'lark-timeline--no-label', className)}>
      {items.map((item, i) => {
        const status = item.status ?? 'default'
        // alt-left 第一条正文在右（position-left 是线在左），alt-right 反过来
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
