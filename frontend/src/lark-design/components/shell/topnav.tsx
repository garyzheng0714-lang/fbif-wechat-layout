import { ArrowLeft, ChevronDown, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment } from 'react'
import { cx } from '../../cx'
import { Breadcrumb } from '../breadcrumb/Breadcrumb'
import { Button } from '../button/Button'
import { Drawer } from '../drawer/Drawer'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { Tabs } from '../tabs/Tabs'
import { AccountButton, IconAction } from './parts'
import type { ShellNavItem, ShellPageProps, ShellViewProps } from './Shell'

// 纯顶栏全宽壳（topnav）：抽象自飞书招聘、词典、门户与宽表工作台。
// 取消左侧全局导航，把一级导航排在顶栏（带子项自动弹出下拉菜单），右侧放搜索、主操作按钮与账号，下方 100% 宽度留给业务内容。

const T = 'lark-shell-topnav'

function hasKey(item: ShellNavItem, key: string): boolean {
  if (item.key === key) return true
  return (item.children ?? []).some((c) => hasKey(c, key))
}

export function TopNavShell({
  tree, narrow, drawerOpen, setDrawerOpen,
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
  const selected = tree.selected

  const brandContent = (
    <>
      {brand.logo != null && <span className={`${T}__logo`}>{brand.logo}</span>}
      {brand.name != null && <span className={`${T}__name`}>{brand.name}</span>}
    </>
  )

  return (
    <div className={cx(T, narrow && `${T}--narrow`, className)} style={style}>
      <header className={`${T}__header`}>
        <div className={`${T}__header-left`}>
          {narrow && (
            <button type="button" className={`${T}__menu-btn`} aria-label="打开导航" onClick={() => setDrawerOpen(true)}>
              {iconNode(<MenuIcon />)}
            </button>
          )}
          {brand.href ? (
            <a className={`${T}__brand`} href={brand.href}>
              {brandContent}
            </a>
          ) : (
            <div className={`${T}__brand`}>{brandContent}</div>
          )}
          {!narrow && (
            <nav className={`${T}__nav`} aria-label="主导航">
              {nav.map((item) => {
                const active = selected ? hasKey(item, selected) : false
                const kids = item.children ?? []
                if (!kids.length) {
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={cx(`${T}__nav-item`, active && `${T}__nav-item--active`)}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => tree.select(item.key)}
                    >
                      <span>{item.label}</span>
                    </button>
                  )
                }
                const menuItems = kids.flatMap((child) =>
                  child.children?.length
                    ? child.children.map((g) => ({ key: g.key, label: `${child.label} / ${g.label}`, onClick: () => tree.select(g.key) }))
                    : [{ key: child.key, label: child.label, onClick: () => tree.select(child.key) }],
                )
                return (
                  <Dropdown key={item.key} menu={{ items: menuItems, selectedKeys: selected ? [selected] : [] }}>
                    <button type="button" className={cx(`${T}__nav-item`, active && `${T}__nav-item--active`)}>
                      <span>{item.label}</span>
                      {iconNode(<ChevronDown />, `${T}__nav-arrow`)}
                    </button>
                  </Dropdown>
                )
              })}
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
      {narrow && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={268} mask title={brand.name ?? '导航'} className={`${T}__drawer`}>
          {search && <Input {...search} prefix={<SearchIcon />} allowClear className={`${T}__drawer-search`} />}
          <div className={`${T}__drawer-nav`}>
            {nav.map((item) => (
              <Fragment key={item.key}>
                {!item.children?.length ? (
                  <button
                    type="button"
                    className={cx(`${T}__drawer-item`, selected === item.key && `${T}__drawer-item--active`)}
                    onClick={() => {
                      tree.select(item.key)
                      setDrawerOpen(false)
                    }}
                  >
                    {item.icon != null && iconNode(item.icon, `${T}__drawer-icon`)}
                    <span>{item.label}</span>
                  </button>
                ) : (
                  <div className={`${T}__drawer-group`}>
                    <div className={`${T}__drawer-group-title`}>{item.label}</div>
                    {item.children.flatMap((c) => (c.children?.length ? c.children : [c])).map((leaf) => (
                      <button
                        key={leaf.key}
                        type="button"
                        className={cx(`${T}__drawer-item`, `${T}__drawer-item--sub`, selected === leaf.key && `${T}__drawer-item--active`)}
                        onClick={() => {
                          tree.select(leaf.key)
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

export function TopNavPage({
  breadcrumb,
  back,
  title,
  description,
  extra,
  tabs,
  activeTab,
  defaultActiveTab,
  onTabChange,
  surface = 'canvas',
  children,
  className,
  style,
}: ShellPageProps) {
  const hasHead = back != null || title != null || description != null || extra != null || !!tabs?.length
  return (
    <div className={cx(`${T}__page`, surface === 'card' && `${T}__page--card`, className)} style={style}>
      {breadcrumb?.length ? (
        <div className={`${T}__breadcrumb`}>
          <Breadcrumb items={breadcrumb} />
        </div>
      ) : null}
      {hasHead && (
        <div className={`${T}__page-head`}>
          {(back != null || title != null || description != null || extra != null) && (
            <div className={`${T}__page-head-row`}>
              <div className={`${T}__page-head-main`}>
                <div className={`${T}__page-title-row`}>
                  {back && (
                    <Button variant="icon" icon={<ArrowLeft />} aria-label={typeof back.label === 'string' ? back.label : '返回'} onClick={back.onClick} />
                  )}
                  {title != null && <h1 className={`${T}__page-title`}>{title}</h1>}
                </div>
                {description != null && <div className={`${T}__page-desc`}>{description}</div>}
              </div>
              {extra != null && <div className={`${T}__page-extra`}>{extra}</div>}
            </div>
          )}
          {tabs?.length ? <Tabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} /> : null}
        </div>
      )}
      <div className={`${T}__page-body`}>{children}</div>
    </div>
  )
}
