import { ChevronRight, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment, useMemo } from 'react'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { renderNavRows } from './nav'
import { AccountButton, IconAction } from './parts'
import type { ShellPageProps, ShellViewProps } from './Shell'

// 多维表格站点式：白底通栏顶栏（标志和名字、右边的按钮和头像），下面左边白底侧边栏，内容居中。四种里最简单的一种。
// 数字在 参考/站点管理页实测/关键尺寸.json，样式在 shell.css 的 .lark-shell-site 那段，tests/shell-layouts.test.mjs 核对。
// 导航每一级都是同样的一行，有下级的右边一个箭头、点了展开，下级往里缩一格。

const S = 'lark-shell-site'

export function SiteShell({ tree, narrow, drawerOpen, setDrawerOpen, brand, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed } = tree
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  const { row: rowProps } = tree
  const renderNode = useMemo(() => renderNavRows((node, render) => {
    const { item, level, hasKids, open } = node
    const row = (
      <div {...rowProps(node)} className={cx(`${S}__item`, `${S}__item--level-${level}`, node.lit && `${S}__item--selected`)}>
        {item.icon != null && iconNode(item.icon, `${S}__item-icon`)}
        <span className={`${S}__label`}>{item.label}</span>
        {hasKids && iconNode(<ChevronRight />, `${S}__item-arrow`)}
      </div>
    )
    if (!hasKids) return <Fragment key={item.key}>{row}</Fragment>
    return (
      <div key={item.key} className={`${S}__group`} role="none">
        {row}
        {open && (
          <div role="group" className={`${S}__children`}>
            {node.kids.map(render)}
          </div>
        )}
      </div>
    )
  }), [rowProps])

  const brandContent = (
    <>
      {brand.logo != null && <span className={`${S}__logo`}>{brand.logo}</span>}
      {brand.name != null && <span className={`${S}__name`}>{brand.name}</span>}
    </>
  )

  const sidebarInner = (
    <div className={`${S}__sidebar-inner`}>
      <div className={`${S}__top`}>
        {search && <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${S}__search`, search.className)} />}
        {!narrow && (
          <button ref={tree.collapseRef} type="button" className={`${S}__toggle`} aria-label="收起侧边栏" onClick={() => tree.toggle(true)}>
            {iconNode(<ChevronsLeft />, `${S}__toggle-icon`)}
          </button>
        )}
      </div>
      <div ref={tree.scrollRef} className={`${S}__nav`} aria-label="导航" {...tree.tree}>
        {tree.nodes.map(renderNode)}
      </div>
      {tree.empty && (
        <div className={`${S}__empty`} role="status">
          无搜索结果
        </div>
      )}
    </div>
  )

  return (
    <div className={cx(S, collapsed && `${S}--collapsed`, narrow && `${S}--narrow`, className)} style={style}>
      <header className={`${S}__header`}>
        {narrow && (
          <button type="button" className={`${S}__toggle ${S}__menu-btn`} aria-label="打开导航" onClick={() => setDrawerOpen(true)}>
            {iconNode(<MenuIcon />, `${S}__toggle-icon`)}
          </button>
        )}
        {brand.href ? (
          <a className={`${S}__brand`} href={brand.href}>
            {brandContent}
          </a>
        ) : (
          <div className={`${S}__brand`}>{brandContent}</div>
        )}
        {account || buttons.length ? (
          <div className={`${S}__extra`}>
            {buttons.map((a) => (
              <IconAction key={a.key} action={a} cls={S} menuAt="bottomRight" tipAt="bottom" />
            ))}
            {account && <AccountButton account={account} size={32} shape="circle" cls={S} menuAt="bottomRight" tipAt="bottom" />}
          </div>
        ) : null}
      </header>
      <div className={`${S}__body`}>
        {!narrow && (
          <aside className={`${S}__sidebar`} aria-label="侧边栏" inert={collapsed}>
            {sidebarInner}
          </aside>
        )}
        {!narrow && collapsed && (
          <button ref={tree.expandRef} type="button" className={`${S}__toggle ${S}__expand`} aria-label="展开侧边栏" onClick={() => tree.toggle(false)}>
            {iconNode(<ChevronsRight />, `${S}__toggle-icon`)}
          </button>
        )}
        <main className={`${S}__main`}>{children}</main>
      </div>
      {narrow && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={268} mask title={brand.name ?? '导航'}>
          {sidebarInner}
        </Drawer>
      )}
    </div>
  )
}

/** 内容居中：标题一行（右边放按钮），下面是正文。不传 title/extra 时省略页头。 */
export function SitePage({ title, extra, children, className, style }: ShellPageProps) {
  return (
    <div className={cx(`${S}__page`, className)} style={style}>
      {(title != null || extra != null) && (
        <div className={`${S}__page-header`}>
          {title != null && <h1 className={`${S}__page-title`}>{title}</h1>}
          {extra != null && <div className={`${S}__page-extra`}>{extra}</div>}
        </div>
      )}
      <div className={`${S}__page-body`}>{children}</div>
    </div>
  )
}
