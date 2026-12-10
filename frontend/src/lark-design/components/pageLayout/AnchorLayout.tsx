import { ChevronsLeft, ChevronsRight } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { Anchor, type AnchorItem } from '../anchor/Anchor'
import { iconNode } from '../icon/icon'

export interface AnchorLayoutProps {
  /** 锚点目录项（href 对应正文各卡片或分区的 id）。 */
  items: AnchorItem[]
  /** 目录位置：left（应用审核规则、会议室设置）或 right（绩效统计报表、招聘角色权限）。 */
  placement?: 'left' | 'right'
  /** 目录标题（可选）。 */
  tocTitle?: ReactNode
  /** 是否允许折叠目录，默认 true。 */
  collapsible?: boolean
  collapsed?: boolean
  defaultCollapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  /** 传给底层 Anchor 的滚动容器与偏移。 */
  getContainer?: () => HTMLElement | Window | null
  offsetTop?: number
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

/** 飞书锚点目录 + 堆叠设置/分析卡布局：支持左置或右置可折叠目录，适配长配置页与长数据报告页。 */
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
}: AnchorLayoutProps) {
  const [isCollapsed, setCollapsed] = useControlled(collapsed, defaultCollapsed, onCollapsedChange)
  const collapseIcon =
    placement === 'left' ? (isCollapsed ? <ChevronsRight /> : <ChevronsLeft />) : isCollapsed ? <ChevronsLeft /> : <ChevronsRight />

  return (
    <div className={cx('lark-pl-anchor', placement === 'right' && 'lark-pl-anchor--right', className)} style={style}>
      <aside className={cx('lark-pl-anchor__toc', isCollapsed && 'lark-pl-anchor__toc--collapsed')} aria-label="页面目录">
        <div className="lark-pl-anchor__toc-head">
          {!isCollapsed && <span className="lark-pl-anchor__toc-title">{tocTitle}</span>}
          {collapsible && (
            <button
              type="button"
              className="lark-pl-anchor__toc-toggle"
              aria-label={isCollapsed ? '展开目录' : '收起目录'}
              aria-expanded={!isCollapsed}
              onClick={() => setCollapsed(!isCollapsed)}
            >
              {iconNode(collapseIcon)}
            </button>
          )}
        </div>
        {!isCollapsed && <Anchor items={items} getContainer={getContainer} offsetTop={offsetTop} affix={false} />}
      </aside>
      <div className="lark-pl-anchor__main">{children}</div>
    </div>
  )
}
