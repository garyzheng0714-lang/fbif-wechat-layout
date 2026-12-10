import { Check, X } from 'lucide-react'
import { useId, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'

// 确认卡片：要动手之前先问一句（跑一条命令、发一封信这类），给“允许”“拒绝”两个按钮；答了以后按钮换成答复，卡片高度不变。
// 骨架照老组件库 Fluid Functionalism 的 Confirmation（ui/confirmation.tsx，它是一条 Banner）：
// 浅底圆角卡，左边一格图标（和标题第一行一样高），标题加粗；没有说明时按钮在标题右边，有说明（或窗口窄）时按钮挪到说明下面。
// 本库的提示条 Notice 固定是 role="alert"（一挂上就被读屏抢着念），这里是一个要回答的问题，用 role="group"，所以没直接套 Notice。
// 数字都在 参考/老组件库实测/对话界面-关键尺寸.json 的“确认卡片”里。

export type ConfirmationState = 'requested' | 'approved' | 'denied'

export interface ConfirmationProps {
  /** 问的事，写成“允许”“拒绝”能直接回答的问法。 */
  title: ReactNode
  /** 允许了会怎样，或者为什么要问。 */
  description?: ReactNode
  /** 左边的图标（Lucide），说明是哪类动作。 */
  icon?: ReactNode
  /** requested 显示按钮；approved、denied 显示答复。 */
  state?: ConfirmationState
  onApprove?: () => void
  onDeny?: () => void
  approveLabel?: string
  denyLabel?: string
  approvedLabel?: string
  deniedLabel?: string
  className?: string
  style?: CSSProperties
}

export function Confirmation({
  title,
  description,
  icon,
  state = 'requested',
  onApprove,
  onDeny,
  approveLabel = '允许',
  denyLabel = '拒绝',
  approvedLabel = '已允许',
  deniedLabel = '已拒绝',
  className,
  style,
}: ConfirmationProps) {
  const titleId = useId()
  const descId = useId()
  const described = description != null
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      aria-describedby={described ? descId : undefined}
      className={cx('lark-chat-confirm', described && 'lark-chat-confirm--described', className)}
      style={style}
    >
      {icon != null && iconNode(icon, 'lark-chat-confirm__icon')}
      <p id={titleId} className="lark-chat-confirm__title">
        {title}
      </p>
      {described && (
        <p id={descId} className="lark-chat-confirm__desc">
          {description}
        </p>
      )}
      <div className="lark-chat-confirm__actions">
        {state === 'requested' ? (
          <>
            {/* 主按钮先写，键盘先到它；摆的位置由样式定 */}
            <Button variant="filled" color="primary" size="sm" className="lark-chat-confirm__approve" onClick={onApprove}>
              {approveLabel}
            </Button>
            <Button variant="outlined" size="sm" className="lark-chat-confirm__deny" onClick={onDeny}>
              {denyLabel}
            </Button>
          </>
        ) : (
          // 和按钮一样高，答了以后卡片不变高
          <span role="status" className="lark-chat-confirm__answer">
            {iconNode(state === 'approved' ? <Check /> : <X />)}
            {state === 'approved' ? approvedLabel : deniedLabel}
          </span>
        )}
      </div>
    </div>
  )
}
