import { ChevronRight, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment, useMemo } from 'react'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { renderNavRows } from './nav'
import { AccountButton, IconAction } from './parts'
import type { ShellPageProps, ShellViewProps } from './Shell'

// 云文档式：左边从顶到底的灰底侧边栏（收起按钮、标志、搜索、导航、底栏一排按钮），选中是蓝色，右边白底内容区。
// 数字在 参考/云文档实测/关键尺寸.json，样式在 shell.css 的 .lark-shell-docs 那段，tests/shell-layouts.test.mjs 核对。
// 导航：没有下级的一级项是普通项；有下级的一级项是一个分组（小字标题，吸顶，点了折叠）；再往下有层级的是树形项，左边一个展开箭头，下级往里缩一格。

const D = 'lark-shell-docs'

export function DocsShell({ tree, narrow, drawerOpen, setDrawerOpen, brand, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed } = tree
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  const { row: rowProps } = tree
  const renderNode = useMemo(() => renderNavRows((node, render) => {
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
    // 树形项：有下级的，和第三级；没下级的留一个空的箭头格，字和兄弟对齐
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
      <div key={item.key} role="none">
        {row}
        {open && (
          <div role="group" className={`${D}__children`}>
            {node.kids.map(render)}
          </div>
        )}
      </div>
    )
  }), [rowProps])

  const brandContent = (
    <>
      {brand.logo != null && <span className={`${D}__logo`}>{brand.logo}</span>}
      {brand.name != null && <span className={`${D}__name`}>{brand.name}</span>}
    </>
  )

  const sidebarInner = (
    <div className={`${D}__sidebar-inner`}>
      <div className={`${D}__top`}>
        {!narrow && (
          <button ref={tree.collapseRef} type="button" className={`${D}__toggle ${D}__collapse`} aria-label="收起侧边栏" onClick={() => tree.toggle(true)}>
            {iconNode(<ChevronsLeft />, `${D}__toggle-icon`)}
          </button>
        )}
        {brand.href ? (
          <a className={`${D}__brand`} href={brand.href}>
            {brandContent}
          </a>
        ) : (
          <div className={`${D}__brand`}>{brandContent}</div>
        )}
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
        <button ref={tree.expandRef} type="button" className={`${D}__toggle ${D}__expand`} aria-label="展开侧边栏" onClick={() => tree.toggle(false)}>
          {iconNode(<ChevronsRight />, `${D}__toggle-icon`)}
        </button>
      )}
      {narrow && (
        <button type="button" className={`${D}__toggle ${D}__expand`} aria-label="打开导航" onClick={() => setDrawerOpen(true)}>
          {iconNode(<MenuIcon />, `${D}__toggle-icon`)}
        </button>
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

/** 64 高的标题行（右边放按钮），下面正文直接铺在白底上。不传 title/extra 时省略页头。 */
export function DocsPage({ title, extra, children, className, style }: ShellPageProps) {
  return (
    <div className={cx(`${D}__page`, className)} style={style}>
      {(title != null || extra != null) && (
        <div className={`${D}__page-header`}>
          {title != null && <h1 className={`${D}__page-title`}>{title}</h1>}
          {extra != null && <div className={`${D}__page-extra`}>{extra}</div>}
        </div>
      )}
      <div className={`${D}__page-body`}>{children}</div>
    </div>
  )
}
