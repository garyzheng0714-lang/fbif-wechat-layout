import { ArrowLeft, Menu as MenuIcon, Search as SearchIcon } from '../../icons'
import { cx } from '../../cx'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { AccountButton, IconAction, ShellPageFrame, TipButton, useStandardTreeRows } from './parts'
import type { ShellPageProps, ShellViewProps } from './types'

const F = 'lark-shell-focus'

export function FocusShell({
  tree,
  narrow,
  drawerOpen,
  setDrawerOpen,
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
  const renderNode = useStandardTreeRows(F, tree.row)

  const sidebarContent = (
    <div className={`${F}__sidebar-inner`}>
      {sidebarHeader != null && <div className={`${F}__sidebar-head`}>{sidebarHeader}</div>}
      {search && (
        <div className={`${F}__sidebar-search`}>
          <Input {...search} prefix={<SearchIcon />} allowClear className={search.className} />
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
      <header className={cx(`${F}__header`, headerCenter != null && `${F}__header--centered`)}>
        <div className={`${F}__header-left`}>
          {narrow && hasSidebar && (
            <TipButton className={`${F}__menu-btn`} label="打开目录" onClick={() => setDrawerOpen(true)}>
              {iconNode(<MenuIcon />)}
            </TipButton>
          )}
          {onBack && (
            <button type="button" className={`${F}__back`} onClick={onBack}>
              {iconNode(<ArrowLeft />, `${F}__back-icon`)}
              <span>{backLabel}</span>
            </button>
          )}
          {onBack && (pageTitle != null || brand.name != null) && <span className={`${F}__vsep`} aria-hidden="true" />}
          {!onBack && brand.logo != null && <span className={`${F}__logo`}>{brand.logo}</span>}
          {(pageTitle != null || brand.name != null) && <span className={`${F}__title`}>{pageTitle ?? brand.name}</span>}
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

export const FocusPage = (props: ShellPageProps) => <ShellPageFrame cls={F} defaultSurface="canvas" {...props} />
