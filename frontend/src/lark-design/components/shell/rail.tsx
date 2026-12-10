import { ChevronRight, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { useCallback, useMemo, useRef } from 'react'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { Tooltip } from '../tooltip/Tooltip'
import { renderNavRows, useShellNav } from './nav'
import { AccountButton, IconAction, ShellPageFrame, TipButton } from './parts'
import type { NavNode, ShellNavItem, ShellPageProps, ShellViewProps } from './types'

const R = 'lark-shell-rail'
const EMPTY_ITEMS: ShellNavItem[] = []

function hasSelectedNode(node: NavNode): boolean {
  return node.selected || node.kids.some(hasSelectedNode)
}

function firstLeafNode(node: NavNode): string {
  if (!node.kids.length) return node.item.key
  return firstLeafNode(node.kids[0])
}

function nodesToItems(nodes: readonly NavNode[]): ShellNavItem[] {
  return nodes.map((node) => ({
    ...node.item,
    children: node.kids.length ? nodesToItems(node.kids) : undefined,
  }))
}

export function RailShell({
  tree,
  narrow,
  drawerOpen,
  setDrawerOpen,
  brand,
  navFilter,
  search,
  actions,
  account,
  railTone = 'dark',
  sidebarHeader,
  headerExtra,
  children,
  className,
  style,
}: ShellViewProps) {
  const { collapsed, selected, select, toggle } = tree

  const matchedTop = useMemo(() => (selected ? tree.nodes.find(hasSelectedNode) : undefined), [tree.nodes, selected])
  const activeTopNode = matchedTop ?? tree.nodes[0]
  const activeTop = activeTopNode?.item
  const fallbackTopKey = matchedTop ? undefined : tree.nodes[0]?.item.key

  const subItems = useMemo(() => (activeTopNode?.kids.length ? nodesToItems(activeTopNode.kids) : EMPTY_ITEMS), [activeTopNode])
  const hasSub = subItems.length > 0 || Boolean(navFilter?.trim() && (tree.empty || search))
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  const latestRef = useRef({ collapsed, toggle, select, narrow, setDrawerOpen })
  latestRef.current = { collapsed, toggle, select, narrow, setDrawerOpen }

  const onSubSelect = useCallback((key: string) => {
    latestRef.current.select(key)
    if (latestRef.current.narrow) latestRef.current.setDrawerOpen(false)
  }, [])

  const subTree = useShellNav({
    nav: subItems,
    selectedKey: selected,
    onSelect: onSubSelect,
    navFilter: undefined,
    collapsed,
    onCollapsedChange: tree.setCollapsed,
    rail: false,
    openTop: true,
  })

  const renderRailItem = useMemo(
    () =>
      renderNavRows((node) => {
        const { item } = node
        const active = hasSelectedNode(node) || item.key === fallbackTopKey
        return (
          <Tooltip key={item.key} title={item.label} placement="right">
            <button
              type="button"
              className={cx(`${R}__rail-item`, active && `${R}__rail-item--active`)}
              aria-label={item.label}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                latestRef.current.select(firstLeafNode(node))
                if (latestRef.current.collapsed && node.kids.length) latestRef.current.toggle(false)
              }}
            >
              <span className={`${R}__rail-icon`}>{item.icon != null ? iconNode(item.icon) : item.label.slice(0, 1)}</span>
              <span className={`${R}__rail-label`}>{item.label.slice(0, 4)}</span>
            </button>
          </Tooltip>
        )
      }),
    [fallbackTopKey],
  )

  const subRowProps = subTree.row
  const renderSubNode = useMemo(
    () =>
      renderNavRows((node, render) => {
        const { item, level, hasKids, open } = node
        const props = subRowProps(node)
        if (!hasKids) {
          return (
            <button
              key={item.key}
              type="button"
              {...props}
              className={cx(`${R}__sub-item`, level > 1 && `${R}__sub-item--child`, node.lit && `${R}__sub-item--selected`)}
            >
              {item.icon != null && iconNode(item.icon, `${R}__sub-icon`)}
              <span className={`${R}__sub-label`}>{item.label}</span>
            </button>
          )
        }
        return (
          <div key={item.key} className={`${R}__sub-group`} role="none">
            <button type="button" {...props} className={`${R}__sub-group-title`}>
              {iconNode(<ChevronRight />, cx(`${R}__sub-arrow`, open && `${R}__sub-arrow--open`))}
              <span>{item.label}</span>
            </button>
            {open && (
              <div role="group" className={`${R}__sub-children`}>
                {node.kids.map(render)}
              </div>
            )}
          </div>
        )
      }),
    [subRowProps],
  )

  const renderSubList = () => (
    <div className={`${R}__sub-inner`}>
      <div className={`${R}__sub-head`}>
        <span className={`${R}__sub-title`}>{activeTop?.label ?? brand.name}</span>
        {!narrow && (
          <TipButton ref={tree.collapseRef} className={`${R}__collapse`} label="收起子导航" onClick={() => toggle(true)}>
            {iconNode(<ChevronsLeft />)}
          </TipButton>
        )}
      </div>
      {sidebarHeader != null && <div className={`${R}__sub-custom`}>{sidebarHeader}</div>}
      {search && (
        <div className={`${R}__sub-search`}>
          <Input {...search} prefix={<SearchIcon />} allowClear className={search.className} />
        </div>
      )}
      <div ref={subTree.scrollRef} className={`${R}__sub-nav`} aria-label="二级导航" {...subTree.tree}>
        {subTree.nodes.map(renderSubNode)}
        {(!subItems.length || subTree.empty) && (
          <div className={`${R}__empty`} role="status">
            无搜索结果
          </div>
        )}
      </div>
    </div>
  )

  return (
    <div className={cx(R, `${R}--${railTone}`, collapsed && `${R}--collapsed`, narrow && `${R}--narrow`, className)} style={style}>
      {!narrow && (
        <aside className={`${R}__rail`} aria-label="模块导航">
          <div className={`${R}__rail-brand`}>
            {brand.href ? (
              <a href={brand.href} className={`${R}__rail-logo`} aria-label={typeof brand.name === 'string' ? brand.name : '首页'}>
                {brand.logo}
              </a>
            ) : (
              <div className={`${R}__rail-logo`}>{brand.logo}</div>
            )}
          </div>
          <div className={`${R}__rail-items`}>{tree.nodes.map(renderRailItem)}</div>
          <div className={`${R}__rail-foot`}>
            {account && <AccountButton account={account} size={32} shape="circle" cls={R} menuAt="topLeft" tipAt="right" />}
          </div>
        </aside>
      )}
      {!narrow && hasSub && (
        <aside className={`${R}__sub`} aria-label="子导航" inert={collapsed}>
          {renderSubList()}
        </aside>
      )}
      <div className={`${R}__workspace`}>
        <header className={`${R}__topbar`}>
          <div className={`${R}__topbar-left`}>
            {narrow && (
              <TipButton className={`${R}__menu-btn`} label="打开导航" onClick={() => setDrawerOpen(true)}>
                {iconNode(<MenuIcon />)}
              </TipButton>
            )}
            {!narrow && hasSub && collapsed && (
              <TipButton ref={tree.expandRef} className={`${R}__expand`} label="展开子导航" onClick={() => toggle(false)}>
                {iconNode(<ChevronsRight />)}
              </TipButton>
            )}
            <span className={`${R}__topbar-title`}>{activeTop?.label ?? brand.name}</span>
          </div>
          <div className={`${R}__topbar-right`}>
            {headerExtra != null && <div className={`${R}__topbar-extra`}>{headerExtra}</div>}
            {buttons.map((a) => (
              <IconAction key={a.key} action={a} cls={R} menuAt="bottomRight" tipAt="bottom" />
            ))}
            {narrow && account && <AccountButton account={account} size={28} shape="circle" cls={R} menuAt="bottomRight" tipAt="bottom" />}
          </div>
        </header>
        <main className={`${R}__main`}>{children}</main>
      </div>
      {narrow && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={280} mask title={brand.name ?? '导航'} className={`${R}__drawer`}>
          <div className={`${R}__drawer-mods`}>
            {tree.nodes.map((node) => {
              const { item } = node
              return (
                <button
                  key={item.key}
                  type="button"
                  className={cx(`${R}__drawer-mod`, activeTop?.key === item.key && `${R}__drawer-mod--active`)}
                  onClick={() => {
                    select(firstLeafNode(node))
                    if (!node.kids.length) setDrawerOpen(false)
                  }}
                >
                  {item.icon != null && iconNode(item.icon)}
                  <span>{item.label}</span>
                </button>
              )
            })}
          </div>
          {hasSub && renderSubList()}
        </Drawer>
      )}
    </div>
  )
}

export const RailPage = (props: ShellPageProps) => <ShellPageFrame cls={R} {...props} />
