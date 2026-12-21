import { ChevronRight, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from '../../icons'
import { Fragment, useMemo } from 'react'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { renderNavRows } from './nav'
import { AccountButton, IconAction, ShellBrand, SimplePage, TipButton } from './parts'
import type { ShellPageProps, ShellViewProps } from './types'

const D = 'lark-shell-docs'

export function DocsShell({ tree, narrow, drawerOpen, setDrawerOpen, brand, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed } = tree
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  const { row: rowProps } = tree
  const renderNode = useMemo(
    () =>
      renderNavRows((node, render) => {
        const { item, level, hasKids, open } = node
        if (level === 1 && hasKids)
          return (
            <div key={item.key} className={`${D}__group`} role="none">
              <div {...rowProps(node)} className={`${D}__group-title`}>
                <span className={`${D}__group-label`}>{item.label}</span>
                {iconNode(<ChevronRight />, `${D}__group-arrow`)}
              </div>
              {open && (
                <div role="group" className={`${D}__children`}>
                  {node.kids.map(render)}
                </div>
              )}
            </div>
          )
        const treeRow = level > 1 && (hasKids || level > 2)
        const row = (
          <div
            {...rowProps(node)}
            className={cx(`${D}__item`, treeRow && `${D}__item--tree`, `${D}__item--level-${level}`, node.lit && `${D}__item--selected`)}
          >
            {treeRow && <span className={`${D}__twisty`}>{hasKids && iconNode(<ChevronRight />, `${D}__twisty-icon`)}</span>}
            {item.icon != null && iconNode(item.icon, `${D}__item-icon`)}
            <span className={`${D}__label`}>{item.label}</span>
          </div>
        )
        if (!hasKids) return <Fragment key={item.key}>{row}</Fragment>
        return (
          <div key={item.key} className={`${D}__branch`} role="none">
            {row}
            {open && (
              <div role="group" className={`${D}__children`}>
                {node.kids.map(render)}
              </div>
            )}
          </div>
        )
      }),
    [rowProps],
  )

  const sidebarInner = (
    <div className={`${D}__sidebar-inner`}>
      <div className={`${D}__top`}>
        {!narrow && (
          <TipButton ref={tree.collapseRef} className={`${D}__toggle ${D}__collapse`} label="收起侧边栏" onClick={() => tree.toggle(true)}>
            {iconNode(<ChevronsLeft />, `${D}__toggle-icon`)}
          </TipButton>
        )}
        <ShellBrand cls={D} brand={brand} />
        {account && <AccountButton account={account} size={24} shape="circle" cls={D} menuAt="bottomRight" tipAt="bottom" />}
      </div>
      {search && (
        <div className={`${D}__search`}>
          <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${D}__search-box`, search.className)} />
        </div>
      )}
      <div ref={tree.scrollRef} className={`${D}__nav`} aria-label="导航" {...tree.tree}>
        {tree.nodes.map(renderNode)}
        {tree.empty && (
          <div className={`${D}__empty`} role="status">
            无搜索结果
          </div>
        )}
      </div>
      {buttons.length ? (
        <div className={`${D}__footer`}>
          {buttons.map((a, i) => (
            <Fragment key={a.key}>
              {i > 0 && <span className={`${D}__footer-divider`} aria-hidden="true" />}
              <IconAction action={a} cls={D} menuAt="topCenter" tipAt="top" />
            </Fragment>
          ))}
        </div>
      ) : null}
    </div>
  )

  return (
    <div className={cx(D, collapsed && `${D}--collapsed`, narrow && `${D}--narrow`, className)} style={style}>
      {!narrow && (
        <aside className={`${D}__sidebar`} aria-label="侧边栏" inert={collapsed}>
          {sidebarInner}
        </aside>
      )}
      {!narrow && collapsed && (
        <TipButton ref={tree.expandRef} className={`${D}__toggle ${D}__expand`} label="展开侧边栏" onClick={() => tree.toggle(false)}>
          {iconNode(<ChevronsRight />, `${D}__toggle-icon`)}
        </TipButton>
      )}
      {narrow && (
        <TipButton className={`${D}__toggle ${D}__expand`} label="打开导航" onClick={() => setDrawerOpen(true)}>
          {iconNode(<MenuIcon />, `${D}__toggle-icon`)}
        </TipButton>
      )}
      <main className={`${D}__main`}>{children}</main>
      {narrow && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={280} mask title={brand.name ?? '目录'}>
          {sidebarInner}
        </Drawer>
      )}
    </div>
  )
}

export const DocsPage = (props: ShellPageProps) => <SimplePage cls={D} {...props} />
