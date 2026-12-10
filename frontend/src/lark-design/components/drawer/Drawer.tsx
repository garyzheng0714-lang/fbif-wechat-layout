import { X } from 'lucide-react'
import { useId, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useOverlay } from '../../useOverlay'
import { Button } from '../button/Button'
import { Portal } from '../portal/Portal'
import { ScrollArea } from '../scrollArea/ScrollArea'
import { Slide, type SlideDirection } from '../slide/Slide'

export type DrawerPlacement = 'right' | 'left' | 'top' | 'bottom'

export interface DrawerProps {
  /** 开着还是关着。打开时从边上滑进来，关上时滑出去、滑完才从页面上拿掉。 */
  open: boolean
  /** 点右上角关闭、按退出键、点遮罩时调，在这里把 open 改成 false。 */
  onClose?: () => void
  title?: ReactNode
  /** 标题下面的一块，比如一行说明或几个页签。 */
  extra?: ReactNode
  /** 底栏，一般放按钮；不给就没有底栏。 */
  footer?: ReactNode
  /** 从哪边出来，默认右边。 */
  placement?: DrawerPlacement
  /** 左右出来时是宽、上下出来时是高，默认 480（飞书成员详情抽屉）。 */
  size?: number
  /** 后面盖一层半透明遮罩、挡住页面。飞书成员详情抽屉没有，默认不要。 */
  mask?: boolean
  /** 有遮罩时点遮罩关掉，默认是。 */
  maskClosable?: boolean
  /** 右上角的关闭按钮，默认有。 */
  closable?: boolean
  /** 挂到哪个元素末尾，默认 body。 */
  container?: HTMLElement
  /** 不挂出去，就在原地渲染。 */
  inline?: boolean
  /** 落在滑出来的那块面板上。 */
  className?: string
  style?: CSSProperties
  /** 语义类型标记（如人物详情抽屉传 "person"），挂在抽屉面板根元素上供巡检与页面体检识别。 */
  'data-drawer-kind'?: string
  /** 内容区，超出时在里面滚。 */
  children?: ReactNode
}

// 抽屉在右边就往左滑进来，以此类推
const SLIDE: Record<DrawerPlacement, SlideDirection> = { right: 'left', left: 'right', top: 'down', bottom: 'up' }

// 飞书成员详情抽屉的头部、内容区、底栏身上都写着 20px 的内边距（内容区还带着 pd-md 这个类，样式表里没有它的规则）
const PADDING: CSSProperties = { padding: 20 }

/**
 * 抽屉：从窗口一边滑出来的面板，头部（标题、关闭）、能滚的内容区、底栏，挂在 body 末尾。
 * 打开时锁住页面滚动、焦点移进面板，按退出键关掉，关上后焦点还回去。
 */
export function Drawer({
  open,
  onClose,
  title,
  extra,
  footer,
  placement = 'right',
  size = 480,
  mask = false,
  maskClosable = true,
  closable = true,
  container,
  inline,
  className,
  style,
  'data-drawer-kind': drawerKind,
  children,
}: DrawerProps) {
  // 关上后要等滑出去走完再拿掉，所以自己记着还在不在页面上
  const [present, setPresent] = useState(open)
  if (open && !present) setPresent(true)
  const panelRef = useOverlay(open, onClose, { trapFocus: mask })
  const titleId = useId()
  if (!present) return null

  const across = placement === 'left' || placement === 'right'
  return (
    <Portal container={container} inline={inline}>
      <div className={cx('lark-drawer__root', `lark-drawer-${placement}`, 'lark-drawer-open')}>
        {/* 遮罩没量到实例：位置按样式表推（和面板同级、铺满），没有进出场动效，跟着抽屉一起挂上、拿掉 */}
        {mask && <div className="lark-drawer__mask" onClick={maskClosable ? onClose : undefined} />}
        <Slide in={open} direction={SLIDE[placement]} distance={size} onExited={() => setPresent(false)}>
          <div
            ref={panelRef}
            role="dialog"
            aria-modal={mask || undefined}
            aria-labelledby={title != null ? titleId : undefined}
            tabIndex={-1}
            data-drawer-kind={drawerKind}
            className={cx('lark-drawer__content__wrapper', className)}
            style={across ? { width: size, maxWidth: '100vw', ...style } : { height: size, maxHeight: '100dvh', ...style }}
          >
            <div className="lark-drawer__header" style={PADDING}>
              <div className="lark-drawer__header__content">
                <div className="lark-drawer__header__title" id={titleId}>
                  {title}
                </div>
                {closable && (
                  <div className="lark-drawer__close">
                    <Button variant="icon" icon={<X />} aria-label="关闭" onClick={onClose} />
                  </div>
                )}
              </div>
              <div className="lark-drawer__header__extra">{extra}</div>
            </div>
            {/* 量到的内容区有底栏时也带着 nofooter（它的下内边距被写在身上的 20px 盖掉，看不出来），照抄 */}
            <ScrollArea hideBar className="lark-drawer__content lark-drawer__content__nofooter lark-drawer__content__pd-md" style={PADDING}>
              {children}
            </ScrollArea>
            {footer != null && (
              <div className="lark-drawer__footer" style={PADDING}>
                {footer}
              </div>
            )}
          </div>
        </Slide>
      </div>
    </Portal>
  )
}
