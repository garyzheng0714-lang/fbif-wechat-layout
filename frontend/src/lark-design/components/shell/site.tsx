import { ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { AccountButton, IconAction, ShellBrand, SimplePage, TipButton, useStandardTreeRows } from './parts'
import type { ShellPageProps, ShellViewProps } from './types'

const S = 'lark-shell-site'

export function SiteShell({ tree, narrow, drawerOpen, setDrawerOpen, brand, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed } = tree
  const buttons = actions?.filter((a) => a !== 'divider') ?? []
  const renderNode = useStandardTreeRows(S, tree.row, '__item-arrow')

  const sidebarInner = (
    <div className={`${S}__sidebar-inner`}>
      <div className={`${S}__top`}>
        {search && <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${S}__search`, search.className)} />}
        {!narrow && (
          <TipButton ref={tree.collapseRef} className={`${S}__toggle`} label="收起侧边栏" onClick={() => tree.toggle(true)}>
            {iconNode(<ChevronsLeft />, `${S}__toggle-icon`)}
          </TipButton>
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
          <TipButton className={`${S}__toggle ${S}__menu-btn`} label="打开导航" onClick={() => setDrawerOpen(true)}>
            {iconNode(<MenuIcon />, `${S}__toggle-icon`)}
          </TipButton>
        )}
        <ShellBrand cls={S} brand={brand} />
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
          <TipButton ref={tree.expandRef} className={`${S}__toggle ${S}__expand`} label="展开侧边栏" onClick={() => tree.toggle(false)}>
            {iconNode(<ChevronsRight />, `${S}__toggle-icon`)}
          </TipButton>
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

export const SitePage = (props: ShellPageProps) => <SimplePage cls={S} {...props} />
