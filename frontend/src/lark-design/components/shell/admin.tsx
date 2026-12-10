import { ArrowLeft, ChevronDown, ChevronsLeft, ChevronsRight, Menu as MenuIcon, Search as SearchIcon } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useMediaQuery } from '../../useMediaQuery'
import { Avatar } from '../avatar/Avatar'
import { Breadcrumb } from '../breadcrumb/Breadcrumb'
import { Button } from '../button/Button'
import { Drawer } from '../drawer/Drawer'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { Tabs as PageTabs } from '../tabs/Tabs'
import { Tooltip } from '../tooltip/Tooltip'
import { renderNavRows } from './nav'
import type { ShellAccount, ShellAction, ShellNavItem, ShellPageProps, ShellViewProps } from './Shell'

// 管理后台式：结构和数字照在飞书后台真页面上读的骨架（参考/管理后台实测/页面骨架/），数字记在同目录的 关键尺寸.json，
// 样式在 shell.css 开头那段（.lark-shell），tests/shell.test.mjs 核对。

/** 窗口窄于 640（手机竖屏）时顶栏放不下搜索框（390 宽只剩 71、320 宽只剩 1）：收成一个放大镜按钮，点开整条顶栏换成搜索条。 */
const NARROW_SEARCH = '(max-width: 639px)'
/** 窗口窄于 768 时左侧导航收进抽屉，避免挤占内容区。 */

/**
 * 窄屏的搜索：平时只有放大镜按钮；点开（或框里本来就有字）整条顶栏换成搜索框加「取消」，点开时光标直接进框。
 * 「取消」和退出键清空搜索词、收回成按钮，焦点回到放大镜按钮；调用方自己处理了退出键（preventDefault）的只收回，不再清一次。
 */
function useNarrowSearch(search: ShellViewProps['search']) {
  const narrow = useMediaQuery(NARROW_SEARCH) && !!search
  const [open, setOpen] = useState(false)
  if (open && !narrow) setOpen(false)
  const headerRef = useRef<HTMLElement>(null)
  const bar = narrow && (open || !!search?.value)
  const wasBar = useRef(bar)
  // 人点「取消」或按退出键收回的，收回后焦点回到放大镜按钮；别的原因收回（比如搜索词被页面清掉）不抢焦点
  const restore = useRef(false)
  useEffect(() => {
    const header = headerRef.current
    if (bar && open && !wasBar.current) header?.querySelector<HTMLInputElement>('.lark-shell__search input')?.focus()
    if (!bar && restore.current) {
      restore.current = false
      header?.querySelector<HTMLButtonElement>('.lark-shell__search-toggle')?.focus()
    }
    wasBar.current = bar
  }, [bar, open])
  const close = (clear: boolean) => {
    restore.current = true
    setOpen(false)
    if (clear && search?.value) search.onChange?.('')
  }
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    search?.onKeyDown?.(event)
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) close(!event.defaultPrevented)
  }
  return { narrow, bar, headerRef, open: () => setOpen(true), close, onKeyDown }
}

/** 下面一共几项（各级都算），下级容器展开时的最大高度按它算（飞书每项给 48）。 */
const descendants = (item: ShellNavItem): number => (item.children ?? []).reduce((n, k) => n + 1 + descendants(k), 0)

function TopAction({ action }: { action: Exclude<ShellAction, 'divider'> }) {
  const button = <Button variant="icon" icon={action.icon} aria-label={action.label} onClick={action.onClick} />
  return (
    <span className="lark-shell__action">
      {action.menu ? (
        <Dropdown menu={action.menu} trigger="click" placement="bottomRight">
          {button}
        </Dropdown>
      ) : (
        <Tooltip title={action.label} placement="bottom">
          {button}
        </Tooltip>
      )}
      {action.dot && <span className="lark-shell__action-dot" />}
    </span>
  )
}

function Account({ account }: { account: ShellAccount }) {
  const initial = typeof account.name === 'string' ? account.name.slice(0, 1) : undefined
  const block = (
    <button type="button" className="lark-shell__account">
      <Avatar size={32} src={account.avatar}>
        {initial}
      </Avatar>
      <span className="lark-shell__account-text">
        <span className="lark-shell__account-name">{account.name}</span>
        {account.role != null && (
          <span className="lark-shell__account-tag">
            <span className="lark-shell__account-role">
              <span className="lark-shell__account-role-text">{account.role}</span>
            </span>
          </span>
        )}
      </span>
      {iconNode(<ChevronDown />, 'lark-shell__account-caret')}
    </button>
  )
  return account.menu ? (
    <Dropdown menu={account.menu} trigger="click" placement="bottomRight">
      {block}
    </Dropdown>
  ) : (
    block
  )
}

/** 白底顶栏、左侧灰底导航（能收起成只剩图标；窄屏切抽屉）、右边内容区。 */
export function AdminShell({ tree, narrow: narrowNav, drawerOpen, setDrawerOpen, brand, tabs, activeTab, defaultActiveTab, onTabChange, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed } = tree
  const narrowSearch = useNarrowSearch(search)

  const [tab, setTab] = useControlled<string | undefined>(activeTab, defaultActiveTab ?? tabs?.[0]?.key, key => key !== undefined && onTabChange?.(key))
  const tabBar = tabs?.length ? <Tabs tabs={tabs} activeTab={tab ?? tabs[0].key} onTabChange={setTab} mobile={narrowNav} /> : null

  // 结构照飞书：每项一行（图标格 + 文字区），有下级的项后面跟一个下级容器，收起的容器高度收到 0（还在页面上，点开时有展开动画）
  const { row: rowProps } = tree
  const renderNode = useMemo(() => renderNavRows((node, render) => {
    const { item, level, hasKids, open } = node
    const props = rowProps(node)
    const el = (
      <div
        {...props}
        className={cx('lark-shell__nav-item', `lark-shell__nav-item--level-${level}`, node.lit && 'lark-shell__nav-item--selected')}
      >
        <span className="lark-shell__nav-icon-cell">{level === 1 && item.icon != null && iconNode(item.icon, 'lark-shell__nav-icon')}</span>
        <span className="lark-shell__nav-text">
          <span className={cx('lark-shell__nav-label', hasKids && 'lark-shell__nav-label--group')}>{item.label}</span>
          {hasKids && level > 1 && iconNode(<ChevronDown />, cx('lark-shell__nav-arrow', open && 'lark-shell__nav-arrow--open'))}
        </span>
      </div>
    )
    const rowEl =
      !narrowNav && node.rail && level === 1 ? (
        <Tooltip title={item.label} placement="right" trigger={['hover', 'focus']}>
          {el}
        </Tooltip>
      ) : (
        el
      )
    if (!hasKids) return <Fragment key={item.key}>{rowEl}</Fragment>
    return (
      <div key={item.key} className="lark-shell__nav-group" role="none">
        {rowEl}
        <div
          role="group"
          className={cx('lark-shell__nav-children', !open && 'lark-shell__nav-children--closed')}
          style={open ? { maxHeight: descendants(item) * 48 } : undefined}
          inert={!open}
        >
          {node.kids.map(render)}
        </div>
      </div>
    )
  }), [rowProps, narrowNav])

  const brandContent = (
    <>
      {brand.logo != null && <span className="lark-shell__logo">{brand.logo}</span>}
      {brand.name != null && (!collapsed || narrowNav) && <span className="lark-shell__name">{brand.name}</span>}
    </>
  )

  const toggle = (
    <button
      type="button"
      className="lark-shell__nav-footer"
      aria-label={collapsed ? '展开导航' : undefined}
      aria-expanded={!collapsed}
      onClick={() => tree.setCollapsed(!collapsed)}
    >
      {iconNode(collapsed ? <ChevronsRight /> : <ChevronsLeft />, 'lark-shell__nav-footer-icon')}
      <span className="lark-shell__nav-footer-text">收起导航</span>
    </button>
  )

  return (
    <div className={cx('lark-shell', narrowNav && 'lark-shell--narrow', className)} style={style}>
      <header ref={narrowSearch.headerRef} className={cx('lark-shell__header', narrowSearch.bar && 'lark-shell__header--searching')}>
        {narrowSearch.bar && search ? (
          <div className="lark-shell__search-bar">
            <Input {...search} prefix={<SearchIcon />} allowClear onKeyDown={narrowSearch.onKeyDown} className={cx('lark-shell__search', 'lark-shell__search--bar', search.className)} />
            <Button variant="text" className="lark-shell__search-cancel" onClick={() => narrowSearch.close(true)}>
              取消
            </Button>
          </div>
        ) : (
          <>
            {narrowNav && (
              <Button variant="icon" icon={<MenuIcon />} aria-label="打开导航" className="lark-shell__menu-toggle" onClick={() => setDrawerOpen(true)} />
            )}
            <div className={cx('lark-shell__brand', collapsed && !narrowNav && 'lark-shell__brand--collapsed')}>
              {brand.href ? (
                // 收起时名字不显示，读屏读的名字放到链接上
                <a className="lark-shell__brand-inner" href={brand.href} aria-label={collapsed && typeof brand.name === 'string' ? brand.name : undefined}>
                  {brandContent}
                </a>
              ) : (
                <div className="lark-shell__brand-inner">{brandContent}</div>
              )}
            </div>
            {!narrowNav && tabBar}
            <div className={cx('lark-shell__center', narrowSearch.narrow && 'lark-shell__center--narrow')}>
              {search &&
                (narrowSearch.narrow ? (
                  <Button variant="icon" icon={<SearchIcon />} aria-label={search['aria-label'] ?? search.placeholder ?? '搜索'} className="lark-shell__search-toggle" onClick={narrowSearch.open} />
                ) : (
                  <Input {...search} prefix={<SearchIcon />} allowClear className={cx('lark-shell__search', search.className)} />
                ))}
            </div>
            {(actions?.length || account) && (
              <div className="lark-shell__extra">
                {actions?.map((a, i) => (a === 'divider' ? <span key={`divider-${i}`} className="lark-shell__divider" /> : <TopAction key={a.key} action={a} />))}
                {account && <Account account={account} />}
              </div>
            )}
          </>
        )}
      </header>
      <div className="lark-shell__body">
        {!narrowNav && (
          <nav className={cx('lark-shell__nav', collapsed && 'lark-shell__nav--collapsed')} aria-label="导航">
            <div className="lark-shell__nav-inner">
              <div className="lark-shell__nav-scroll" ref={tree.scrollRef}>
                <div className="lark-shell__nav-tree" {...tree.tree}>
                  {tree.nodes.map(renderNode)}
                </div>
                {tree.empty && (
                  <div className="lark-shell__nav-empty" role="status">
                    无搜索结果
                  </div>
                )}
              </div>
              {collapsed ? (
                <Tooltip title="展开导航" placement="right">
                  {toggle}
                </Tooltip>
              ) : (
                toggle
              )}
            </div>
          </nav>
        )}
        <main className="lark-shell__main">{children}</main>
      </div>
      {narrowNav && (
        <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} placement="left" size={268} mask title={brand.name ?? '导航'} className="lark-shell__drawer">
          {tabBar}
          <div className="lark-shell__nav-tree" {...tree.tree}>
            {tree.nodes.map(renderNode)}
          </div>
          {tree.empty && (
            <div className="lark-shell__nav-empty" role="status">
              无搜索结果
            </div>
          )}
        </Drawer>
      )}
    </div>
  )
}

function Tabs({ tabs, activeTab: tab, onTabChange: setTab, mobile }: { tabs: NonNullable<ShellViewProps['tabs']>; activeTab: string; onTabChange: (key: string) => void; mobile: boolean }) {
  return (
    <div className="lark-shell__tabs">
      {tabs.map((t) => {
        const el = (
          <button type="button" className={cx('lark-shell__tab', t.key === tab && 'lark-shell__tab--active')} aria-current={t.key === tab ? 'page' : undefined} onClick={() => setTab(t.key)}>
            {t.icon != null && iconNode(t.icon, 'lark-shell__tab-icon')}
            {t.label}
            {t.menu && iconNode(<ChevronDown />, 'lark-shell__tab-arrow')}
          </button>
        )
        return t.menu ? (
          <Dropdown key={t.key} menu={t.menu} trigger={mobile ? 'click' : 'hover'}>
            {el}
          </Dropdown>
        ) : (
          <Fragment key={t.key}>{el}</Fragment>
        )
      })}
    </div>
  )
}

/** 面包屑、可选标题卡（支持返回箭头、页签栏；不传标题时不画标题卡和横线）、白底正文卡或灰底多卡画布。 */
export function AdminPage({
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
  const hasHeadRow = back != null || title != null || description != null || extra != null
  const hasHead = hasHeadRow || !!tabs?.length
  const head = hasHead ? (
    <div className={cx('lark-shell-page__head', !!tabs?.length && 'lark-shell-page__head--tabs')}>
      {hasHeadRow && (
        <div className="lark-shell-page__head-row">
          <div className="lark-shell-page__head-main">
            {back ? (
              <div className="lark-shell-page__title-row">
                <Button
                  variant="icon"
                  icon={<ArrowLeft />}
                  aria-label={typeof back.label === 'string' ? back.label : '返回'}
                  className="lark-shell-page__back"
                  onClick={back.onClick}
                />
                {title != null && <h1 className="lark-shell-page__title">{title}</h1>}
              </div>
            ) : (
              title != null && <h1 className="lark-shell-page__title">{title}</h1>
            )}
            {description != null && (
              <div className="lark-shell-page__description">
                <span className="lark-shell-page__description-text">{description}</span>
              </div>
            )}
          </div>
          {extra != null && <div className="lark-shell-page__extra">{extra}</div>}
        </div>
      )}
      {tabs?.length ? (
        <div className="lark-shell-page__tabs">
          <PageTabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} />
        </div>
      ) : null}
    </div>
  ) : null

  return (
    <div className={cx('lark-shell-page', surface === 'canvas' && 'lark-shell-page--canvas', className)} style={style}>
      <div className="lark-shell-page__breadcrumb">{breadcrumb?.length ? <Breadcrumb items={breadcrumb} /> : null}</div>
      {surface === 'canvas' ? (
        <div className="lark-shell-page__canvas">
          {head}
          <div className="lark-shell-page__canvas-body">{children}</div>
        </div>
      ) : (
        <div className="lark-shell-page__card">
          {head}
          <div className="lark-shell-page__body">{children}</div>
        </div>
      )}
    </div>
  )
}
