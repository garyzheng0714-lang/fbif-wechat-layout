import { ChevronRight, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment, useMemo } from 'react'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { renderNavRows } from './nav'
import { AccountButton, CrumbPage, IconAction, ShellBrand, TipButton } from './parts'
import type { NavNode, ShellPageProps, ShellViewProps } from './types'

const P = 'lark-shell-project'

type Section = { groups: false; nodes: NavNode[] } | { groups: true; nodes: NavNode[] }

export function ProjectShell({ tree, narrow, drawerOpen, setDrawerOpen, brand, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed } = tree
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  const sections = useMemo(() => {
    const list: Section[] = []
    for (const node of tree.nodes) {
      const last = list.at(-1)
      if (last && last.groups === node.hasKids) last.nodes.push(node)
      else list.push({ groups: node.hasKids, nodes: [node] })
    }
    return list
  }, [tree.nodes])

  const { row: rowProps } = tree
  const renderItem = useMemo(
    () =>
      renderNavRows((node, render) => {
        const { item, level, hasKids, open } = node
        const grouped = level > 1
        const row = rowProps(node)
        const itemClassName = cx(
          `${P}__item`,
          grouped ? `${P}__item--grouped` : `${P}__item--primary`,
          level > 2 && `${P}__item--nested`,
          node.lit && `${P}__item--selected`,
        )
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
            <div key={item.key} {...row} className={itemClassName}>
              {content}
            </div>
          )
        if (!hasKids)
          return (
            <li key={item.key} {...row} className={itemClassName}>
              {content}
            </li>
          )
        return (
          <li key={item.key} role="none">
            <div {...row} className={itemClassName}>
              {content}
            </div>
            {open && (
              <ul role="group" className={`${P}__group-list`}>
                {node.kids.map(render)}
              </ul>
            )}
          </li>
        )
      }),
    [rowProps],
  )

  const renderGroup = useMemo(
    () =>
      renderNavRows((node) => (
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
      )),
    [rowProps, renderItem],
  )

  const sidebarInner = (
    <div className={`${P}__sidebar-inner`}>
      <div className={`${P}__top`}>
        <ShellBrand cls={P} brand={brand} />
      </div>
      {!narrow && (
        <TipButton ref={tree.collapseRef} className={`${P}__toggle ${P}__collapse`} label="收起侧边栏" onClick={() => tree.toggle(true)}>
          {iconNode(<ChevronsLeft />, `${P}__toggle-icon`)}
        </TipButton>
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
        <TipButton ref={tree.expandRef} className={`${P}__toggle ${P}__expand`} label="展开侧边栏" onClick={() => tree.toggle(false)}>
          {iconNode(<ChevronsRight />, `${P}__toggle-icon`)}
        </TipButton>
      )}
      {narrow && (
        <TipButton className={`${P}__toggle ${P}__expand`} label="打开导航" onClick={() => setDrawerOpen(true)}>
          {iconNode(<MenuIcon />, `${P}__toggle-icon`)}
        </TipButton>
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

export const ProjectPage = (props: ShellPageProps) => <CrumbPage cls={P} {...props} />
