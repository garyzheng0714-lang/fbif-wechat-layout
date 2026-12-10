import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'

export interface SplitViewProps {
  /** 左侧主面板（组织树、角色列表、筛选列表、配置表单、参考资料等）。 */
  aside: ReactNode
  /** 中间主内容区（成员表、实时预览、详情正文、审阅表单等）。 */
  children: ReactNode
  /** 可选第三栏右侧面板（群设置、属性检查器、辅助目录、参与者栏等）。 */
  right?: ReactNode
  /** 左栏宽度（像素或 CSS 宽），默认 260。 */
  asideWidth?: number | string
  /** 右栏宽度（像素或 CSS 宽），默认 320。 */
  rightWidth?: number | string
  /** 是否允许折叠左栏（带居中 `< / >` 折叠手柄，参考飞书成员管理与会议室树）。 */
  collapsible?: boolean
  collapsed?: boolean
  defaultCollapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  /** 是否带外框卡片边框（嵌入式分屏用 true，贴满页面主体用 false）。 */
  bordered?: boolean
  /** 比例模式：fixed 左栏固定宽右栏自适应（树+表/列表+详情）；equal 左右均分或 45/55（配置+预览/左参考+右打分）。 */
  mode?: 'fixed' | 'equal'
  className?: string
  style?: CSSProperties
}

const cssSize = (v: number | string) => (typeof v === 'number' ? `${v}px` : v)

/** 通用双栏 / 三栏可折叠分屏容器：统一覆盖左树右表、左列表右详情、左配置右预览、左参考右打分、消息/审批三栏。 */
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
}: SplitViewProps) {
  const [isCollapsed, setCollapsed] = useControlled(collapsed, defaultCollapsed, onCollapsedChange)

  return (
    <div
      className={cx(
        'lark-pl-split',
        `lark-pl-split--${mode}`,
        bordered && 'lark-pl-split--bordered',
        isCollapsed && 'lark-pl-split--collapsed',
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
          <button
            type="button"
            className="lark-pl-split__toggle"
            aria-label={isCollapsed ? '展开左侧栏' : '收起左侧栏'}
            aria-expanded={!isCollapsed}
            onClick={() => setCollapsed(!isCollapsed)}
          >
            {iconNode(isCollapsed ? <ChevronRight /> : <ChevronLeft />)}
          </button>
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
