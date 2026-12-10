import { createContext, use, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useMediaQuery } from '../../useMediaQuery'
import type { BreadcrumbItem } from '../breadcrumb/Breadcrumb'
import type { InputProps } from '../input/Input'
import type { MenuProps } from '../menu/Menu'
import type { TabItem } from '../tabs/Tabs'
import { AdminPage, AdminShell } from './admin'
import { DocsPage, DocsShell } from './docs'
import { FluidPage, FluidShell } from './fluid'
import { FocusPage, FocusShell } from './focus'
import { useShellNav, type NavNode, type ShellNav } from './nav'
import { ProjectPage, ProjectShell } from './project'
import { RailPage, RailShell } from './rail'
import { SitePage, SiteShell } from './site'
import { SuitePage, SuiteShell } from './suite'
import { TopNavPage, TopNavShell } from './topnav'

// 整页外壳：默认采用「老组件库（浮起）」（fluid-floating，2026-12-10 用户定为默认布局框架），同时提供八种飞书业务拓扑外壳及另外两种侧栏外观，同一份导航数据可随时切换：
//   fluid-floating（默认） 老组件库浮起式：整页纯白底 + 左侧 240px 圆角浮起白卡片侧栏（8px 外距、12px 圆角、微投影与丝滑滑动高亮）+ 右侧全宽平铺内容区；窄于 768px 自动收为 288px 左侧遮罩抽屉。
//   admin   管理后台式：白底通栏顶栏 + 左侧可收起图标树导航 + 灰底画布（多层级综合后台）。
//   suite   双层导航套件式：顶栏横向大模块切换 + 左侧平坦二级菜单 + 侧栏顶部上下文切换器（人事/绩效/OKR/运营套件）。
//   topnav  纯顶栏全宽式：取消左侧栏，顶栏承载主导航、搜索与主新建按钮，下方全宽画布（招聘/宽表/门户/报表中心）。
//   rail    双侧栏工作台式：最左 64px 主图标轨（深/浅双色）+ 第二层可收起子导航 + 右侧工作区（服务台/项目空间/消息工单）。
//   focus   专注子页/任务式：无全局侧栏，顶栏仅返回按钮、标题、居中步骤/视图与右上动作；传 nav 时自动出页内设置目录（向导/对比审阅/设置中心）。
//   project 飞书项目式：通高白底彩标分组侧边栏 + 白底内容区。
//   site    多维表格站点式：简洁白底顶栏 + 左侧白底侧边栏 + 内容居中。
//   docs    云文档式：通高灰底树状侧边栏（选中蓝色）+ 白底正文。
//   fluid / fluid-plain：老组件库其余两种侧栏外观（浅灰内嵌 / 白底贴边）。

export type ShellLayout =
  | 'admin'
  | 'suite'
  | 'topnav'
  | 'rail'
  | 'focus'
  | 'project'
  | 'site'
  | 'docs'
  | 'fluid'
  | 'fluid-plain'
  | 'fluid-floating'

export interface ShellNavItem {
  /** 整个导航里不重复（有下级的也算）。 */
  key: string
  label: string
  /** 搜索时除了名字还认这些词（比如英文名），不分大小写。 */
  keywords?: string[]
  /** 图标。管理后台式只显示一级的（收起导航后只剩它）；飞书项目式一级项是图标、组里的项是 color 底色小方块里的白色图标；站点式、云文档式哪一级给了都显示；老组件库式分组标题和第三级不显示，其余行前面一个单色线条图标。 */
  icon?: ReactNode
  /** 只有飞书项目式用：组里的项图标小方块的底色，用色板变量，比如 'var(--lark-O400)'；不给是主色。 */
  color?: string
  /** 下级，最多三层。有下级的项点了是展开收起，没有下级的点了才是选中。飞书项目式、云文档式、老组件库式里有下级的一级项是一个分组。 */
  children?: ShellNavItem[]
}

/** 只有管理后台式的顶栏放页签。 */
export interface ShellTab {
  key: string
  label: ReactNode
  /** 名字前面 20 像素的图标。 */
  icon?: ReactNode
  /** 给了就带下拉小箭头，鼠标移上去弹出这个菜单。 */
  menu?: MenuProps
}

export type ShellAction =
  | {
      key: string
      icon: ReactNode
      /** 鼠标移上去的提示，也是读屏读的名字。 */
      label: string
      /** 右上角带红点。 */
      dot?: boolean
      onClick?: () => void
      /** 给了就是点开一个下拉菜单。 */
      menu?: MenuProps
    }
  /** 一根竖分隔线，只有管理后台式画（云文档式的底栏按钮之间自己隔开）。 */
  | 'divider'

export interface ShellAccount {
  /** 管理后台式、老组件库式显示在头像右边；别的布局只显示头像，名字是读屏读的和鼠标移上去的提示。 */
  name: ReactNode
  /** 名字下面的角色标签，只有管理后台式显示。 */
  role?: ReactNode
  /** 头像图片地址；不给就用名字的第一个字。 */
  avatar?: string
  menu?: MenuProps
}

export interface ShellProps {
  /** 布局，默认 fluid-floating（老组件库·浮起侧栏）。同一份数据换个值整页换样子，各布局的样子和数字见文件开头。 */
  layout?: ShellLayout
  /** 标志和名字，给了 href 整块是一个链接（一般回首页）。管理后台式、站点式在顶栏最左；飞书项目式、云文档式、老组件库式在侧边栏顶上。 */
  brand: { logo?: ReactNode; name?: ReactNode; href?: string }
  /** 顶栏上的页签，只有管理后台式有。 */
  tabs?: ShellTab[]
  activeTab?: string
  defaultActiveTab?: string
  onTabChange?: (key: string) => void
  /**
   * 给了就放一个搜索框（库里的 Input，前面带放大镜、能清空），其余参数原样交给 Input；要它筛导航就把输入的字交给 navFilter。
   * 管理后台式在顶栏中间靠右；飞书项目式、云文档式、老组件库式在导航上面；站点式在侧边栏顶上那一行。
   */
  search?: Omit<InputProps, 'prefix' | 'size'>
  /** 图标按钮。管理后台式、站点式在顶栏右边；飞书项目式在底栏右边；云文档式在底栏平分一行；老组件库式在侧边栏底部，每个一行（图标、名字）。 */
  actions?: ShellAction[]
  /** 账号。管理后台式在顶栏最右；站点式在顶栏最右；飞书项目式在底栏左边；云文档式在侧边栏顶上最右；老组件库式在侧边栏最底下一行。 */
  account?: ShellAccount
  /** 导航，最多三层。 */
  nav: ShellNavItem[]
  /** 选中的导航项（没有下级的那种）。不写就自己记。 */
  selectedKey?: string
  defaultSelectedKey?: string
  onSelect?: (key: string) => void
  /** 只显示名字或 keywords 里带这些字的导航项（不分大小写，连同它们的上级；组名对上的，下级全显示），对上的组自动展开。 */
  navFilter?: string
  /** 收起导航：管理后台式收成只剩一级图标；别的布局侧边栏整个收起（宽 0），留一个展开按钮（老组件库式收起、展开是同一个按钮，一直在主区左上角；窗口窄于 768 时侧边栏换成抽屉，这个值不管抽屉）。不写就自己记。 */
  collapsed?: boolean
  defaultCollapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  /** 内容区，一般放 ShellPage。 */
  children?: ReactNode
  /** 仅 rail 布局：左侧主图标轨风格，默认 dark（服务台深色轨），可选 light（浅灰轨）。 */
  railTone?: 'dark' | 'light'
  /** 侧边栏顶部的自定义上下文切换区（如 suite 里的周期/届别选择器、rail/focus 里的空间切换）。 */
  sidebarHeader?: ReactNode
  /** 顶栏右侧主动作位（如 topnav 里的「+ 新建」、focus 里的「预览 / 发布」）。 */
  headerExtra?: ReactNode
  /** 顶栏中间居中区（仅 focus 布局，如横排步骤条或视图切换）。 */
  headerCenter?: ReactNode
  /** 仅 focus 布局：左上角返回回调。 */
  onBack?: () => void
  /** 仅 focus 布局：返回按钮文字，默认「返回」。 */
  backLabel?: ReactNode
  /** 仅 focus 布局：顶栏标题（默认回退到 brand.name）。 */
  pageTitle?: ReactNode
  className?: string
  style?: CSSProperties
}

/** 各布局拿到的：调用方给的数据，加上算好的导航。 */
export interface ShellViewProps extends ShellProps {
  tree: ShellNav
  narrow: boolean
  drawerOpen: boolean
  setDrawerOpen: (open: boolean) => void
}

const VIEWS = {
  admin: AdminShell,
  suite: SuiteShell,
  topnav: TopNavShell,
  rail: RailShell,
  focus: FocusShell,
  project: ProjectShell,
  site: SiteShell,
  docs: DocsShell,
  fluid: FluidShell,
  'fluid-plain': FluidShell,
  'fluid-floating': FluidShell,
}
const PAGES = {
  admin: AdminPage,
  suite: SuitePage,
  topnav: TopNavPage,
  rail: RailPage,
  focus: FocusPage,
  project: ProjectPage,
  site: SitePage,
  docs: DocsPage,
  fluid: FluidPage,
  'fluid-plain': FluidPage,
  'fluid-floating': FluidPage,
}

/** ShellPage 照外壳的布局排。 */
const ShellContext = createContext<ShellLayout>('fluid-floating')

function visibleItems(nodes: NavNode[]): ShellNavItem[] {
  return nodes.map(node => node.hasKids ? { ...node.item, children: visibleItems(node.kids) } : node.item)
}

/** 整页外壳。 */
export function Shell(props: ShellProps) {
  const layout = props.layout ?? 'fluid-floating'
  const narrow = useMediaQuery('(max-width: 767px)')
  const [drawerOpen, setDrawerOpen] = useState(false)
  if (drawerOpen && !narrow) setDrawerOpen(false)
  const onSelect = (key: string) => {
    props.onSelect?.(key)
    if (drawerOpen && layout !== 'rail') setDrawerOpen(false)
  }
  const tree = useShellNav({ ...props, onSelect, rail: layout === 'admin' && !narrow, openTop: layout === 'project' || layout === 'docs' || layout === 'suite' || layout === 'focus' || layout.startsWith('fluid') })
  const nav = useMemo(
    () => (layout === 'topnav' || layout === 'rail') && props.navFilter?.trim() ? visibleItems(tree.nodes) : props.nav,
    [layout, props.navFilter, props.nav, tree.nodes],
  )
  const View = VIEWS[layout]
  return (
    <ShellContext value={layout}>
      <View {...props} layout={layout} nav={nav} tree={tree} narrow={narrow} drawerOpen={drawerOpen} setDrawerOpen={setDrawerOpen} />
    </ShellContext>
  )
}

export interface ShellPageProps {
  /** 当前页的上几层，从最外层排到当前页。管理后台式在标题卡上面一行；飞书项目式、老组件库式在页头，后面接标题；站点式、云文档式不显示。 */
  breadcrumb?: BreadcrumbItem[]
  /** 标题前的返回箭头（用于列表下钻后的二级子页，如敏感操作保护、详情子页）。 */
  back?: { label?: ReactNode; onClick: () => void }
  /** 页名（可选：左侧导航已清晰标出当前页时可以不传，不再重复渲染标题头和底部横线）。 */
  title?: ReactNode
  /** 标题下面一行灰字。 */
  description?: ReactNode
  /** 标题右边，一般放按钮。 */
  extra?: ReactNode
  /** 挂在页头底部的页签栏（如管理员权限、企业信息、订单列表的顶置页签）。 */
  tabs?: TabItem[]
  activeTab?: string
  defaultActiveTab?: string
  onTabChange?: (key: string) => void
  /** 内容区底面：card（默认，单张白底卡片容器）或 canvas（灰底无缝画布，适合概览多卡墙与策略卡片列表直接平铺）。 */
  surface?: 'card' | 'canvas'
  /** 正文。 */
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

/** 外壳内容区里的一页，照外壳的布局排。 */
export function ShellPage(props: ShellPageProps) {
  const Page = PAGES[use(ShellContext)]
  return <Page {...props} />
}
