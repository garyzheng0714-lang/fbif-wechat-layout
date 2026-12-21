import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from '../../icons'
import { Children, isValidElement, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'

export interface LayoutProps extends HTMLAttributes<HTMLElement> {
  hasSider?: boolean
  className?: string
  style?: CSSProperties
  children?: ReactNode
  ref?: Ref<HTMLElement>
}

export interface LayoutPartProps extends HTMLAttributes<HTMLElement> {
  className?: string
  style?: CSSProperties
  children?: ReactNode
  ref?: Ref<HTMLElement>
}

export type SiderCollapseType = 'clickTrigger'

export interface LayoutSiderProps extends LayoutPartProps {
  width?: number | string
  collapsedWidth?: number
  collapsible?: boolean
  collapsed?: boolean
  defaultCollapsed?: boolean
  onCollapse?: (collapsed: boolean, type: SiderCollapseType) => void
  trigger?: ReactNode | null
  placement?: 'left' | 'right'
}

const px = (v: number | string) => (typeof v === 'number' ? `${v}px` : v)

export function Layout({ hasSider, className, style, children, ref, ...rest }: LayoutProps) {
  const sider = hasSider ?? Children.toArray(children).some((c) => isValidElement(c) && c.type === LayoutSider)
  return (
    <section ref={ref} {...rest} className={cx('lark-layout', sider && 'lark-layout--has-sider', className)} style={style}>
      {children}
    </section>
  )
}

export function LayoutHeader({ className, style, children, ref, ...rest }: LayoutPartProps) {
  return (
    <header ref={ref} {...rest} className={cx('lark-layout__header', className)} style={style}>
      {children}
    </header>
  )
}

export function LayoutContent({ className, style, children, ref, ...rest }: LayoutPartProps) {
  return (
    <main ref={ref} {...rest} className={cx('lark-layout__content', className)} style={style}>
      {children}
    </main>
  )
}

export function LayoutFooter({ className, style, children, ref, ...rest }: LayoutPartProps) {
  return (
    <footer ref={ref} {...rest} className={cx('lark-layout__footer', className)} style={style}>
      {children}
    </footer>
  )
}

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
  ref,
  ...rest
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
  const zeroTrigger = showTrigger && collapsedWidth === 0
  const label = isCollapsed ? '展开侧栏' : '收起侧栏'
  const arrow = isCollapsed !== right ? <ChevronRight /> : <ChevronLeft />
  const zeroArrow = isCollapsed !== right ? <ChevronsRight /> : <ChevronsLeft />

  return (
    <aside
      ref={ref}
      {...rest}
      className={cx(
        'lark-layout__sider',
        right && 'lark-layout__sider-right',
        showTrigger && !zeroTrigger && 'lark-layout__sider-has-trigger',
        zeroWidth && 'lark-layout__sider--zero-width',
        className,
      )}
      style={{ flex: `0 0 ${current}`, maxWidth: current, minWidth: current, width: current, ...style }}
    >
      <div className="lark-layout__sider__children">{children}</div>
      {showTrigger && (
        <Tooltip title={label}>
          {zeroTrigger ? (
            <span
              role="button"
              tabIndex={0}
              aria-label={label}
              aria-expanded={!isCollapsed}
              className={cx('lark-layout__sider--zero-width-trigger', right && 'lark-layout__sider--zero-width-trigger-right')}
              onClick={toggle}
              onKeyDown={onKey}
            >
              {trigger ?? iconNode(zeroArrow)}
            </span>
          ) : (
            <div
              role="button"
              tabIndex={0}
              aria-label={label}
              aria-expanded={!isCollapsed}
              className="lark-layout__sider-trigger"
              style={{ width: current }}
              onClick={toggle}
              onKeyDown={onKey}
            >
              {trigger ?? iconNode(arrow)}
            </div>
          )}
        </Tooltip>
      )}
    </aside>
  )
}
