import { ChevronDown, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { Drawer } from '../drawer/Drawer'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { AccountButton, IconAction, ShellBrand, ShellPageFrame, TipButton, useStandardTreeRows } from './parts'
import type { ShellPageProps, ShellViewProps } from './types'

const S = 'lark-shell-suite'

export function SuiteShell({
  tree,
  narrow,
  drawerOpen,
  setDrawerOpen,
  brand,
  tabs,
  activeTab,
  defaultActiveTab,
  onTabChange,
  search,
  actions,
  account,
  sidebarHeader,
  headerExtra,
  children,
  className,
  style,
}: ShellViewProps) {
  const { collapsed } = tree
  const [tab, setTab] = useControlled<string | undefined>(activeTab, defaultActiveTab ?? tabs?.[0]?.key, (k) => k !== undefined && onTabChange?.(k))
  const buttons = actions?.filter((a) => a !== 'divider') ?? []
  const renderNode = useStandardTreeRows(S, tree.row)

  const tabClass = narrow ? `${S}__drawer-tab` : `${S}__tab`
  const moduleTabs = tabs?.map((t) => {
    const active = t.key === tab
    const btn = (
      <button
        type="button"
        className={cx(tabClass, active && `${tabClass}--active`)}
        aria-current={active ? 'page' : undefined}
        onClick={() => setTab(t.key)}
      >
        {t.icon != null && iconNode(t.icon, `${S}__tab-icon`)}
        <span>{t.label}</span>
        {t.menu && iconNode(<ChevronDown />, `${S}__tab-arrow`)}
      </button>
    )
    return t.menu ? (
      <Dropdown key={t.key} menu={t.menu} trigger={narrow ? 'click' : 'hover'}>
        {btn}
      </Dropdown>
    ) : (
      <Fragment key={t.key}>{btn}</Fragment>
    )
  })

  const sidebarContent = (
    <div className={`${S}__sidebar-inner`}>
      {sidebarHeader != null && <div className={`${S}__sidebar-head`}>{sidebarHeader}</div>}
      <div ref={tree.scrollRef} className={`${S}__nav`} aria-label="导航" {...tree.tree}>
        {tree.nodes.map(renderNode)}
        {tree.empty && (
          <div className={`${S}__empty`} role="status">
            无搜索结果
          </div>
        )}
      </div>
      {!narrow && (
        <button
          ref={tree.collapseRef}
          type="button"
          className={`${S}__collapse`}
          aria-label="收起导航"
          onClick={() => tree.toggle(true)}
        >
          {iconNode(<ChevronsLeft />, `${S}__collapse-icon`)}
          <span>收起导航</span>
        </button>
      )}
    </div>
  )

  return (
    <div className={cx(S, collapsed && `${S}--collapsed`, narrow && `${S}--narrow`, className)} style={style}>
      <header className={`${S}__header`}>
        <div className={`${S}__header-left`}>
          {narrow && (
            <TipButton className={`${S}__menu-btn`} label="打开导航" onClick={() => setDrawerOpen(true)}>
              {iconNode(<MenuIcon />)}
            </TipButton>
          )}
          <ShellBrand cls={S} brand={brand} />
          {!narrow && tabs?.length ? (
            <nav className={`${S}__tabs`} aria-label="一级模块">
              {moduleTabs}
            </nav>
          ) : null}
        </div>
        <div className={`${S}__header-right`}>
          {search && !narrow && <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${S}__search`, search.className)} />}
          {headerExtra != null && <div className={`${S}__header-extra`}>{headerExtra}</div>}
          {buttons.map((a) => (
            <IconAction key={a.key} action={a} cls={S} menuAt="bottomRight" tipAt="bottom" />
          ))}
          {account && <AccountButton account={account} size={32} shape="circle" cls={S} menuAt="bottomRight" tipAt="bottom" />}
        </div>
      </header>
      <div className={`${S}__body`}>
        {!narrow && (
          <aside className={`${S}__sidebar`} aria-label="二级导航" inert={collapsed}>
            {sidebarContent}
          </aside>
        )}
        {!narrow && collapsed && (
          <TipButton ref={tree.expandRef} className={`${S}__expand`} label="展开导航" onClick={() => tree.toggle(false)}>
            {iconNode(<ChevronsRight />)}
          </TipButton>
        )}
        <main className={`${S}__main`}>{children}</main>
      </div>
      {narrow && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={268} mask title={brand.name ?? '导航'} className={`${S}__drawer`}>
          {tabs?.length ? <div className={`${S}__drawer-tabs`}>{moduleTabs}</div> : null}
          {search && <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${S}__drawer-search`, search.className)} />}
          {sidebarContent}
        </Drawer>
      )}
    </div>
  )
}

export const SuitePage = (props: ShellPageProps) => <ShellPageFrame cls={S} {...props} />
