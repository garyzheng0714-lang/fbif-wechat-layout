import type { ReactNode } from 'react'
import { cx } from '../../cx'
import { useGlide } from '../../useGlide'
import { useListNav } from '../../useListNav'

/** 面板切换栏（带弹簧滑动悬停与选中底色）。面板保留在调用方，以便窄屏切换和窗口缩放时保留编辑状态。 */
export function PaneTabs<K extends string>({ id, label, items, active, onChange, className, tabClassName }: {
  id: string
  label: string
  items: { key: K; label: ReactNode }[]
  active: K
  onChange: (key: K) => void
  className: string
  tabClassName: string
}) {
  const nav = useListNav({ items, orientation: 'horizontal', onMove: onChange })
  const glide = useGlide({ cls: `${tabClassName}-glide`, tag: 'span' })
  return (
    <div ref={glide.ref} className={className} role="tablist" aria-label={label} onKeyDown={nav.onKeyDown}>
      {glide.layer}
      {items.map((item) => {
        const selected = active === item.key
        return (
          <button
            key={item.key}
            ref={nav.ref(item.key)}
            type="button"
            role="tab"
            data-glide={selected ? 'selected' : ''}
            id={`${id}-tab-${item.key}`}
            aria-controls={`${id}-${item.key}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={cx(tabClassName, selected && `${tabClassName}--active`)}
            onClick={() => onChange(item.key)}
          >
            {item.label}
          </button>
        )
      })}
    </div>
  )
}
