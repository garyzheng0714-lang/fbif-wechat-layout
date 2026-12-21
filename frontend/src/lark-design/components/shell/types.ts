import type { CSSProperties, FocusEvent, KeyboardEvent, ReactNode, RefObject } from 'react'
import type { BreadcrumbItem } from '../breadcrumb/Breadcrumb'
import type { InputProps } from '../input/Input'
import type { MenuProps } from '../menu/Menu'
import type { TabItem } from '../tabs/Tabs'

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
  key: string
  label: string
  keywords?: string[]
  icon?: ReactNode
  color?: string
  children?: ShellNavItem[]
}

export interface ShellTab {
  key: string
  label: ReactNode
  icon?: ReactNode
  menu?: MenuProps
}

export type ShellAction =
  | {
      key: string
      icon: ReactNode
      label: string
      dot?: boolean
      pill?: ReactNode
      tooltip?: ReactNode
      tone?: 'default' | 'danger' | 'primary'
      disabled?: boolean
      loading?: boolean
      onClick?: () => void
      menu?: MenuProps
    }
  | 'divider'

export interface ShellAccount {
  name: ReactNode
  role?: ReactNode
  avatar?: string
  menu?: MenuProps
}

export interface ShellBrand {
  logo?: ReactNode
  name?: ReactNode
  href?: string
}

export type ShellSearchProps = Omit<InputProps, 'prefix' | 'size'>

export interface ShellProps {
  layout?: ShellLayout
  brand: ShellBrand
  tabs?: ShellTab[]
  activeTab?: string
  defaultActiveTab?: string
  onTabChange?: (key: string) => void
  search?: ShellSearchProps
  actions?: ShellAction[]
  account?: ShellAccount
  nav: ShellNavItem[]
  selectedKey?: string
  defaultSelectedKey?: string
  onSelect?: (key: string) => void
  navFilter?: string
  collapsed?: boolean
  defaultCollapsed?: boolean
  onCollapsedChange?: (collapsed: boolean) => void
  children?: ReactNode
  railTone?: 'dark' | 'light'
  sidebarHeader?: ReactNode
  sidebarFooter?: ReactNode
  headerExtra?: ReactNode
  headerCenter?: ReactNode
  onBack?: () => void
  backLabel?: ReactNode
  pageTitle?: ReactNode
  className?: string
  style?: CSSProperties
}

export interface ShellPageProps {
  breadcrumb?: BreadcrumbItem[]
  back?: { label?: ReactNode; onClick: () => void }
  title?: ReactNode
  description?: ReactNode
  extra?: ReactNode
  tabs?: TabItem[]
  activeTab?: string
  defaultActiveTab?: string
  onTabChange?: (key: string) => void
  surface?: 'card' | 'canvas'
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

export interface NavNode {
  item: ShellNavItem
  level: number
  parent?: string
  hasKids: boolean
  open: boolean
  lit: boolean
  selected: boolean
  tabStop: boolean
  rail: boolean
  kids: NavNode[]
}

export interface NavOptions
  extends Pick<
    ShellProps,
    'nav' | 'selectedKey' | 'defaultSelectedKey' | 'onSelect' | 'navFilter' | 'collapsed' | 'defaultCollapsed' | 'onCollapsedChange'
  > {
  rail: boolean
  openTop: boolean
}

export interface ShellNavRowProps {
  ref: (el: HTMLElement | null) => void
  role: 'treeitem'
  'aria-level': number
  'aria-expanded': boolean | undefined
  'aria-selected': true | undefined
  tabIndex: number
  onFocus: (e: FocusEvent<HTMLElement>) => void
  onClick: () => void
}

export interface ShellNav {
  nodes: NavNode[]
  selected: string | undefined
  select: (next: string | undefined) => void
  collapsed: boolean
  setCollapsed: (next: boolean) => void
  empty: boolean
  scrollRef: (box: HTMLDivElement | null) => void
  tree: { role: 'tree'; onKeyDown: (e: KeyboardEvent<HTMLElement>) => void }
  row: (node: NavNode) => ShellNavRowProps
  collapseRef: RefObject<HTMLButtonElement | null>
  expandRef: RefObject<HTMLButtonElement | null>
  toggle: (to: boolean) => void
}

export interface ShellViewProps extends ShellProps {
  tree: ShellNav
  narrow: boolean
  drawerOpen: boolean
  setDrawerOpen: (open: boolean) => void
}
