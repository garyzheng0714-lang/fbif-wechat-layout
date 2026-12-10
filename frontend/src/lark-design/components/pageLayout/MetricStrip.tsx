import { Fragment, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useGlide } from '../../useGlide'
import { useReducedMotion } from '../../useMediaQuery'

export interface MetricItem {
  key: string
  label: ReactNode
  value: ReactNode
  delta?: ReactNode
  trend?: 'up' | 'down' | 'neutral'
  tone?: 'default' | 'primary' | 'success' | 'warning' | 'danger'
  disabled?: boolean
}

export interface MetricGroup {
  key: string
  items: MetricItem[]
}

export interface MetricStripProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  groups: MetricGroup[]
  activeKey?: string
  onSelect?: (key: string) => void
  extra?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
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

export function MetricStrip({ groups, activeKey, onSelect, extra, className, style, ref, ...rest }: MetricStripProps) {
  const still = useReducedMotion()
  return (
    <div ref={ref} {...rest} className={cx('lark-pl-metrics', still && 'lark-pl-still', className)} style={style}>
      <div className="lark-pl-metrics__groups">
        {groups.map((group) => (
          <MetricGroupCard key={group.key} group={group} activeKey={activeKey} onSelect={onSelect} />
        ))}
      </div>
      {extra != null && <div className="lark-pl-metrics__extra">{extra}</div>}
    </div>
  )
}
