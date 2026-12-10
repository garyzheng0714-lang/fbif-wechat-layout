import type { HTMLAttributes, ReactNode } from 'react'
import { cx } from '../../cx'
import { useEnter, useReducedMotion, useTouch } from './motion'

// 对话里的一条消息。骨架照老组件库 Fluid Functionalism 的 ChatMessage（ui/chat-message.tsx）：
// 自己发的靠右、带浅色底的气泡；对方回的靠左、没有底色的正文；下面一行时间和操作按钮，鼠标移上来才显出来（位置一直占着，消息间距不跳）。
// 数字都在 参考/老组件库实测/对话界面-关键尺寸.json 的“消息”里。

export interface ChatMessageProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** 谁发的：user 自己（靠右、带底色），assistant 对方（靠左、纯正文）。 */
  from: 'user' | 'assistant'
  /**
   * 正文。字符串原样显示，保留换行。对方回的可以放几块内容（文字、代码块、确认卡片），排成一列，块与块隔 8。
   */
  children?: ReactNode
  /** 正文上面的思考过程（一般放 ThinkingSteps）。 */
  thinking?: ReactNode
  /** 时间，只有自己发的显示，调用方自己排好格式（比如“14:08”）。 */
  time?: ReactNode
  /** 图标按钮（复制、重新生成这类），和时间一起放在下面一行。 */
  actions?: ReactNode
  /** 挂上时放一段进场动效。新发出、新收到的给 true；打开页面就有的历史别给。 */
  animate?: boolean
}

export function ChatMessage({ from, children, thinking, time, actions, animate = false, className, ...rest }: ChatMessageProps) {
  const still = useReducedMotion()
  const entering = useEnter(animate && !still)
  const touch = useTouch()
  const showTime = from === 'user' && time != null
  return (
    <div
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
