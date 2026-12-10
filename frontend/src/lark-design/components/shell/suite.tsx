import { ArrowLeft, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment, useMemo } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { Breadcrumb } from '../breadcrumb/Breadcrumb'
import { Button } from '../button/Button'
import { Drawer } from '../drawer/Drawer'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { Tabs } from '../tabs/Tabs'
import { renderNavRows } from './nav'
import { AccountButton, IconAction } from './parts'
import type { ShellPageProps, ShellViewProps } from './Shell'

// 双层导航套件壳（suite）：抽象自飞书人事、飞书绩效、飞书 OKR 等多业务域套件。
// 顶栏横向切一级大模块（tabs），左侧平坦二级菜单（可选顶部上下文切换器 sidebarHeader），右侧干净白底/灰底内容区；窄屏（<768）左侧栏自动切为抽屉。

const S = 'lark-shell-suite'

export function SuiteShell({
  tree, narrow, drawerOpen, setDrawerOpen,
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

  const { row: rowProps } = tree
  const renderNode = useMemo(
    () =>
      renderNavRows((node, render) => {
        const { item, level, hasKids, open } = node
        const props = rowProps(node)
        const el = (
          <div
            {...props}
            className={cx(`${S}__item`, `${S}__item--level-${level}`, node.lit && `${S}__item--selected`)}
          >
            {item.icon != null && iconNode(item.icon, `${S}__item-icon`)}
            <span className={`${S}__label`}>{item.label}</span>
            {hasKids && iconNode(<ChevronRight />, cx(`${S}__arrow`, open && `${S}__arrow--open`))}
          </div>
        )
        if (!hasKids) return <Fragment key={item.key}>{el}</Fragment>
        return (
          <div key={item.key} className={`${S}__group`} role="none">
            {el}
            {open && (
              <div role="group" className={`${S}__children`}>
                {node.kids.map(render)}
              </div>
            )}
          </div>
        )
      }),
    [rowProps],
  )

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

  const brandContent = (
    <>
      {brand.logo != null && <span className={`${S}__logo`}>{brand.logo}</span>}
      {brand.name != null && <span className={`${S}__name`}>{brand.name}</span>}
    </>
  )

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
            <button type="button" className={`${S}__menu-btn`} aria-label="打开导航" onClick={() => setDrawerOpen(true)}>
              {iconNode(<MenuIcon />)}
            </button>
          )}
          {brand.href ? (
            <a className={`${S}__brand`} href={brand.href}>
              {brandContent}
            </a>
          ) : (
            <div className={`${S}__brand`}>{brandContent}</div>
          )}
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
          <button ref={tree.expandRef} type="button" className={`${S}__expand`} aria-label="展开导航" onClick={() => tree.toggle(false)}>
            {iconNode(<ChevronsRight />)}
          </button>
        )}
        <main className={`${S}__main`}>{children}</main>
      </div>
      {narrow && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={268} mask title={brand.name ?? '导航'} className={`${S}__drawer`}>
          {tabs?.length ? (
            <div className={`${S}__drawer-tabs`}>
              {moduleTabs}
            </div>
          ) : null}
          {search && <Input {...search} prefix={<SearchIcon />} allowClear className={`${S}__drawer-search`} />}
          {sidebarContent}
        </Drawer>
      )}
    </div>
  )
}

export function SuitePage({
  breadcrumb,
  back,
  title,
  description,
  extra,
  tabs,
  activeTab,
  defaultActiveTab,
  onTabChange,
  surface = 'card',
  children,
  className,
  style,
}: ShellPageProps) {
  const hasHead = back != null || title != null || description != null || extra != null || !!tabs?.length
  return (
    <div className={cx(`${S}__page`, surface === 'canvas' && `${S}__page--canvas`, className)} style={style}>
      {breadcrumb?.length ? (
        <div className={`${S}__breadcrumb`}>
          <Breadcrumb items={breadcrumb} />
        </div>
      ) : null}
      {hasHead && (
        <div className={`${S}__page-head`}>
          {(back != null || title != null || description != null || extra != null) && (
            <div className={`${S}__page-head-row`}>
              <div className={`${S}__page-head-main`}>
                <div className={`${S}__page-title-row`}>
                  {back && (
                    <Button variant="icon" icon={<ArrowLeft />} aria-label={typeof back.label === 'string' ? back.label : '返回'} onClick={back.onClick} />
                  )}
                  {title != null && <h1 className={`${S}__page-title`}>{title}</h1>}
                </div>
                {description != null && <div className={`${S}__page-desc`}>{description}</div>}
              </div>
              {extra != null && <div className={`${S}__page-extra`}>{extra}</div>}
            </div>
          )}
          {tabs?.length ? <Tabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} /> : null}
        </div>
      )}
      <div className={`${S}__page-body`}>{children}</div>
    </div>
  )
}
