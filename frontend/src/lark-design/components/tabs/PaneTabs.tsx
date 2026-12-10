import type { ReactNode } from 'react'
import { cx } from '../../cx'
import { useGlide } from '../../useGlide'
import { useListNav } from '../../useListNav'

export function panePanelProps<K extends string>(id: string, key: K, active: K, enabled = true) {
  return enabled
    ? {
        role: 'tabpanel' as const,
        id: `${id}-${key}`,
        'aria-labelledby': `${id}-tab-${key}`,
        hidden: active !== key,
      }
    : {}
}

export function PaneTabs<K extends string>({
  id,
  label,
  items,
  active,
  onChange,
  className,
  tabClassName,
}: {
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
