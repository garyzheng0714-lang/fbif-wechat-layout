import { ChevronRight, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment, useMemo } from 'react'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { renderNavRows, type NavNode } from './nav'
import { AccountButton, CrumbPage, IconAction } from './parts'
import type { ShellPageProps, ShellViewProps } from './Shell'

// 飞书项目式：左边从顶到底的白底侧边栏（标志、搜索、导航、底栏），右边白底内容区。
// 数字在 参考/飞书项目实测/关键尺寸.json（从同目录 侧边栏.txt 整理），样式在 shell.css 的 .lark-shell-project 那段，tests/shell-layouts.test.mjs 核对。
// 导航：没有下级的一级项排成一段；有下级的一级项是一个分组（小字标题，点了折叠），组里的项图标放在彩色小方块里；段和段之间一条线，组和组之间一个带线的槽。

const P = 'lark-shell-project'

/** 一段连着的一级项，或者连着的几个分组。 */
type Section = { groups: false; nodes: NavNode[] } | { groups: true; nodes: NavNode[] }

export function ProjectShell({ tree, narrow, drawerOpen, setDrawerOpen, brand, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed } = tree
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  const sections = useMemo(() => {
    const sections: Section[] = []
    for (const node of tree.nodes) {
      const last = sections.at(-1)
      if (last && last.groups === node.hasKids) last.nodes.push(node)
      else sections.push({ groups: node.hasKids, nodes: [node] })
    }
    return sections
  }, [tree.nodes])

  const { row: rowProps } = tree
  const renderItem = useMemo(() => renderNavRows((node, render) => {
    const { item, level, hasKids, open } = node
    const grouped = level > 1
    const row = rowProps(node)
    const className = cx(`${P}__item`, grouped ? `${P}__item--grouped` : `${P}__item--primary`, level > 2 && `${P}__item--nested`, node.lit && `${P}__item--selected`)
    const icon =
      item.icon == null || level > 2 ? null : grouped ? (
        <span className={`${P}__item-slot`}>
          <span className={`${P}__item-badge`} style={item.color ? { backgroundColor: item.color } : undefined}>
            {iconNode(item.icon, `${P}__item-badge-icon`)}
          </span>
        </span>
      ) : (
        iconNode(item.icon, `${P}__item-icon`)
      )
    const content = (
      <>
        {icon}
        <span className={`${P}__label`}>{item.label}</span>
        {hasKids && iconNode(<ChevronRight />, `${P}__item-arrow`)}
      </>
    )
    if (!grouped)
      return (
        <div key={item.key} {...row} className={className}>
          {content}
        </div>
      )
    if (!hasKids)
      return (
        <li key={item.key} {...row} className={className}>
          {content}
        </li>
      )
    return (
      <li key={item.key} role="none">
        <div {...row} className={className}>
          {content}
        </div>
        {open && (
          <ul role="group" className={`${P}__group-list`}>
            {node.kids.map(render)}
          </ul>
        )}
      </li>
    )
  }), [rowProps])

  const renderGroup = useMemo(() => renderNavRows(node => (
    <div key={node.item.key} className={`${P}__group`} role="none">
      <div {...rowProps(node)} className={`${P}__group-header`}>
        <span className={`${P}__group-arrow`}>{iconNode(<ChevronRight />, `${P}__group-arrow-icon`)}</span>
        <span className={`${P}__label`}>{node.item.label}</span>
      </div>
      {node.open && (
        <ul role="group" className={`${P}__group-list`}>
          {node.kids.map(renderItem)}
        </ul>
      )}
    </div>
  )), [rowProps, renderItem])

  const brandContent = (
    <>
      {brand.logo != null && <span className={`${P}__logo`}>{brand.logo}</span>}
      {brand.name != null && <span className={`${P}__name`}>{brand.name}</span>}
    </>
  )

  const sidebarInner = (
    <div className={`${P}__sidebar-inner`}>
      <div className={`${P}__top`}>
        {brand.href ? (
          <a className={`${P}__brand`} href={brand.href}>
            {brandContent}
          </a>
        ) : (
          <div className={`${P}__brand`}>{brandContent}</div>
        )}
      </div>
      {!narrow && (
        <button ref={tree.collapseRef} type="button" className={`${P}__toggle ${P}__collapse`} aria-label="收起侧边栏" onClick={() => tree.toggle(true)}>
          {iconNode(<ChevronsLeft />, `${P}__toggle-icon`)}
        </button>
      )}
      <div className={`${P}__center`}>
        {search && (
          <div className={`${P}__search`}>
            <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${P}__search-box`, search.className)} />
          </div>
        )}
        {tree.empty ? (
          <div className={`${P}__empty`} role="status">
            无搜索结果
          </div>
        ) : (
          <div ref={tree.scrollRef} className={`${P}__nav`} aria-label="导航" {...tree.tree}>
            {sections.map((section, i) => (
              <Fragment key={section.nodes[0].item.key}>
                {i > 0 && <div className={`${P}__divider`} aria-hidden="true" />}
                {section.groups ? (
                  <div className={`${P}__groups`} role="none">
                    {section.nodes.map((node, j) => (
                      <Fragment key={node.item.key}>
                        {j > 0 && <div className={`${P}__group-slot`} aria-hidden="true" />}
                        {renderGroup(node)}
                      </Fragment>
                    ))}
                  </div>
                ) : (
                  <div className={`${P}__primary`} role="none">
                    {section.nodes.map(renderItem)}
                  </div>
                )}
              </Fragment>
            ))}
          </div>
        )}
      </div>
      {account || buttons.length ? (
        <div className={`${P}__footer`}>
          {account && <AccountButton account={account} size={32} shape="square" cls={P} menuAt="topLeft" tipAt="top" />}
          {buttons.length ? (
            <div className={`${P}__actions`}>
              {buttons.map((a) => (
                <IconAction key={a.key} action={a} cls={P} menuAt="topRight" tipAt="top" />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )

  return (
    <div className={cx(P, collapsed && `${P}--collapsed`, narrow && `${P}--narrow`, className)} style={style}>
      {!narrow && (
        <aside className={`${P}__sidebar`} aria-label="侧边栏" inert={collapsed}>
          {sidebarInner}
        </aside>
      )}
      {!narrow && collapsed && (
        <button ref={tree.expandRef} type="button" className={`${P}__toggle ${P}__expand`} aria-label="展开侧边栏" onClick={() => tree.toggle(false)}>
          {iconNode(<ChevronsRight />, `${P}__toggle-icon`)}
        </button>
      )}
      {narrow && (
        <button type="button" className={`${P}__toggle ${P}__expand`} aria-label="打开导航" onClick={() => setDrawerOpen(true)}>
          {iconNode(<MenuIcon />, `${P}__toggle-icon`)}
        </button>
      )}
      <main className={`${P}__main`}>{children}</main>
      {narrow && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={268} mask title={brand.name ?? '导航'}>
          {sidebarInner}
        </Drawer>
      )}
    </div>
  )
}

/** 页头一行（面包屑接标题、右边的按钮），和侧边栏顶部那行在一条中线上；下面是正文。 */
export const ProjectPage = (props: ShellPageProps) => <CrumbPage cls={P} {...props} />
