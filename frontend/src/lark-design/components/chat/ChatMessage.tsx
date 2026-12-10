import type { HTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { useEnter, useReducedMotion, useTouch } from './motion'

export interface ChatMessageProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  from: 'user' | 'assistant'
  children?: ReactNode
  thinking?: ReactNode
  time?: ReactNode
  actions?: ReactNode
  animate?: boolean
  ref?: Ref<HTMLDivElement>
}

export function ChatMessage({ from, children, thinking, time, actions, animate = false, className, ref, ...rest }: ChatMessageProps) {
  const still = useReducedMotion()
  const entering = useEnter(animate && !still)
  const touch = useTouch()
  const showTime = from === 'user' && time != null
  return (
    <div
      ref={ref}
      {...rest}
      className={cx(
        'lark-chat-message',
        `lark-chat-message--${from}`,
        entering && 'lark-chat-message--from',
        touch && 'lark-chat-message--touch',
        still && 'lark-chat-still',
        className,
      )}
    >
      {thinking}
      {children != null && children !== '' && children !== false && <div className="lark-chat-message__bubble">{children}</div>}
      {(showTime || actions != null) && (
        <div className="lark-chat-message__meta">
          {showTime && <span className="lark-chat-message__time">{time}</span>}
          {actions != null && <span className="lark-chat-message__actions">{actions}</span>}
        </div>
      )}
    </div>
  )
}
