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

// 设置弹窗：照用户的老组件库 Fluid Functionalism 的设置弹窗区块（dialog-sidebar）搭，里面换成本库的组件和设计变量。
// 一个大弹窗当画布，左边一列分区导航（可分组），右边是这一区的标题和能滚的设置；窗口窄于 640 时左列藏起来，换成标题下面一个选分区的下拉选择。
// 外层是库里的 Dialog（遮罩、动效、退出键、点外面关、焦点圈在里面、关了焦点还回去、锁页面滚动），这里只管里面的两栏。
// 数字在 参考/老组件库实测/设置弹窗-关键尺寸.json（每个数写了出处），样式在同目录 settingsDialog.css，tests/settings-dialog.test.mjs 核对。

const C = 'lark-settings-dialog'
/** 宽 880，窗口窄了左右各留 16；高 640，窗口矮了上下各留 32（老组件库 xl 弹窗加区块给的固定高）。 */
export const SETTINGS_DIALOG_WIDTH = 'min(880px, calc(100vw - 32px))'
export const SETTINGS_DIALOG_HEIGHT = 'min(640px, calc(100dvh - 64px))'

export interface SettingsSection {
  key: string
  /** 名字：左边导航行、右边标题、窄窗口下拉选择里都用它。 */
  label: ReactNode
  /** 导航行前面的单色线条图标（Lucide），不给也留出这一格。 */
  icon?: ReactNode
  /** 组名：连着同一个组名的分区并成一组，上面一行小灰字；不给就不带组名。 */
  group?: string
  /** 这一区右边的内容，一般是一串 SettingsRow。 */
  content: ReactNode
  /** 导航行右侧的状态角标（比如异常红点、更新徽标）。 */
  badge?: ReactNode
}

export interface SettingsDialogProps {
  /** 开着还是关着。 */
  open: boolean
  /** 点右上角关闭、按退出键、点弹窗外面时调，在这里把 open 改成 false。 */
  onClose?: () => void
  /** 弹窗标题，在左列顶上（窄窗口时在右边顶上）。 */
  title: ReactNode
  sections: SettingsSection[]
  /** 当前分区的 key（受控）；不给就自己记，从 defaultActiveKey 或第一个分区开始。 */
  activeKey?: string
  defaultActiveKey?: string
  /** 换了分区（点导航行、上下键、窄窗口的下拉选择）。 */
  onChange?: (key: string) => void
  /** 落在弹窗（role=dialog 那一层）上。 */
  className?: string
  style?: CSSProperties
}

/**
 * 设置弹窗。调用方给开关、标题和分区列表（名字、图标、组名、内容），选中、键盘、滚动、窄窗口都在里面：
 * 导航列上下键换分区（Home / End 到头尾，走到头绕回来），只有选中那行在 Tab 顺序里，Tab 从它进右边面板；换分区后右边滚回顶部。
 */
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

  // 换了分区，右边从头看起（重新打开时正文是新挂上的，本来就在顶上）
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (body) body.scrollTop = 0
  }, [body, current?.key])

  // 连着同一个组名的分区并成一组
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
  /** 这一项的名字，在左边。 */
  label: ReactNode
  /** 名字下方的简短说明。 */
  description?: ReactNode
  /** 控件的 id：给了名字就是它的 label，点名字聚焦到控件，读屏软件念控件时带上名字。 */
  htmlFor?: string
  /** 控件放到名字下面、占满一行（长输入框这种宽控件）。 */
  stacked?: boolean
  /** 行下方展开的补充区域（进度条、提示条等），仍在同一条分隔线内。 */
  detail?: ReactNode
  /** 控件，靠右；几个控件之间隔 8。 */
  children?: ReactNode
}

/**
 * 设置弹窗里的一行：名字在左、控件在右，行和行之间一条分隔线，最后一行没有。
 * 给了 htmlFor 名字就是控件的 label；没给（一组单选、几个按钮）整行当一组，用名字给这组起名。
 */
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
