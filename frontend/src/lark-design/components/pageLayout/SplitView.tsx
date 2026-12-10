import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useReducedMotion } from '../../useMediaQuery'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'

export interface SplitViewProps extends HTMLAttributes<HTMLDivElement> {
  aside: ReactNode
  children: ReactNode
  right?: ReactNode
  asideWidth?: number | string
  rightWidth?: number | string
  collapsible?: boolean
  collapsed?: boolean
  defaultCollapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  bordered?: boolean
  mode?: 'fixed' | 'equal'
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

const cssSize = (v: number | string) => (typeof v === 'number' ? `${v}px` : v)

export function SplitView({
  aside,
  children,
  right,
  asideWidth = 260,
  rightWidth = 320,
  collapsible = false,
  collapsed,
  defaultCollapsed = false,
  onCollapsedChange,
  bordered = false,
  mode = 'fixed',
  className,
  style,
  ref,
  ...rest
}: SplitViewProps) {
  const [isCollapsed, setCollapsed] = useControlled(collapsed, defaultCollapsed, onCollapsedChange)
  const toggleLabel = isCollapsed ? '展开左侧栏' : '收起左侧栏'
  const still = useReducedMotion()

  return (
    <div
      ref={ref}
      {...rest}
      className={cx(
        'lark-pl-split',
        `lark-pl-split--${mode}`,
        bordered && 'lark-pl-split--bordered',
        isCollapsed && 'lark-pl-split--collapsed',
        still && 'lark-pl-still',
        className,
      )}
      style={style}
    >
      <aside
        className="lark-pl-split__aside"
        style={mode === 'fixed' && !isCollapsed ? { width: cssSize(asideWidth) } : undefined}
        inert={isCollapsed}
      >
        <div className="lark-pl-split__aside-inner">{aside}</div>
      </aside>
      {collapsible && (
        <div className="lark-pl-split__rail">
          <Tooltip title={toggleLabel}>
            <button
              type="button"
              className="lark-pl-split__toggle"
              aria-label={toggleLabel}
              aria-expanded={!isCollapsed}
              onClick={() => setCollapsed(!isCollapsed)}
            >
              {iconNode(isCollapsed ? <ChevronRight /> : <ChevronLeft />)}
            </button>
          </Tooltip>
        </div>
      )}
      <div className="lark-pl-split__main">{children}</div>
      {right != null && (
        <aside className="lark-pl-split__right" style={{ width: cssSize(rightWidth) }}>
          {right}
        </aside>
      )}
    </div>
  )
}
