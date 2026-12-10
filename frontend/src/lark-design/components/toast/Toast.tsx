import type { ReactNode } from 'react'
import { cx } from '../../cx'
import { openMsg } from '../msg/Msg'
import { Notice, type NoticeProps, type NoticeType } from '../notice/Notice'

export type ToastProps = Omit<NoticeProps, 'banner' | 'center'>

/**
 * 顶上弹出的一条提示：就是一条 Notice，外加阴影、最宽 600、进出场动效。
 * 一般不直接摆，用 openToast 弹；要自己放进消息容器（Msg）时，Msg 的 animation 给 'toast--animation'。
 */
export function Toast({ className, ...rest }: ToastProps) {
  return <Notice {...rest} className={cx(className, 'lark-toast')} />
}

export interface OpenToastOptions {
  /** 哪种提示：信息（默认）、成功、警告、出错。 */
  type?: NoticeType
  /** 正在处理：前面的图标换成转圈。 */
  loading?: boolean
  /** 右边带关闭按钮。 */
  closable?: boolean
  /** 多少毫秒后自己收起，默认 3000；转圈的默认不自己收（0），等调用返回的关闭函数。 */
  duration?: number
}

/**
 * 在窗口顶上居中弹一条提示，返回关掉它的函数。
 * 和飞书后台一样放在页面最外层、顶上居中的消息容器里（离顶 32），一条条往下排，从上面滑下来、淡入淡出。
 */
export function openToast(content: ReactNode, { type = 'info', loading = false, closable = false, duration = loading ? 0 : 3000 }: OpenToastOptions = {}) {
  let close = () => {}
  close = openMsg(
    <Toast type={type} loading={loading} closable={closable} onClose={() => close()}>
      {content}
    </Toast>,
    { placement: 'top', duration, animation: 'toast--animation' },
  )
  return close
}
