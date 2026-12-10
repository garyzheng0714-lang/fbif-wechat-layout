import { ChevronDown, ChevronUp } from 'lucide-react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'

export interface FilterField {
  key: string
  label: ReactNode
  control: ReactNode
  /** 占几列，默认 1。 */
  span?: number
}

export interface FilterBarProps {
  /** 筛选字段列表（标签在控件上方，自动按列数排布）。 */
  fields: FilterField[]
  /** 桌面端每行列数，默认 3（支持 2 / 3 / 4）。 */
  columns?: 2 | 3 | 4
  /** 超过几项后自动折进「展开更多筛选」（不传则全部显示）。 */
  collapseAfter?: number
  onSearch?: () => void
  onReset?: () => void
  searchText?: ReactNode
  resetText?: ReactNode
  loading?: boolean
  /** 工具条右侧扩展区（如「导出」「字段配置」按钮或计数）。 */
  extra?: ReactNode
  className?: string
  style?: CSSProperties
}

/** 飞书多条件查询筛选栏：浅灰圆角多列栅格 + 左查询重置 / 右导出工具栏，适用于日志、单据、工单与报表查询页。 */
export function FilterBar({
  fields,
  columns = 3,
  collapseAfter,
  onSearch,
  onReset,
  searchText = '查询',
  resetText = '重置',
  loading = false,
  extra,
  className,
  style,
}: FilterBarProps) {
  const [expanded, setExpanded] = useState(false)
  const canCollapse = collapseAfter != null && fields.length > collapseAfter

  return (
    <div className={cx('lark-pl-filter', className)} style={style}>
      <div className={cx('lark-pl-filter__panel', `lark-pl-filter__panel--cols-${columns}`)}>
        {fields.map((f, index) => {
          const span = f.span && f.span > 1 ? Math.min(f.span, columns) : 1
          return (
            <div
              key={f.key}
              hidden={canCollapse && !expanded && index >= collapseAfter}
              className={cx('lark-pl-filter__field', span > 1 && `lark-pl-filter__field--span-${span}`)}
            >
              <label className="lark-pl-filter__label">{f.label}</label>
              <div className="lark-pl-filter__control">{f.control}</div>
            </div>
          )
        })}
      </div>
      {(onSearch || onReset || canCollapse || extra != null) && (
        <div className="lark-pl-filter__actions">
          <div className="lark-pl-filter__actions-left">
            {onSearch && (
              <Button variant="filled" color="primary" loading={loading} onClick={onSearch}>
                {searchText}
              </Button>
            )}
            {onReset && (
              <Button variant="outlined" onClick={onReset}>
                {resetText}
              </Button>
            )}
            {canCollapse && (
              <Button
                variant="outlined"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
                icon={expanded ? <ChevronUp /> : <ChevronDown />}
              >
                {expanded ? '收起筛选' : '更多筛选'}
              </Button>
            )}
          </div>
          {extra != null && <div className="lark-pl-filter__actions-right">{extra}</div>}
        </div>
      )}
    </div>
  )
}

export interface BatchBarProps {
  /** 已选数量，为 0 时不显示（除非 visible 显式为 true）。 */
  count: number
  /** 总条数（传入且大于 count 时展示「选择全部」入口）。 */
  total?: number
  onSelectAll?: () => void
  onClear?: () => void
  /** 批量操作按钮组。 */
  actions?: ReactNode
  visible?: boolean
  className?: string
  style?: CSSProperties
}

/** 表格多选后的底部固定批量操作条（参考飞书批量移除 / 批量导入人员）。 */
export function BatchBar({ count, total, onSelectAll, onClear, actions, visible, className, style }: BatchBarProps) {
  const show = visible ?? count > 0
  if (!show) return null
  return (
    <div className={cx('lark-pl-batch', className)} style={style} role="region" aria-label="批量操作">
      <div className="lark-pl-batch__left">
        {actions != null && <div className="lark-pl-batch__actions">{actions}</div>}
        <span className="lark-pl-batch__count">已选 {count} 项</span>
        {total != null && total > count && onSelectAll && (
          <Button variant="text" color="primary" size="sm" onClick={onSelectAll}>
            选择全部 ({total})
          </Button>
        )}
      </div>
      {onClear && (
        <Button variant="text" color="primary" size="sm" onClick={onClear}>
          取消选择
        </Button>
      )}
    </div>
  )
}
