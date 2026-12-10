import { ChevronRight, ChevronsUpDown, PanelLeft, Search as SearchIcon } from 'lucide-react'
import { useCallback, useMemo, useRef, useState, type ComponentProps } from 'react'
import { cx } from '../../cx'
import { Avatar } from '../avatar/Avatar'
import { Drawer } from '../drawer/Drawer'
import { Dropdown } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import { useGlide } from '../../useGlide'
import { useMediaQuery } from '../../useMediaQuery'
import { Input } from '../input/Input'
import { Tooltip } from '../tooltip/Tooltip'
import { renderNavRows, type NavNode } from './nav'
import { CrumbPage } from './parts'
import type { ShellAccount, ShellAction, ShellPageProps, ShellViewProps } from './Shell'

// 老组件库式：照用户的老组件库 Fluid Functionalism 的 App Sidebar 区块（sidebar-app）搭，里面换成本库的组件和设计变量。
// 老组件库的侧边栏有三种外观（Sidebar 的 variant），这里是三种布局，结构和逻辑同一份，只差根上一个类（--inset / --plain / --floating），样子在 shell.css：
//   fluid           inset：整页一层浅灰底，侧边栏直接铺在底色上，主区是一张四周留 8 的圆角白卡片
//   fluid-plain     sidebar：整页白底，侧边栏贴边、右边一条边线，主区直接平铺
//   fluid-floating  floating：整页白底，侧边栏自己是一张四周留 8 的圆角浮起卡片，主区直接平铺
// 侧边栏里是品牌行、搜索框、可折叠的分组、底部账号行；收起、展开侧边栏只有一个按钮，一直在主区左上角同一个位置。
// 窗口窄于 768 时侧边栏不占位置，那个按钮改成从左边拉出一个抽屉（库里的 Drawer，带遮罩），点遮罩、按退出键、选了一项都收回去。
// 数字在 参考/老组件库实测/关键尺寸.json（每个数写了出处），样式在 shell.css 的 .lark-shell-fluid 那段，tests/shell-layouts.test.mjs 核对。
// 导航：没有下级的一级项连成一段；有下级的一级项是一个分组（小字标题，点了折叠）；再往下有下级的项点了展开一列缩进的子项，左边一条竖线。
// 每一列（一段、一组、底部按钮）指着的、选中的各一块底色，换行时滑过去，照老组件库（src/useGlide.tsx）。

const F = 'lark-shell-fluid'

/** 布局 → 老组件库的外观。 */
const VARIANT = { fluid: 'inset', 'fluid-plain': 'plain', 'fluid-floating': 'floating' } as const

/** 老组件库 mobileBreakpoint 768：窗口比它窄，侧边栏换成抽屉。 */
const NARROW = '(max-width: 767px)'

/** 窄屏抽屉的宽：老组件库 SIDEBAR_WIDTH_MOBILE 18rem。 */
const DRAWER_WIDTH = 288

/** 展开收起的线条箭头，收着朝右、展开朝下；展开着时平时藏起来，指着或键盘停在这一行才出来。 */
const arrow = <span className={`${F}__arrow-box`}>{iconNode(<ChevronRight />, `${F}__arrow`)}</span>

/** 一列行：指着的、选中的底色各一块，换行时滑过去。 */
function Menu({ children, ...props }: ComponentProps<'ul'>) {
  const glide = useGlide({ cls: `${F}__glide`, tag: 'li' })
  return (
    <ul {...props} ref={glide.ref}>
      {glide.layer}
      {children}
    </ul>
  )
}

/** 底部的一行按钮：图标、名字，dot 是行尾的红点；带菜单的点开菜单。 */
function ActionRow({ action }: { action: Exclude<ShellAction, 'divider'> }) {
  const button = (
    <button type="button" className={`${F}__action`} aria-label={action.label} onClick={action.onClick} data-glide="">
      {iconNode(action.icon, `${F}__item-icon`)}
      <span className={`${F}__label`}>{action.label}</span>
      {action.dot && <span className={`${F}__action-dot`} />}
    </button>
  )
  return action.menu ? (
    <Dropdown menu={action.menu} trigger="click" placement="topLeft">
      {button}
    </Dropdown>
  ) : (
    button
  )
}

/** 账号行：头像、名字，有菜单时行尾一个上下箭头，点了往上弹出菜单。 */
function AccountRow({ account }: { account: ShellAccount }) {
  const name = typeof account.name === 'string' ? account.name : undefined
  const content = (
    <>
      <span className={`${F}__avatar`}>
        <Avatar size={20} src={account.avatar}>
          {name?.slice(0, 1)}
        </Avatar>
      </span>
      <span className={`${F}__account-name`}>{account.name}</span>
    </>
  )
  if (!account.menu) return <div className={`${F}__account`}>{content}</div>
  return (
    <Dropdown menu={account.menu} trigger="click" placement="topLeft">
      <button type="button" className={`${F}__account`} aria-label={name}>
        {content}
        <span className={`${F}__arrow-box`}>{iconNode(<ChevronsUpDown />, `${F}__account-arrow`)}</span>
      </button>
    </Dropdown>
  )
}

export function FluidShell({ layout, tree, brand, search, actions, account, children, className, style }: ShellViewProps) {
  const { collapsed } = tree
  const variant = VARIANT[layout as keyof typeof VARIANT] ?? 'floating'
  const buttons = actions?.filter((a) => a !== 'divider') ?? []

  // 窄屏：侧边栏只在抽屉里，抽屉开着没有另记，窗口变宽就关掉
  const narrow = useMediaQuery(NARROW)
  const [drawer, setDrawer] = useState(false)
  if (drawer && !narrow) setDrawer(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  // 不管怎么关的，焦点都回到打开它的那个按钮（用鼠标点开时按钮不一定拿着焦点，抽屉自己还不回去）
  const closeDrawer = useCallback(() => {
    setDrawer(false)
    toggleRef.current?.focus()
  }, [])
  // 抽屉里选了一项（点、回车）就收回去
  const rowProps = tree.row
  const row = useCallback((node: NavNode) => {
    const props = rowProps(node)
    if (!narrow || node.hasKids) return props
    return {
      ...props,
      onClick: () => {
        props.onClick()
        closeDrawer()
      },
    }
  }, [rowProps, narrow, closeDrawer])

  // 连着的一级项并成一段，有下级的一级项各自一组
  const sections = useMemo(() => {
    const sections: NavNode[][] = []
    for (const node of tree.nodes) {
      const last = sections.at(-1)
      if (last && !node.hasKids && !last[0].hasKids) last.push(node)
      else sections.push([node])
    }
    return sections
  }, [tree.nodes])

  const renderItem = useMemo(() => renderNavRows((node, render) => {
    const { item, level, hasKids, open } = node
    const sub = level > 2
    const className = cx(`${F}__item`, sub && `${F}__item--sub`, node.lit && `${F}__item--selected`)
    const glide = node.lit ? 'selected' : ''
    // 子项不带图标；别的行没给图标也留出图标那一格，字和兄弟对齐
    const content = (
      <>
        {!sub && (item.icon != null ? iconNode(item.icon, `${F}__item-icon`) : <span className={`${F}__item-icon`} />)}
        <span className={`${F}__label`}>{item.label}</span>
        {hasKids && arrow}
      </>
    )
    if (!hasKids)
      return (
        <li key={item.key} {...row(node)} className={className} data-glide={glide}>
          {content}
        </li>
      )
    return (
      <li key={item.key} role="none">
        <div {...row(node)} className={className} data-glide={glide}>
          {content}
        </div>
        {open && (
          <ul role="group" className={`${F}__sub`}>
            {node.kids.map(render)}
          </ul>
        )}
      </li>
    )
  }), [row])

  const renderGroup = useMemo(() => renderNavRows(first => (
    <div key={first.item.key} className={`${F}__group`} role="none">
      <div {...row(first)} className={`${F}__group-label`}>
        <span className={`${F}__label`}>{first.item.label}</span>
        {arrow}
      </div>
      {first.open && (
        <Menu role="group" className={`${F}__menu`}>
          {first.kids.map(renderItem)}
        </Menu>
      )}
    </div>
  )), [row, renderItem])

  const renderSection = (nodes: NavNode[]) => {
    const [first] = nodes
    if (first.hasKids) return renderGroup(first)
    return (
      <div key={first.item.key} className={`${F}__group`} role="none">
        <Menu className={`${F}__menu`} role="none">
          {nodes.map(renderItem)}
        </Menu>
      </div>
    )
  }

  // 侧边栏的四块，宽屏排在侧边栏里，窄屏放进抽屉
  const brandContent = (
    <>
      {brand.logo != null && <span className={`${F}__logo`}>{brand.logo}</span>}
      {brand.name != null && <span className={`${F}__name`}>{brand.name}</span>}
    </>
  )
  const brandRow = brand.href ? (
    <a className={`${F}__brand`} href={brand.href}>
      {brandContent}
    </a>
  ) : (
    <div className={`${F}__brand`}>{brandContent}</div>
  )
  const searchBox = search && <Input {...search} prefix={<SearchIcon />} allowClear className={cx(`${F}__search-box`, search.className)} />
  const navList = (
    <div ref={tree.scrollRef} className={`${F}__nav`} aria-label="导航" {...tree.tree}>
      {sections.map(renderSection)}
      {tree.empty && (
        <div className={`${F}__empty`} role="status">
          无搜索结果
        </div>
      )}
    </div>
  )
  const footer =
    account || buttons.length ? (
      <div className={`${F}__footer`}>
        {buttons.length ? (
          <Menu className={`${F}__menu`}>
            {buttons.map((a) => (
              <li key={a.key}>
                <ActionRow action={a} />
              </li>
            ))}
          </Menu>
        ) : null}
        {account && <AccountRow account={account} />}
      </div>
    ) : null

  // 窄屏点它是拉出抽屉
  const toggleLabel = collapsed || narrow ? '展开侧边栏' : '收起侧边栏'

  return (
    <div className={cx(F, `${F}--${variant}`, collapsed && `${F}--collapsed`, narrow && `${F}--narrow`, className)} style={style}>
      {narrow ? (
        // 抽屉的头部放品牌行，内容区放搜索框和导航，底栏放按钮行和账号行
        <Drawer open={drawer} onClose={closeDrawer} placement="left" size={DRAWER_WIDTH} mask title={brandRow} footer={footer} className={`${F}__drawer`}>
          <div className={`${F}__drawer-body`}>
            {searchBox}
            {navList}
          </div>
        </Drawer>
      ) : (
        <aside className={`${F}__sidebar`} aria-label="侧边栏" inert={collapsed}>
          <div className={`${F}__sidebar-inner`}>
            <div className={`${F}__header`}>
              {brandRow}
              {searchBox}
            </div>
            {navList}
            {footer}
          </div>
        </aside>
      )}
      <main className={`${F}__main`}>
        <Tooltip title={toggleLabel} placement="bottom">
          <button
            ref={toggleRef}
            type="button"
            className={`${F}__toggle`}
            aria-label={toggleLabel}
            onClick={() => (narrow ? setDrawer(true) : tree.setCollapsed(!collapsed))}
          >
            {iconNode(<PanelLeft />, `${F}__toggle-icon`)}
          </button>
        </Tooltip>
        {children}
      </main>
    </div>
  )
}

/** 主区顶上 48 高的一行（左边让出收起按钮，面包屑接标题、右边的按钮），和侧边栏的品牌行在一条中线上；下面是正文。 */
export const FluidPage = (props: ShellPageProps) => <CrumbPage cls={F} {...props} />
