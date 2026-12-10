import { ArrowLeft, ChevronRight, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { cx } from '../../cx'
import { Breadcrumb } from '../breadcrumb/Breadcrumb'
import { Button } from '../button/Button'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { Tabs } from '../tabs/Tabs'
import { Tooltip } from '../tooltip/Tooltip'
import { AccountButton, IconAction } from './parts'
import type { ShellNavItem, ShellPageProps, ShellViewProps } from './Shell'

// 双侧栏工作台壳（rail）：抽象自飞书服务台、飞书项目空间、飞书客户端（消息/任务/邮箱）的双轨布局。
// 最左 64px 极窄主图标轨（支持 dark 深海蓝灰轨 / light 浅灰轨）切一级模块，第二列 216px 可收起二级子菜单，右侧主内容区。

const R = 'lark-shell-rail'

function containsKey(item: ShellNavItem, key: string): boolean {
  if (item.key === key) return true
  return (item.children ?? []).some((c) => containsKey(c, key))
}

function firstLeaf(item: ShellNavItem): string {
  if (!item.children?.length) return item.key
  return firstLeaf(item.children[0])
}

export function RailShell({
  tree, narrow, drawerOpen, setDrawerOpen,
  brand,
  nav,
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
  const { collapsed } = tree

  const selected = tree.selected
  const activeTop = useMemo(() => {
    if (selected) {
      const hit = nav.find((item) => containsKey(item, selected))
      if (hit) return hit
    }
    return nav[0]
  }, [nav, selected])

  const subItems = activeTop?.children ?? []
  const hasSub = subItems.length > 0
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  const [openGroups, setOpenGroups] = useState<Set<string>>(() => new Set(subItems.map((i) => i.key)))
  useEffect(() => {
    if (subItems.length) setOpenGroups((prev) => new Set([...prev, ...subItems.map((i) => i.key)]))
  }, [activeTop?.key])

  const toggleGroup = (key: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  const renderSubList = () => (
    <div className={`${R}__sub-inner`}>
      <div className={`${R}__sub-head`}>
        <span className={`${R}__sub-title`}>{activeTop?.label ?? brand.name}</span>
        {!narrow && (
          <button type="button" className={`${R}__collapse`} aria-label="收起子导航" onClick={() => tree.toggle(true)}>
            {iconNode(<ChevronsLeft />)}
          </button>
        )}
      </div>
      {sidebarHeader != null && <div className={`${R}__sub-custom`}>{sidebarHeader}</div>}
      {search && (
        <div className={`${R}__sub-search`}>
          <Input {...search} prefix={<SearchIcon />} allowClear />
        </div>
      )}
      <div className={`${R}__sub-nav`} role="tree" aria-label="二级导航">
        {subItems.map((item) => {
          const kids = item.children ?? []
          if (!kids.length) {
            const active = selected === item.key
            return (
              <button
                key={item.key}
                type="button"
                className={cx(`${R}__sub-item`, active && `${R}__sub-item--selected`)}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  tree.select(item.key)
                  if (narrow) setDrawerOpen(false)
                }}
              >
                {item.icon != null && iconNode(item.icon, `${R}__sub-icon`)}
                <span className={`${R}__sub-label`}>{item.label}</span>
              </button>
            )
          }
          const isOpen = openGroups.has(item.key) || !!navFilter?.trim()
          return (
            <div key={item.key} className={`${R}__sub-group`}>
              <button type="button" className={`${R}__sub-group-title`} aria-expanded={isOpen} onClick={() => toggleGroup(item.key)}>
                {iconNode(<ChevronRight />, cx(`${R}__sub-arrow`, isOpen && `${R}__sub-arrow--open`))}
                <span>{item.label}</span>
              </button>
              {isOpen && (
                <div className={`${R}__sub-children`}>
                  {kids.map((child) => {
                    const active = selected === child.key
                    return (
                      <button
                        key={child.key}
                        type="button"
                        className={cx(`${R}__sub-item`, `${R}__sub-item--child`, active && `${R}__sub-item--selected`)}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => {
                          tree.select(child.key)
                          if (narrow) setDrawerOpen(false)
                        }}
                      >
                        {child.icon != null && iconNode(child.icon, `${R}__sub-icon`)}
                        <span className={`${R}__sub-label`}>{child.label}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
        {!subItems.length && <div className={`${R}__empty`}>无搜索结果</div>}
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
          <div className={`${R}__rail-items`}>
            {nav.map((item) => {
              const active = activeTop?.key === item.key
              return (
                <Tooltip key={item.key} title={item.label} placement="right">
                  <button
                    type="button"
                    className={cx(`${R}__rail-item`, active && `${R}__rail-item--active`)}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      tree.select(firstLeaf(item))
                      if (collapsed && item.children?.length) tree.toggle(false)
                    }}
                  >
                    <span className={`${R}__rail-icon`}>{item.icon != null ? iconNode(item.icon) : item.label.slice(0, 1)}</span>
                    <span className={`${R}__rail-label`}>{item.label.slice(0, 4)}</span>
                  </button>
                </Tooltip>
              )
            })}
          </div>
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
              <button type="button" className={`${R}__menu-btn`} aria-label="打开导航" onClick={() => setDrawerOpen(true)}>
                {iconNode(<MenuIcon />)}
              </button>
            )}
            {!narrow && hasSub && collapsed && (
              <button type="button" className={`${R}__expand`} aria-label="展开子导航" onClick={() => tree.toggle(false)}>
                {iconNode(<ChevronsRight />)}
              </button>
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
            {nav.map((item) => (
              <button
                key={item.key}
                type="button"
                className={cx(`${R}__drawer-mod`, activeTop?.key === item.key && `${R}__drawer-mod--active`)}
                onClick={() => {
                  tree.select(firstLeaf(item))
                  if (!item.children?.length) setDrawerOpen(false)
                }}
              >
                {item.icon != null && iconNode(item.icon)}
                <span>{item.label}</span>
              </button>
            ))}
          </div>
          {hasSub && renderSubList()}
        </Drawer>
      )}
    </div>
  )
}

export function RailPage({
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
    <div className={cx(`${R}__page`, surface === 'canvas' && `${R}__page--canvas`, className)} style={style}>
      {breadcrumb?.length ? (
        <div className={`${R}__breadcrumb`}>
          <Breadcrumb items={breadcrumb} />
        </div>
      ) : null}
      {hasHead && (
        <div className={`${R}__page-head`}>
          {(back != null || title != null || description != null || extra != null) && (
            <div className={`${R}__page-head-row`}>
              <div className={`${R}__page-head-main`}>
                <div className={`${R}__page-title-row`}>
                  {back && (
                    <Button variant="icon" icon={<ArrowLeft />} aria-label={typeof back.label === 'string' ? back.label : '返回'} onClick={back.onClick} />
                  )}
                  {title != null && <h1 className={`${R}__page-title`}>{title}</h1>}
                </div>
                {description != null && <div className={`${R}__page-desc`}>{description}</div>}
              </div>
              {extra != null && <div className={`${R}__page-extra`}>{extra}</div>}
            </div>
          )}
          {tabs?.length ? <Tabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} /> : null}
        </div>
      )}
      <div className={`${R}__page-body`}>{children}</div>
    </div>
  )
}
