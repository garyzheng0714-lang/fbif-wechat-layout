import { ChevronsLeft, ChevronsRight } from 'lucide-react'
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useReducedMotion } from '../../useMediaQuery'
import { Anchor, type AnchorItem } from '../anchor/Anchor'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'

export interface AnchorLayoutProps extends HTMLAttributes<HTMLDivElement> {
  items: AnchorItem[]
  placement?: 'left' | 'right'
  tocTitle?: ReactNode
  collapsible?: boolean
  collapsed?: boolean
  defaultCollapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  getContainer?: () => HTMLElement | Window | null
  offsetTop?: number
  children?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

export function AnchorLayout({
  items,
  placement = 'left',
  tocTitle = '目录',
  collapsible = true,
  collapsed,
  defaultCollapsed = false,
  onCollapsedChange,
  getContainer,
  offsetTop = 16,
  children,
  className,
  style,
  ref,
  ...rest
}: AnchorLayoutProps) {
  const [isCollapsed, setCollapsed] = useControlled(collapsed, defaultCollapsed, onCollapsedChange)
  const still = useReducedMotion()
  const collapseIcon =
    placement === 'left' ? (isCollapsed ? <ChevronsRight /> : <ChevronsLeft />) : isCollapsed ? <ChevronsLeft /> : <ChevronsRight />
  const toggleLabel = isCollapsed ? '展开目录' : '收起目录'

  return (
    <div ref={ref} {...rest} className={cx('lark-pl-anchor', placement === 'right' && 'lark-pl-anchor--right', still && 'lark-pl-still', className)} style={style}>
      <aside className={cx('lark-pl-anchor__toc', isCollapsed && 'lark-pl-anchor__toc--collapsed')} aria-label="页面目录">
        <div className="lark-pl-anchor__toc-head">
          {!isCollapsed && <span className="lark-pl-anchor__toc-title">{tocTitle}</span>}
          {collapsible && (
            <Tooltip title={toggleLabel}>
              <button
                type="button"
                className="lark-pl-anchor__toc-toggle"
                aria-label={toggleLabel}
                aria-expanded={!isCollapsed}
                onClick={() => setCollapsed(!isCollapsed)}
              >
                {iconNode(collapseIcon)}
              </button>
            </Tooltip>
          )}
        </div>
        {!isCollapsed && <Anchor items={items} getContainer={getContainer} offsetTop={offsetTop} affix={false} />}
      </aside>
      <div className="lark-pl-anchor__main">{children}</div>
    </div>
  )
}
