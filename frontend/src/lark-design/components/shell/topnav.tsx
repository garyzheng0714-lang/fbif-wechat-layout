import { ChevronDown, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment, useMemo } from 'react'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { renderNavRows } from './nav'
import { AccountButton, IconAction, ShellBrand, ShellPageFrame, TipButton } from './parts'
import type { NavNode, ShellPageProps, ShellViewProps } from './types'

const T = 'lark-shell-topnav'

function selectedInNode(node: NavNode): string | undefined {
  if (node.selected) return node.item.key
  for (const child of node.kids) {
    const found = selectedInNode(child)
    if (found !== undefined) return found
  }
  return undefined
}

export function TopNavShell({
  tree,
  narrow,
  drawerOpen,
  setDrawerOpen,
  brand,
  nav,
  search,
  actions,
  account,
  headerExtra,
  children,
  className,
  style,
}: ShellViewProps) {
  const buttons = actions?.filter((a) => a !== 'divider') ?? []
  const hasNav = nav.length > 0
  const drawer = narrow && (hasNav || search != null)
  const selected = tree.selected
  const select = tree.select

  const renderTopItem = useMemo(
    () =>
      renderNavRows((node) => {
        const { item } = node
        const activeKey = selectedInNode(node)
        const active = activeKey !== undefined
        if (!node.hasKids) {
          return (
            <button
              key={item.key}
              type="button"
              className={cx(`${T}__nav-item`, active && `${T}__nav-item--active`)}
              aria-current={active ? 'page' : undefined}
              onClick={() => select(item.key)}
            >
              <span>{item.label}</span>
            </button>
          )
        }
        const menuItems = node.kids.flatMap((child) =>
          child.hasKids
            ? child.kids.map((g) => ({ key: g.item.key, label: `${child.item.label} / ${g.item.label}` }))
            : [{ key: child.item.key, label: child.item.label }],
        )
        return (
          <Dropdown key={item.key} menu={{ items: menuItems, selectedKeys: activeKey ? [activeKey] : [], onClick: select }}>
            <button type="button" className={cx(`${T}__nav-item`, active && `${T}__nav-item--active`)}>
              <span>{item.label}</span>
              {iconNode(<ChevronDown />, `${T}__nav-arrow`)}
            </button>
          </Dropdown>
        )
      }),
    [select],
  )

  return (
    <div className={cx(T, narrow && `${T}--narrow`, className)} style={style}>
      <header className={`${T}__header`}>
        <div className={`${T}__header-left`}>
          {drawer && (
            <TipButton className={`${T}__menu-btn`} label="打开导航" onClick={() => setDrawerOpen(true)}>
              {iconNode(<MenuIcon />)}
            </TipButton>
          )}
          <ShellBrand cls={T} brand={brand} />
          {!narrow && hasNav && (
            <nav className={`${T}__nav`} aria-label="主导航">
              {tree.nodes.map(renderTopItem)}
            </nav>
          )}
        </div>
        <div className={`${T}__header-right`}>
          {search && !narrow && <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${T}__search`, search.className)} />}
          {headerExtra != null && <div className={`${T}__header-extra`}>{headerExtra}</div>}
          {buttons.map((a) => (
            <IconAction key={a.key} action={a} cls={T} menuAt="bottomRight" tipAt="bottom" />
          ))}
          {account && <AccountButton account={account} size={32} shape="circle" cls={T} menuAt="bottomRight" tipAt="bottom" />}
        </div>
      </header>
      <main className={`${T}__main`}>{children}</main>
      {drawer && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={268} mask title={brand.name ?? '导航'} className={`${T}__drawer`}>
          {search && <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${T}__drawer-search`, search.className)} />}
          <div className={`${T}__drawer-nav`}>
            {nav.map((item) => (
              <Fragment key={item.key}>
                {!item.children?.length ? (
                  <button
                    type="button"
                    className={cx(`${T}__drawer-item`, selected === item.key && `${T}__drawer-item--active`)}
                    onClick={() => {
                      select(item.key)
                      setDrawerOpen(false)
                    }}
                  >
                    {item.icon != null && iconNode(item.icon, `${T}__drawer-icon`)}
                    <span>{item.label}</span>
                  </button>
                ) : (
                  <div className={`${T}__drawer-group`}>
                    <div className={`${T}__drawer-group-title`}>{item.label}</div>
                    {item.children
                      .flatMap((c) => (c.children?.length ? c.children : [c]))
                      .map((leaf) => (
                        <button
                          key={leaf.key}
                          type="button"
                          className={cx(`${T}__drawer-item`, `${T}__drawer-item--sub`, selected === leaf.key && `${T}__drawer-item--active`)}
                          onClick={() => {
                            select(leaf.key)
                            setDrawerOpen(false)
                          }}
                        >
                          <span>{leaf.label}</span>
                        </button>
                      ))}
                  </div>
                )}
              </Fragment>
            ))}
          </div>
        </Drawer>
      )}
    </div>
  )
}

export const TopNavPage = (props: ShellPageProps) => <ShellPageFrame cls={T} defaultSurface="canvas" {...props} />
