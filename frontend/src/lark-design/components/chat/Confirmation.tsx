import { Check, Close } from '../../icons'
import { useId, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'

export type ConfirmationState = 'requested' | 'approved' | 'denied'

export interface ConfirmationProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  state?: ConfirmationState
  onApprove?: () => void
  onDeny?: () => void
  approveLabel?: string
  denyLabel?: string
  approvedLabel?: string
  deniedLabel?: string
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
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
  ref,
  ...rest
}: ConfirmationProps) {
  const titleId = useId()
  const descId = useId()
  const described = description != null
  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={titleId}
      aria-describedby={described ? descId : undefined}
      {...rest}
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
            <Button variant="filled" color="primary" size="sm" className="lark-chat-confirm__approve" onClick={onApprove}>
              {approveLabel}
            </Button>
            <Button variant="outlined" size="sm" className="lark-chat-confirm__deny" onClick={onDeny}>
              {denyLabel}
            </Button>
          </>
        ) : (
          <span role="status" className="lark-chat-confirm__answer">
            {iconNode(state === 'approved' ? <Check /> : <Close />)}
            {state === 'approved' ? approvedLabel : deniedLabel}
          </span>
        )}
      </div>
    </div>
  )
}
