import { ChevronRight, ChevronsUpDown, Search as SearchIcon, SidebarLeft } from '../../icons'
import { useEffect, useMemo, useRef, useState, type ComponentProps, type HTMLAttributes, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useGlide } from '../../useGlide'
import { Avatar } from '../avatar/Avatar'
import { Button } from '../button/Button'
import { Drawer } from '../drawer/Drawer'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import type { PopupPlacement } from '../popup/usePopup'
import { Tooltip } from '../tooltip/Tooltip'
import { renderNavRows } from './nav'
import { CrumbPage, IconAction, ShellBrand, TipButton } from './parts'
import type { NavNode, ShellAccount, ShellAction, ShellPageProps, ShellViewProps } from './types'

const F = 'lark-shell-fluid'
const VARIANT = { fluid: 'inset', 'fluid-plain': 'plain', 'fluid-floating': 'floating' } as const
const DRAWER_WIDTH = 288
const arrow = <span className={`${F}__arrow-box`}>{iconNode(<ChevronRight />, `${F}__arrow`)}</span>

function NavLeaf({
  label,
  icon,
  sub,
  className,
  glide,
  rowProps,
}: {
  label: ReactNode
  icon?: ReactNode
  sub: boolean
  className: string
  glide: string
  rowProps: HTMLAttributes<HTMLElement>
}) {
  const labelRef = useRef<HTMLSpanElement>(null)
  const [tipOpen, setTipOpen] = useState(false)
  const text = typeof label === 'string' ? label : undefined
  const li = (
    <li {...rowProps} className={className} data-glide={glide}>
      {!sub && (icon != null ? iconNode(icon, `${F}__item-icon`) : <span className={`${F}__item-icon`} />)}
      <span ref={labelRef} className={`${F}__label`}>
        {label}
      </span>
    </li>
  )
  if (!text) return li
  return (
    <Tooltip
      title={text}
      placement="right"
      trigger="hover"
      open={tipOpen}
      onOpenChange={(next) => {
        const el = labelRef.current
        setTipOpen(next && Boolean(el && el.scrollWidth > el.clientWidth + 1))
      }}
    >
      {li}
    </Tooltip>
  )
}

function Menu({ children, ...props }: ComponentProps<'ul'>) {
  const glide = useGlide({ cls: `${F}__glide`, tag: 'li' })
  return (
    <ul {...props} ref={glide.ref}>
      {glide.layer}
      {children}
    </ul>
  )
}

function TipSpan({ tip, tipAt, children, ...rest }: ComponentProps<'span'> & { tip?: ReactNode; tipAt?: PopupPlacement }) {
  const span = <span {...rest}>{children}</span>
  return tip ? (
    <Tooltip title={tip} placement={tipAt}>
      {span}
    </Tooltip>
  ) : (
    span
  )
}

function PillAction({ action }: { action: Exclude<ShellAction, 'divider'> }) {
  const color = action.tone === 'danger' ? 'danger' : action.tone === 'primary' ? 'primary' : 'default'
  const tip = action.tooltip ?? action.label
  const content = (
    <TipSpan className={`${F}__pill-wrap`} tip={tip} tipAt="top" role={action.tone === 'danger' ? 'alert' : undefined}>
      <Button
        size="sm"
        shape="round"
        variant="outlined"
        color={color}
        icon={action.icon}
        loading={action.loading}
        disabled={action.disabled}
        className={`${F}__pill`}
        onClick={action.onClick}
      >
        {action.pill}
      </Button>
    </TipSpan>
  )
  return action.menu ? (
    <Dropdown menu={action.menu} trigger="click" placement="topRight">
      {content}
    </Dropdown>
  ) : (
    content
  )
}

function AccountRow({ account, arrow, compact }: { account: ShellAccount; arrow: boolean; compact: boolean }) {
  const name = typeof account.name === 'string' ? account.name : undefined
  const cls = cx(`${F}__account`, compact && `${F}__account--compact`)
  const avatar = (
    <span className={`${F}__avatar`}>
      <Avatar size={20} src={account.avatar}>
        {name?.slice(0, 1)}
      </Avatar>
    </span>
  )
  const content = compact ? (
    avatar
  ) : (
    <>
      {avatar}
      <span className={`${F}__account-name`}>{account.name}</span>
    </>
  )
  if (!account.menu) {
    return compact && name ? (
      <Tooltip title={name} placement="top">
        <div className={cls}>{content}</div>
      </Tooltip>
    ) : (
      <div className={cls}>{content}</div>
    )
  }
  const trigger = compact ? (
    <TipButton className={cls} label={name} tipAt="top">
      {content}
    </TipButton>
  ) : (
    <button type="button" className={cls} aria-label={name}>
      {content}
      {arrow && <span className={`${F}__arrow-box`}>{iconNode(<ChevronsUpDown />, `${F}__account-arrow`)}</span>}
    </button>
  )
  return (
    <Dropdown menu={account.menu} trigger="click" placement="topLeft">
      {trigger}
    </Dropdown>
  )
}

export function FluidShell({ layout, tree, narrow, drawerOpen, setDrawerOpen, brand, sidebarHeader, sidebarFooter, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed, row } = tree
  const variant = VARIANT[layout as keyof typeof VARIANT] ?? 'floating'
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  const toggleRef = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(drawerOpen)
  useEffect(() => {
    if (wasOpen.current && !drawerOpen && narrow) toggleRef.current?.focus()
    wasOpen.current = drawerOpen
  }, [drawerOpen, narrow])

  const sections = useMemo(() => {
    const list: NavNode[][] = []
    for (const node of tree.nodes) {
      const last = list.at(-1)
      if (last && !node.hasKids && !last[0].hasKids) last.push(node)
      else list.push([node])
    }
    return list
  }, [tree.nodes])

  const renderItem = useMemo(
    () =>
      renderNavRows((node, render) => {
        const { item, level, hasKids, open } = node
        const sub = level > 2
        const itemClassName = cx(`${F}__item`, sub && `${F}__item--sub`, node.lit && `${F}__item--selected`)
        const glide = node.lit ? 'selected' : ''
        const content = (
          <>
            {!sub && (item.icon != null ? iconNode(item.icon, `${F}__item-icon`) : <span className={`${F}__item-icon`} />)}
            <span className={`${F}__label`}>{item.label}</span>
            {hasKids && arrow}
          </>
        )
        if (!hasKids)
          return <NavLeaf key={item.key} label={item.label} icon={item.icon} sub={sub} className={itemClassName} glide={glide} rowProps={row(node)} />
        return (
          <li key={item.key} role="none">
            <div {...row(node)} className={itemClassName} data-glide={glide}>
              {content}
            </div>
            {open && (
              <ul role="group" className={`${F}__sub`}>
                {node.kids.map(render)}
              </ul>
            )}
          </li>
        )
      }),
    [row],
  )

  const renderGroup = useMemo(
    () =>
      renderNavRows((first) => (
        <div key={first.item.key} className={`${F}__group`} role="none">
          <div {...row(first)} className={`${F}__group-label`}>
            <span className={`${F}__label`}>{first.item.label}</span>
            {arrow}
          </div>
          {first.open && (
            <Menu role="group" className={`${F}__menu`}>
              {first.kids.map(renderItem)}
            </Menu>
          )}
        </div>
      )),
    [row, renderItem],
  )

  const renderSection = (nodes: NavNode[]) => {
    const [first] = nodes
    if (first.hasKids) return renderGroup(first)
    return (
      <div key={first.item.key} className={`${F}__group`} role="none">
        <Menu className={`${F}__menu`} role="none">
          {nodes.map(renderItem)}
        </Menu>
      </div>
    )
  }

  const brandRow = <ShellBrand cls={F} brand={brand} />
  const headSlot = sidebarHeader != null ? <div className={`${F}__sidebar-head`}>{sidebarHeader}</div> : null
  const searchBox = search && <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${F}__search-box`, search.className)} />
  const navList = (
    <div ref={tree.scrollRef} className={`${F}__nav`} aria-label="导航" {...tree.tree}>
      {sections.map(renderSection)}
      {tree.empty && (
        <div className={`${F}__empty`} role="status">
          无搜索结果
        </div>
      )}
    </div>
  )
  const hasPill = buttons.some((a) => a.pill != null)
  const footRow =
    account || buttons.length ? (
      <div className={cx(`${F}__foot-row`, hasPill && `${F}__foot-row--pill`)}>
        {account && <AccountRow account={account} arrow={!buttons.length} compact={hasPill} />}
        {buttons.length ? (
          <div className={`${F}__actions`}>
            {buttons.map((a) =>
              a.pill != null ? <PillAction key={a.key} action={a} /> : <IconAction key={a.key} action={a} cls={F} tipAt="top" menuAt="topRight" />,
            )}
          </div>
        ) : null}
      </div>
    ) : null
  const footer =
    footRow || sidebarFooter != null ? (
      <div className={`${F}__footer`}>
        {sidebarFooter != null && <div className={`${F}__sidebar-foot`}>{sidebarFooter}</div>}
        {footRow}
      </div>
    ) : null

  const toggleLabel = collapsed || narrow ? '展开侧边栏' : '收起侧边栏'

  return (
    <div className={cx(F, `${F}--${variant}`, collapsed && `${F}--collapsed`, narrow && `${F}--narrow`, className)} style={style}>
      {narrow ? (
        <Drawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          placement="left"
          size={DRAWER_WIDTH}
          mask
          title={brandRow}
          footer={footer}
          className={`${F}__drawer`}
        >
          <div className={`${F}__drawer-body`}>
            {headSlot}
            {searchBox}
            {navList}
          </div>
        </Drawer>
      ) : (
        <aside className={`${F}__sidebar`} aria-label="侧边栏" inert={collapsed}>
          <div className={`${F}__sidebar-inner`}>
            <div className={`${F}__header`}>
              {brandRow}
              {headSlot}
              {searchBox}
            </div>
            {navList}
            {footer}
          </div>
        </aside>
      )}
      <main className={`${F}__main`}>
        <TipButton ref={toggleRef} className={`${F}__toggle`} label={toggleLabel} tipAt="bottom" onClick={() => (narrow ? setDrawerOpen(true) : tree.setCollapsed(!collapsed))}>
          {iconNode(<SidebarLeft />, `${F}__toggle-icon`)}
        </TipButton>
        {children}
      </main>
    </div>
  )
}

export const FluidPage = (props: ShellPageProps) => <CrumbPage cls={F} {...props} />
