import { ChevronDown, ChevronUp } from 'lucide-react'
import { useState, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'

export interface FilterField {
  key: string
  label: ReactNode
  control: ReactNode
  span?: number
}

export interface FilterBarProps extends HTMLAttributes<HTMLDivElement> {
  fields: FilterField[]
  columns?: 2 | 3 | 4
  collapseAfter?: number
  onSearch?: () => void
  onReset?: () => void
  searchText?: ReactNode
  resetText?: ReactNode
  loading?: boolean
  extra?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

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
  ref,
  ...rest
}: FilterBarProps) {
  const [expanded, setExpanded] = useState(false)
  const canCollapse = collapseAfter != null && fields.length > collapseAfter

  return (
    <div ref={ref} {...rest} className={cx('lark-pl-filter', className)} style={style}>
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

export interface BatchBarProps extends HTMLAttributes<HTMLDivElement> {
  count: number
  total?: number
  onSelectAll?: () => void
  onClear?: () => void
  actions?: ReactNode
  visible?: boolean
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

export function BatchBar({ count, total, onSelectAll, onClear, actions, visible, className, style, ref, ...rest }: BatchBarProps) {
  const show = visible ?? count > 0
  if (!show) return null
  return (
    <div ref={ref} role="region" aria-label="批量操作" {...rest} className={cx('lark-pl-batch', className)} style={style}>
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
