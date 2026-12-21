import type { ReactNode } from 'react'
import { cx } from '../../cx'
import { openMsg } from '../msg/Msg'
import { Notice, type NoticeProps, type NoticeType } from '../notice/Notice'

export type ToastProps = Omit<NoticeProps, 'banner' | 'center'>

export function Toast({ className, ...rest }: ToastProps) {
  return <Notice {...rest} className={cx(className, 'lark-toast')} />
}

export interface OpenToastOptions {
  type?: NoticeType
  loading?: boolean
  closable?: boolean
  duration?: number
}

export function openToast(content: ReactNode, { type = 'info', loading = false, closable = false, duration = loading ? 0 : 3000 }: OpenToastOptions = {}) {
  let close = () => {}
  close = openMsg(
    <Toast
      type={type}
      loading={loading}
      closable={closable}
      onClose={(e) => {
        e.preventDefault()
        close()
      }}
    >
      {content}
    </Toast>,
    { placement: 'top', duration, animation: 'toast--animation' },
  )
  return close
}
