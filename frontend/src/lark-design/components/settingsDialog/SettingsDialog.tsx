import { X } from 'lucide-react'
import { memo, useId, useMemo, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useListNav } from '../../useListNav'
import { Button } from '../button/Button'
import { Dialog } from '../dialog/Dialog'
import { iconNode } from '../icon/icon'
import { ScrollArea } from '../scrollArea/ScrollArea'
import { Select } from '../select/Select'

const C = 'lark-settings-dialog'
export const SETTINGS_DIALOG_WIDTH = 'min(880px, calc(100vw - 32px))'
export const SETTINGS_DIALOG_HEIGHT = 'min(640px, calc(100dvh - 64px))'

export interface SettingsSection {
  key: string
  label: ReactNode
  icon?: ReactNode
  group?: string
  content: ReactNode
  badge?: ReactNode
}

export interface SettingsDialogProps {
  open: boolean
  onClose?: () => void
  title: ReactNode
  sections: SettingsSection[]
  activeKey?: string
  defaultActiveKey?: string
  onChange?: (key: string) => void
  className?: string
  style?: CSSProperties
}

export function SettingsDialog({ open, onClose, title, sections, activeKey, defaultActiveKey, onChange, className, style }: SettingsDialogProps) {
  const [active, setActive] = useControlled(activeKey, defaultActiveKey ?? sections[0]?.key ?? '', onChange)
  const id = useId()
  return (
    <Dialog
      open={open}
      onClose={onClose}
      aria-labelledby={`${id}-title`}
      width={SETTINGS_DIALOG_WIDTH}
      className={cx(C, className)}
      style={{ height: SETTINGS_DIALOG_HEIGHT, ...style }}
    >
      <SettingsPanel id={id} title={title} sections={sections} active={active} setActive={setActive} onClose={onClose} />
    </Dialog>
  )
}

type PanelProps = Pick<SettingsDialogProps, 'title' | 'sections' | 'onClose'> & {
  id: string
  active: string
  setActive: (key: string) => void
}

const SectionButton = memo(function SectionButton({ section, active, buttonRef, select }: {
  section: SettingsSection
  active: boolean
  buttonRef: (el: HTMLElement | null) => void
  select: (key: string) => void
}) {
  return (
    <li>
      <button type="button" ref={buttonRef} tabIndex={active ? 0 : -1} aria-current={active ? 'page' : undefined}
        className={cx(`${C}__item`, active && `${C}__item--selected`)} onClick={() => { if (!active) select(section.key) }}>
        {section.icon != null ? iconNode(section.icon, `${C}__item-icon`) : <span className={`${C}__item-icon`} />}
        <span className={`${C}__label`}>{section.label}</span>
        {section.badge != null && <span className={`${C}__badge`}>{section.badge}</span>}
      </button>
    </li>
  )
})

function SettingsPanel({ id, title, sections, active, setActive, onClose }: PanelProps) {
  const current = sections.find((s) => s.key === active) ?? sections[0]
  const select = (key: string) => {
    if (key !== current?.key) setActive(key)
  }
  const nav = useListNav({ items: sections, orientation: 'vertical', onMove: select })
  const titleId = `${id}-title`
  const panelTitleId = `${id}-panel`

  const [body, setBody] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (body) body.scrollTop = 0
  }, [body, current?.key])

  const groups = useMemo(() => {
    const groups: { name?: string; items: SettingsSection[] }[] = []
    for (const s of sections) {
      const last = groups.at(-1)
      if (last && last.name === s.group) last.items.push(s)
      else groups.push({ name: s.group, items: [s] })
    }
    return groups
  }, [sections])
  const options = useMemo(() => sections.map((s) => ({
    value: s.key,
    label: (
      <span className={`${C}__option`}>
        {s.icon != null && iconNode(s.icon, `${C}__option-icon`)}
        <span className={`${C}__label`}>{s.label}</span>
      </span>
    ),
  })), [sections])

  return (
    <>
      <aside className={`${C}__sidebar`}>
        <div className={`${C}__header`}>
          <h2 id={titleId} className={`${C}__title`}>
            {title}
          </h2>
        </div>
        <nav className={`${C}__nav`} aria-labelledby={titleId} onKeyDown={nav.onKeyDown}>
          {groups.map((g, i) => {
            const groupId = `${id}-group-${i}`
            return (
              <div key={g.items[0].key} className={`${C}__group`}>
                {g.name != null && (
                  <div id={groupId} className={`${C}__group-label`}>
                    {g.name}
                  </div>
                )}
                <ul className={`${C}__menu`} aria-labelledby={g.name != null ? groupId : undefined}>
                  {g.items.map(section => (
                    <SectionButton key={section.key} section={section} active={section.key === current?.key} buttonRef={nav.ref(section.key)} select={setActive} />
                  ))}
                </ul>
              </div>
            )
          })}
        </nav>
      </aside>
      <div className={`${C}__panel`}>
        <div className={`${C}__panel-header`}>
          <div className={`${C}__narrow`}>
            <h2 className={`${C}__narrow-title`}>{title}</h2>
            <Select
              className={`${C}__switcher`}
              value={current?.key}
              onChange={select}
              options={options}
            />
          </div>
          <h3 id={panelTitleId} className={`${C}__panel-title`}>
            {current?.label}
          </h3>
        </div>
        <ScrollArea ref={setBody} role="region" aria-labelledby={panelTitleId} className={`${C}__body`}>
          {current?.content}
        </ScrollArea>
      </div>
      <Button variant="icon" className={`${C}__close`} icon={<X />} aria-label="关闭" onClick={onClose} />
    </>
  )
}

export interface SettingsRowProps {
  label: ReactNode
  description?: ReactNode
  htmlFor?: string
  stacked?: boolean
  detail?: ReactNode
  children?: ReactNode
}

export function SettingsRow({ label, description, htmlFor, stacked, detail, children }: SettingsRowProps) {
  const labelId = useId()
  const className = cx(`${C}__row`, stacked && `${C}__row--stacked`, detail != null && `${C}__row--with-detail`)
  const control = <div className={`${C}__row-control`}>{children}</div>
  const detailNode = detail != null ? <div className={`${C}__row-detail`}>{detail}</div> : null
  const labelNode = htmlFor ? (
    <label htmlFor={htmlFor} className={`${C}__row-label`}>
      {label}
    </label>
  ) : (
    <span id={labelId} className={`${C}__row-label`}>
      {label}
    </span>
  )
  const head = description != null ? (
    <div className={`${C}__row-head`}>
      {labelNode}
      <div className={`${C}__row-desc`}>{description}</div>
    </div>
  ) : labelNode
  return htmlFor ? (
    <div className={className}>
      {head}
      {control}
      {detailNode}
    </div>
  ) : (
    <div role="group" aria-labelledby={labelId} className={className}>
      {head}
      {control}
      {detailNode}
    </div>
  )
}
