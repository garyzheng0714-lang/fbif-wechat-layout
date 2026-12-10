import { useRef, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useOverlay } from '../../useOverlay'
import { transitionClass, useTransition, type TransitionTimeout } from '../../useTransition'
import { Portal } from '../portal/Portal'

export interface DialogProps {
  /** 开着还是关着。打开时遮罩淡入、内容框放大淡入，关上时反过来，走完才从页面上拿掉。 */
  open: boolean
  /** 按退出键、点遮罩时调，在这里把 open 改成 false。 */
  onClose?: () => void
  /** 内容框宽度档：420、600（默认）、自适应最宽 840、自适应最宽 1080。 */
  size?: 'sm' | 'md' | 'lg' | 'xl'
  /** 直接给宽度，盖过 size 的宽度。 */
  width?: number | string
  /** 上下居中（默认）；关掉就离顶 100。 */
  centered?: boolean
  /** 后面的半透明遮罩，默认有。 */
  mask?: boolean
  /** 点内容框外面关掉，默认是。 */
  maskClosable?: boolean
  /** 挂到哪个元素末尾，默认 body。 */
  container?: HTMLElement
  /** 不挂出去，就在原地渲染。 */
  inline?: boolean
  /** 落在内容框（role=dialog 那一层）上。 */
  className?: string
  style?: CSSProperties
  /** 内容框里标题那一块的 id，读屏软件拿它念对话框的名字。 */
  'aria-labelledby'?: string
  children?: ReactNode
}

// 和飞书样式表里遮罩、内容框的动效时长一致：进来 0.4 秒，出去 0.3 秒
const TIMEOUT: TransitionTimeout = { appear: 400, enter: 400, exit: 300 }

/**
 * 对话框外壳：遮罩、铺满整屏的一层、居中的内容框，挂在 body 末尾。里面放什么自己定，带标题和按钮的弹窗用 Modal。
 * 打开时锁住页面滚动、焦点移进来、Tab 只在里面转，按退出键或点内容框外面关掉，关上后焦点还回去。
 */
export function Dialog({
  open,
  onClose,
  size = 'md',
  width,
  centered = true,
  mask = true,
  maskClosable = true,
  container,
  inline,
  className,
  style,
  'aria-labelledby': labelledBy,
  children,
}: DialogProps) {
  const phase = useTransition(open, TIMEOUT)
  const wrapRef = useOverlay(open, onClose, { trapFocus: true })
  // 按下和松开都在内容框外面才算点了外面，免得在框里拖选文字拖到外面松手就关了
  const downOnWrap = useRef(false)
  if (phase === 'exited') return null

  return (
    <Portal container={container} inline={inline}>
      <div className="lark-dialog__root">
        {mask && <div className={cx('lark-dialog__mask', transitionClass('lark-dialog__mask-animation', phase))} />}
        {/* 量到的铺满层外面还套着一层没有类名的 div，照抄 */}
        <div>
          <div
            ref={wrapRef}
            tabIndex={-1}
            className={cx('lark-dialog__wrap', centered && 'lark-dialog--centered', transitionClass('lark-dialog__content-animation', phase))}
            onMouseDown={(e) => (downOnWrap.current = e.target === e.currentTarget)}
            onClick={(e) => {
              if (maskClosable && downOnWrap.current && e.target === e.currentTarget) onClose?.()
              downOnWrap.current = false
            }}
          >
            <div
              role="dialog"
              aria-modal
              aria-labelledby={labelledBy}
              className={cx('lark-dialog__content', `lark-dialog__content-${size}`, className)}
              style={width != null ? { width, ...style } : style}
            >
              {children}
            </div>
          </div>
        </div>
      </div>
    </Portal>
  )
}
