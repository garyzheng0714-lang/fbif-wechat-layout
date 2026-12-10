import type { CSSProperties, ReactNode } from 'react'
import { Fragment } from 'react'
import { cx } from '../../cx'
import { useGlide } from '../../useGlide'

export interface MetricItem {
  key: string
  label: ReactNode
  value: ReactNode
  /** 辅助变化说明（如「环比 +12%」）。 */
  delta?: ReactNode
  /** 变化方向着色。 */
  trend?: 'up' | 'down' | 'neutral'
  /** 数字语义色。 */
  tone?: 'default' | 'primary' | 'success' | 'warning' | 'danger'
  disabled?: boolean
}

export interface MetricGroup {
  key: string
  items: MetricItem[]
}

export interface MetricStripProps {
  /** 同框分组指标：相近指标放同一组，组内用 1px 细竖线分隔；组与组之间独立成卡。 */
  groups: MetricGroup[]
  /** 选中的指标 key（点一下即可做表格/工作台快捷筛选）。 */
  activeKey?: string
  onSelect?: (key: string) => void
  /** 右侧主操作位（宽屏与指标条同行右对齐）。 */
  extra?: ReactNode
  className?: string
  style?: CSSProperties
}

function MetricGroupCard({
  group,
  activeKey,
  onSelect,
}: {
  group: MetricGroup
  activeKey?: string
  onSelect?: (key: string) => void
}) {
  const glide = useGlide({ cls: 'lark-pl-metrics__glide', tag: 'span' })
  return (
    <div ref={glide.ref} className="lark-pl-metrics__group">
      {glide.layer}
      {group.items.map((item, idx) => {
        const active = activeKey != null && activeKey === item.key
        const interactive = !!onSelect && !item.disabled
        const content = (
          <>
            <span className="lark-pl-metrics__label">{item.label}</span>
            <span className={cx('lark-pl-metrics__value', item.tone && item.tone !== 'default' && `lark-pl-metrics__value--${item.tone}`)}>
              {item.value}
            </span>
            {item.delta != null && (
              <span className={cx('lark-pl-metrics__delta', item.trend && `lark-pl-metrics__delta--${item.trend}`)}>{item.delta}</span>
            )}
          </>
        )
        return (
          <Fragment key={item.key}>
            {idx > 0 && <span className="lark-pl-metrics__vsep" aria-hidden="true" />}
            {interactive ? (
              <button
                type="button"
                data-glide={active ? 'selected' : ''}
                className={cx('lark-pl-metrics__item', 'lark-pl-metrics__item--clickable', active && 'lark-pl-metrics__item--active')}
                aria-pressed={active}
                onClick={() => onSelect(item.key)}
              >
                {content}
              </button>
            ) : (
              <div className={cx('lark-pl-metrics__item', active && 'lark-pl-metrics__item--active')}>{content}</div>
            )}
          </Fragment>
        )
      })}
    </div>
  )
}

/** 飞书人事 / 招聘 / 驾驶舱式分组指标统计卡条：同组等高对齐、标签数值同一基线、滑动悬停与选中高亮。 */
export function MetricStrip({ groups, activeKey, onSelect, extra, className, style }: MetricStripProps) {
  return (
    <div className={cx('lark-pl-metrics', className)} style={style}>
      <div className="lark-pl-metrics__groups">
        {groups.map((group) => (
          <MetricGroupCard key={group.key} group={group} activeKey={activeKey} onSelect={onSelect} />
        ))}
      </div>
      {extra != null && <div className="lark-pl-metrics__extra">{extra}</div>}
    </div>
  )
}
