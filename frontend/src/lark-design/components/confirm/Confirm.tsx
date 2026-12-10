import { CircleAlert, CircleCheck, CircleX, Info, TriangleAlert } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { useConfirmAction } from './useConfirmAction'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { Dialog, type DialogProps } from '../dialog/Dialog'
import { iconNode } from '../icon/icon'

// 结构照飞书样式表的选择器推（量过的后台页面里没找到实例），和弹窗（ud__modal）同一套外壳：
// 对话框内容框同时是 div.ud__confirm >
//   div.ud__confirm__content.ud__confirm-<类型>(.ud__confirm-hasIcon) >
//     div.ud__confirm__header > div.ud__confirm__title（span.universe-icon.ud__confirm__icon + div.ud__confirm__titleContent）+ div.ud__confirm__body
//     div.ud__confirm__footer > div.ud__confirm__footer__extraAction + div.ud__confirm__footer__btns
// 正文往右缩 40（样式表写的），图标 24 加 16 的空正好对齐；这两个数飞书写在元素上，这里也写在元素上。

export type ConfirmType = 'info' | 'success' | 'warning' | 'error' | 'confirm'

export interface ConfirmProps extends Pick<DialogProps, 'open' | 'width' | 'centered' | 'mask' | 'container' | 'inline' | 'className' | 'style'> {
  /** 哪种提示：图标和颜色跟着换，默认 confirm（橙色问询）。 */
  type?: ConfirmType
  title?: ReactNode
  /** 正文。 */
  children?: ReactNode
  /** 换掉标题前的图标（放 Lucide 图标）；给 null 不要图标。 */
  icon?: ReactNode | null
  /** 底栏左边放的额外操作（比如“不再提示”勾选框）。 */
  extra?: ReactNode
  /** 换掉整个底栏的按钮；给 null 不要底栏。 */
  footer?: ReactNode | null
  okText?: ReactNode
  cancelText?: ReactNode
  /** 要不要取消按钮。默认只有 confirm 类型有，其余是只有“知道了”那种单按钮。 */
  showCancel?: boolean
  /** 点确定：返回 Promise 时确定按钮转圈，成功后关上，失败就留着。 */
  onOk?: () => unknown
  /** 点取消、按退出键：返回 Promise 时取消按钮转圈，成功后关上。 */
  onCancel?: () => unknown
  /** 该关上了（确定、取消做完以后），在这里把 open 改成 false。 */
  onClose?: () => void
  /** 点遮罩关上（算取消），默认不关。 */
  maskClosable?: boolean
}

const isPromise = (v: unknown): v is Promise<unknown> => !!v && typeof (v as Promise<unknown>).then === 'function'

const ICONS: Record<ConfirmType, ReactNode> = {
  info: <Info />,
  success: <CircleCheck />,
  warning: <TriangleAlert />,
  error: <CircleX />,
  confirm: <CircleAlert />,
}

/**
 * 确认框：小号对话框，标题前一个彩色图标，下面正文，右下角确定、取消。确定、取消可以是异步的，做完再关。
 * 不想自己管开关就用 openConfirm。
 */
export function Confirm({
  type = 'confirm',
  title,
  children,
  icon,
  extra,
  footer,
  okText = '确定',
  cancelText = '取消',
  showCancel = type === 'confirm',
  onOk,
  onCancel,
  onClose,
  maskClosable = false,
  width,
  className,
  ...dialog
}: ConfirmProps) {
  const titleId = useId()
  const { busy, run } = useConfirmAction(dialog.open)
  const shownIcon = icon === null ? null : (icon ?? ICONS[type])

  return (
    <Dialog
      {...dialog}
      size="sm"
      width={width}
      maskClosable={maskClosable}
      onClose={() => void run('cancel', onCancel, onClose)}
      aria-labelledby={title != null ? titleId : undefined}
      className={cx('lark-confirm', className)}
    >
      <div className={cx('lark-confirm__content', `lark-confirm-${type}`, shownIcon != null && 'lark-confirm-hasIcon')}>
        <div className="lark-confirm__header">
          <div className="lark-confirm__title">
            {shownIcon != null && iconNode(shownIcon, 'lark-confirm__icon', { style: { fontSize: 24, marginRight: 16, flex: 'none', alignSelf: 'flex-start' } })}
            <div className="lark-confirm__titleContent" id={titleId}>
              {title}
            </div>
          </div>
          {children != null && <div className="lark-confirm__body">{children}</div>}
        </div>
        {footer !== null && (
          <div className="lark-confirm__footer">
            {extra != null && <div className="lark-confirm__footer__extraAction">{extra}</div>}
            {footer ?? (
              // 样式表里底栏按钮是倒着排的一行（row-reverse），所以确定写在前面、显示在右边
              <div className="lark-confirm__footer__btns">
                <Button variant="filled" color={type === 'error' ? 'danger' : 'primary'} loading={busy === 'ok'} disabled={busy === 'cancel'} onClick={() => void run('ok', onOk, onClose)}>
                  {okText}
                </Button>
                {showCancel && (
                  <Button loading={busy === 'cancel'} disabled={busy === 'ok'} onClick={() => void run('cancel', onCancel, onClose)}>
                    {cancelText}
                  </Button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}

export type OpenConfirmOptions = Omit<ConfirmProps, 'open' | 'onClose' | 'inline' | 'children'> & {
  /** 正文。 */
  content?: ReactNode
}

export interface ConfirmHandle {
  /** 直接关上（不调 onOk、onCancel）。 */
  close: () => void
  /** 改标题、正文这些（比如倒计时）。 */
  update: (next: Partial<OpenConfirmOptions>) => void
  /** 点了确定（并且做完了）是 true，取消、关上是 false。 */
  result: Promise<boolean>
}

// 和对话框出场动画一样长，走完再拿掉
const EXIT_MS = 300

/**
 * 在任意地方弹一个确认框，不用自己放组件、管开关。返回关掉、更新它的办法，和一个等用户选完的 result。
 *   const { result } = openConfirm({ type: 'warning', title: '删除这条记录？', content: '删了找不回来', onOk: () => api.remove(id) })
 *   if (await result) …
 */
export function openConfirm(options: OpenConfirmOptions): ConfirmHandle {
  const holder = document.createElement('div')
  document.body.appendChild(holder)
  const root = createRoot(holder)
  let current: OpenConfirmOptions = options
  let open = true
  let settle: (ok: boolean) => void = () => {}
  const result = new Promise<boolean>((resolve) => (settle = resolve))
  let outcome = false

  const render = () => {
    const { content, onOk, ...rest } = current
    root.render(
      <Confirm
        {...rest}
        open={open}
        onOk={() => {
          const r = onOk?.()
          // 确定做完（同步的马上、异步的成功以后）才算确定
          if (isPromise(r)) return r.then(() => (outcome = true))
          outcome = true
          return r
        }}
        onClose={close}
      >
        {content}
      </Confirm>,
    )
  }
  function close() {
    if (!open) return
    open = false
    settle(outcome)
    render()
    setTimeout(() => {
      root.unmount()
      holder.remove()
    }, EXIT_MS)
  }
  render()
  return {
    close,
    update: (next) => {
      current = { ...current, ...next }
      if (open) render()
    },
    result,
  }
}
