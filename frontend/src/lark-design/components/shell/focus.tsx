import { ArrowLeft, ChevronRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment, useMemo } from 'react'
import { cx } from '../../cx'
import { Breadcrumb } from '../breadcrumb/Breadcrumb'
import { Button } from '../button/Button'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { Tabs } from '../tabs/Tabs'
import { renderNavRows } from './nav'
import { AccountButton, IconAction } from './parts'
import type { ShellPageProps, ShellViewProps } from './Shell'

// 专注子页 / 独立任务壳（focus）：抽象自成员邀请、飞书绩效评估、飞书妙记、新建审批搭建器、飞书人事与招聘独立设置中心。
// 去掉全局主侧栏，顶栏仅保留返回按钮 + 标题 + 居中槽（步骤条/视图切换） + 右上主次动作；若传入 nav 则作为页内设置目录侧栏显示。

const F = 'lark-shell-focus'

export function FocusShell({
  tree, narrow, drawerOpen, setDrawerOpen,
  brand,
  nav,
  search,
  actions,
  account,
  onBack,
  backLabel = '返回',
  pageTitle,
  headerCenter,
  headerExtra,
  sidebarHeader,
  children,
  className,
  style,
}: ShellViewProps) {

  const hasSidebar = nav.length > 0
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
            className={cx(`${F}__item`, `${F}__item--level-${level}`, node.lit && `${F}__item--selected`)}
          >
            {item.icon != null && iconNode(item.icon, `${F}__item-icon`)}
            <span className={`${F}__label`}>{item.label}</span>
            {hasKids && iconNode(<ChevronRight />, cx(`${F}__arrow`, open && `${F}__arrow--open`))}
          </div>
        )
        if (!hasKids) return <Fragment key={item.key}>{el}</Fragment>
        return (
          <div key={item.key} className={`${F}__group`} role="none">
            {el}
            {open && (
              <div role="group" className={`${F}__children`}>
                {node.kids.map(render)}
              </div>
            )}
          </div>
        )
      }),
    [rowProps],
  )

  const sidebarContent = (
    <div className={`${F}__sidebar-inner`}>
      {sidebarHeader != null && <div className={`${F}__sidebar-head`}>{sidebarHeader}</div>}
      {search && (
        <div className={`${F}__sidebar-search`}>
          <Input {...search} prefix={<SearchIcon />} allowClear />
        </div>
      )}
      <div ref={tree.scrollRef} className={`${F}__nav`} aria-label="页内导航" {...tree.tree}>
        {tree.nodes.map(renderNode)}
        {tree.empty && (
          <div className={`${F}__empty`} role="status">
            无搜索结果
          </div>
        )}
      </div>
    </div>
  )

  return (
    <div className={cx(F, hasSidebar && `${F}--with-sidebar`, narrow && `${F}--narrow`, className)} style={style}>
      <header className={`${F}__header`}>
        <div className={`${F}__header-left`}>
          {narrow && hasSidebar && (
            <button type="button" className={`${F}__menu-btn`} aria-label="打开目录" onClick={() => setDrawerOpen(true)}>
              {iconNode(<MenuIcon />)}
            </button>
          )}
          {onBack && (
            <button type="button" className={`${F}__back`} onClick={onBack}>
              {iconNode(<ArrowLeft />, `${F}__back-icon`)}
              <span>{backLabel}</span>
            </button>
          )}
          {onBack && (pageTitle != null || brand.name != null) && <span className={`${F}__vsep`} aria-hidden="true" />}
          {!onBack && brand.logo != null && <span className={`${F}__logo`}>{brand.logo}</span>}
          <span className={`${F}__title`}>{pageTitle ?? brand.name}</span>
        </div>
        {headerCenter != null && <div className={`${F}__header-center`}>{headerCenter}</div>}
        <div className={`${F}__header-right`}>
          {headerExtra != null && <div className={`${F}__header-extra`}>{headerExtra}</div>}
          {buttons.map((a) => (
            <IconAction key={a.key} action={a} cls={F} menuAt="bottomRight" tipAt="bottom" />
          ))}
          {account && <AccountButton account={account} size={32} shape="circle" cls={F} menuAt="bottomRight" tipAt="bottom" />}
        </div>
      </header>
      <div className={`${F}__body`}>
        {hasSidebar && !narrow && (
          <aside className={`${F}__sidebar`} aria-label="设置目录">
            {sidebarContent}
          </aside>
        )}
        <main className={`${F}__main`}>{children}</main>
      </div>
      {narrow && hasSidebar && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={268} mask title={pageTitle ?? brand.name ?? '目录'} className={`${F}__drawer`}>
          {sidebarContent}
        </Drawer>
      )}
    </div>
  )
}

export function FocusPage({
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
    <div className={cx(`${F}__page`, surface === 'card' && `${F}__page--card`, className)} style={style}>
      {breadcrumb?.length ? (
        <div className={`${F}__breadcrumb`}>
          <Breadcrumb items={breadcrumb} />
        </div>
      ) : null}
      {hasHead && (
        <div className={`${F}__page-head`}>
          {(back != null || title != null || description != null || extra != null) && (
            <div className={`${F}__page-head-row`}>
              <div className={`${F}__page-head-main`}>
                <div className={`${F}__page-title-row`}>
                  {back && (
                    <Button variant="icon" icon={<ArrowLeft />} aria-label={typeof back.label === 'string' ? back.label : '返回'} onClick={back.onClick} />
                  )}
                  {title != null && <h1 className={`${F}__page-title`}>{title}</h1>}
                </div>
                {description != null && <div className={`${F}__page-desc`}>{description}</div>}
              </div>
              {extra != null && <div className={`${F}__page-extra`}>{extra}</div>}
            </div>
          )}
          {tabs?.length ? <Tabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} /> : null}
        </div>
      )}
      <div className={`${F}__page-body`}>{children}</div>
    </div>
  )
}
