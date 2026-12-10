import { ChevronLeft, ChevronRight, PanelLeftOpen, PanelRightOpen } from 'lucide-react'
import { Children, isValidElement, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'

// 结构照飞书样式表的选择器推（量过的后台页面里没找到 ud__layout 实例）：
// section.ud__layout(--has-sider) > header.ud__layout__header / aside.ud__layout__sider / main.ud__layout__content / footer.ud__layout__footer。
// 侧栏里面包一层 ud__layout__sider__children；能收起时底下一条 ud__layout__sider-trigger（固定在窗口底），收到 0 宽时换成贴在侧栏外的小把手。

export interface LayoutProps {
  /** 里面有侧栏时横着排。不写时看直接子元素里有没有 LayoutSider。 */
  hasSider?: boolean
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

export interface LayoutPartProps {
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

export type SiderCollapseType = 'clickTrigger'

export interface LayoutSiderProps extends LayoutPartProps {
  /** 展开时的宽，默认 200。 */
  width?: number | string
  /** 收起后的宽，默认 64；给 0 就整个藏起来，外侧留一个小把手。 */
  collapsedWidth?: number
  /** 能不能收起：底下出一条收起、展开的按钮。 */
  collapsible?: boolean
  /** 收起没有（受控）。 */
  collapsed?: boolean
  /** 一开始收起没有（不受控）。 */
  defaultCollapsed?: boolean
  /** 收起、展开时调。 */
  onCollapse?: (collapsed: boolean, type: SiderCollapseType) => void
  /** 换掉底下那条按钮里的东西；给 null 不要这条（自己在别处放开关）。 */
  trigger?: ReactNode | null
  /** 侧栏在左边还是右边，默认左边。放右边时写在内容后面也行，样式表靠 order 把它排到右边。 */
  placement?: 'left' | 'right'
}

const px = (v: number | string) => (typeof v === 'number' ? `${v}px` : v)

/** 页面骨架：上、下、左右侧栏、中间内容。有侧栏时横着排，没有时竖着排。 */
export function Layout({ hasSider, className, style, children }: LayoutProps) {
  const sider = hasSider ?? Children.toArray(children).some((c) => isValidElement(c) && c.type === LayoutSider)
  return (
    <section className={cx('lark-layout', sider && 'lark-layout--has-sider', className)} style={style}>
      {children}
    </section>
  )
}

/** 顶栏：白底，高 64，左右各留 24。 */
export function LayoutHeader({ className, style, children }: LayoutPartProps) {
  return (
    <header className={cx('lark-layout__header', className)} style={style}>
      {children}
    </header>
  )
}

/** 中间内容：占满剩下的地方。 */
export function LayoutContent({ className, style, children }: LayoutPartProps) {
  return (
    <main className={cx('lark-layout__content', className)} style={style}>
      {children}
    </main>
  )
}

/** 底栏：灰底，四周留 24。 */
export function LayoutFooter({ className, style, children }: LayoutPartProps) {
  return (
    <footer className={cx('lark-layout__footer', className)} style={style}>
      {children}
    </footer>
  )
}

/**
 * 侧栏：默认宽 200，能收起（collapsible）时底下一条按钮（键盘回车、空格也能按），收起后宽变成 collapsedWidth。
 * collapsedWidth 给 0 时收起就整个藏掉，外侧露一个小把手，点它展开。
 */
export function LayoutSider({
  width = 200,
  collapsedWidth = 64,
  collapsible = false,
  collapsed,
  defaultCollapsed = false,
  onCollapse,
  trigger,
  placement = 'left',
  className,
  style,
  children,
}: LayoutSiderProps) {
  const [isCollapsed, setCollapsed] = useControlled(collapsed, defaultCollapsed)
  const toggle = () => {
    const next = !isCollapsed
    setCollapsed(next)
    onCollapse?.(next, 'clickTrigger')
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    toggle()
  }

  const current = px(isCollapsed ? collapsedWidth : width)
  const zeroWidth = isCollapsed && collapsedWidth === 0
  const right = placement === 'right'
  const showTrigger = collapsible && trigger !== null
  // 收到 0 宽时，原来那条按钮跟着侧栏没了，换成贴在侧栏外面的小把手
  const zeroTrigger = showTrigger && collapsedWidth === 0
  const label = isCollapsed ? '展开侧栏' : '收起侧栏'
  // 底下那条按钮上的箭头：朝着点了以后侧栏要去的方向
  const arrow = (isCollapsed !== right) ? <ChevronRight /> : <ChevronLeft />

  return (
    <aside
      className={cx(
        'lark-layout__sider',
        right && 'lark-layout__sider-right',
        showTrigger && !zeroTrigger && 'lark-layout__sider-has-trigger',
        zeroWidth && 'lark-layout__sider--zero-width',
        className,
      )}
      // 飞书（和它参照的组件库）把宽写在元素上：flex、最宽、最窄、宽四个一起写，收起展开时样式表里的过渡把它们一起动起来
      style={{ flex: `0 0 ${current}`, maxWidth: current, minWidth: current, width: current, ...style }}
    >
      <div className="lark-layout__sider__children">{children}</div>
      {showTrigger &&
        (zeroTrigger ? (
          <span
            role="button"
            tabIndex={0}
            aria-label={label}
            aria-expanded={!isCollapsed}
            className={cx('lark-layout__sider--zero-width-trigger', right && 'lark-layout__sider--zero-width-trigger-right')}
            onClick={toggle}
            onKeyDown={onKey}
          >
            {trigger ?? iconNode(right ? <PanelRightOpen /> : <PanelLeftOpen />)}
          </span>
        ) : (
          <div
            role="button"
            tabIndex={0}
            aria-label={label}
            aria-expanded={!isCollapsed}
            className="lark-layout__sider-trigger"
            // 这条固定在窗口底，宽跟着侧栏走
            style={{ width: current }}
            onClick={toggle}
            onKeyDown={onKey}
          >
            {trigger ?? iconNode(arrow)}
          </div>
        ))}
    </aside>
  )
}
