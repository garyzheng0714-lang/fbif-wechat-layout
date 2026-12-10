import { ChevronRight, ChevronsUpDown, PanelLeft, Search as SearchIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, type ComponentProps } from 'react'
import { cx } from '../../cx'
import { useGlide } from '../../useGlide'
import { Avatar } from '../avatar/Avatar'
import { Drawer } from '../drawer/Drawer'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { renderNavRows } from './nav'
import { CrumbPage, ShellBrand, TipButton } from './parts'
import type { NavNode, ShellAccount, ShellAction, ShellPageProps, ShellViewProps } from './types'

const F = 'lark-shell-fluid'
const VARIANT = { fluid: 'inset', 'fluid-plain': 'plain', 'fluid-floating': 'floating' } as const
const DRAWER_WIDTH = 288
const arrow = <span className={`${F}__arrow-box`}>{iconNode(<ChevronRight />, `${F}__arrow`)}</span>

function Menu({ children, ...props }: ComponentProps<'ul'>) {
  const glide = useGlide({ cls: `${F}__glide`, tag: 'li' })
  return (
    <ul {...props} ref={glide.ref}>
      {glide.layer}
      {children}
    </ul>
  )
}

function ActionRow({ action }: { action: Exclude<ShellAction, 'divider'> }) {
  const button = (
    <button type="button" className={`${F}__action`} aria-label={action.label} onClick={action.onClick} data-glide="">
      {iconNode(action.icon, `${F}__item-icon`)}
      <span className={`${F}__label`}>{action.label}</span>
      {action.dot && <span className={`${F}__action-dot`} />}
    </button>
  )
  return action.menu ? (
    <Dropdown menu={action.menu} trigger="click" placement="topLeft">
      {button}
    </Dropdown>
  ) : (
    button
  )
}

function AccountRow({ account }: { account: ShellAccount }) {
  const name = typeof account.name === 'string' ? account.name : undefined
  const content = (
    <>
      <span className={`${F}__avatar`}>
        <Avatar size={20} src={account.avatar}>
          {name?.slice(0, 1)}
        </Avatar>
      </span>
      <span className={`${F}__account-name`}>{account.name}</span>
    </>
  )
  if (!account.menu) return <div className={`${F}__account`}>{content}</div>
  return (
    <Dropdown menu={account.menu} trigger="click" placement="topLeft">
      <button type="button" className={`${F}__account`} aria-label={name}>
        {content}
        <span className={`${F}__arrow-box`}>{iconNode(<ChevronsUpDown />, `${F}__account-arrow`)}</span>
      </button>
    </Dropdown>
  )
}

export function FluidShell({ layout, tree, narrow, drawerOpen, setDrawerOpen, brand, sidebarHeader, search, actions, account, children, className, style }: ShellViewProps) {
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
          return (
            <li key={item.key} {...row(node)} className={itemClassName} data-glide={glide}>
              {content}
            </li>
          )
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
  const footer =
    account || buttons.length ? (
      <div className={`${F}__footer`}>
        {buttons.length ? (
          <Menu className={`${F}__menu`}>
            {buttons.map((a) => (
              <li key={a.key}>
                <ActionRow action={a} />
              </li>
            ))}
          </Menu>
        ) : null}
        {account && <AccountRow account={account} />}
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
          {iconNode(<PanelLeft />, `${F}__toggle-icon`)}
        </TipButton>
        {children}
      </main>
    </div>
  )
}

export const FluidPage = (props: ShellPageProps) => <CrumbPage cls={F} {...props} />
