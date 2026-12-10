import { createContext, use, useMemo, useState } from 'react'
import { cx } from '../../cx'
import { useMediaQuery, useReducedMotion } from '../../useMediaQuery'
import { AdminPage, AdminShell } from './admin'
import { DocsPage, DocsShell } from './docs'
import { FluidPage, FluidShell } from './fluid'
import { FocusPage, FocusShell } from './focus'
import { useShellNav } from './nav'
import { ProjectPage, ProjectShell } from './project'
import { RailPage, RailShell } from './rail'
import { SitePage, SiteShell } from './site'
import { SuitePage, SuiteShell } from './suite'
import { TopNavPage, TopNavShell } from './topnav'
import type { NavNode, ShellLayout, ShellNavItem, ShellPageProps, ShellProps } from './types'

export type {
  ShellAccount,
  ShellAction,
  ShellBrand,
  ShellLayout,
  ShellNavItem,
  ShellPageProps,
  ShellProps,
  ShellSearchProps,
  ShellTab,
  ShellViewProps,
} from './types'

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

const ShellContext = createContext<ShellLayout>('fluid-floating')

function visibleItems(nodes: NavNode[]): ShellNavItem[] {
  return nodes.map((node) => (node.hasKids ? { ...node.item, children: visibleItems(node.kids) } : node.item))
}

export function Shell(props: ShellProps) {
  const layout = props.layout ?? 'fluid-floating'
  const narrow = useMediaQuery('(max-width: 767px)')
  const still = useReducedMotion()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [prevSelected, setPrevSelected] = useState(props.selectedKey)
  if (props.selectedKey !== prevSelected) {
    setPrevSelected(props.selectedKey)
    if (drawerOpen && layout !== 'rail') setDrawerOpen(false)
  }
  if (drawerOpen && !narrow) setDrawerOpen(false)
  const onSelect = (key: string) => {
    props.onSelect?.(key)
    if (drawerOpen && layout !== 'rail') setDrawerOpen(false)
  }
  const tree = useShellNav({
    ...props,
    onSelect,
    rail: layout === 'admin' && !narrow,
    openTop: layout === 'project' || layout === 'docs' || layout === 'suite' || layout === 'focus' || layout.startsWith('fluid'),
  })
  const nav = useMemo(
    () => ((layout === 'topnav' || layout === 'rail') && props.navFilter?.trim() ? visibleItems(tree.nodes) : props.nav),
    [layout, props.navFilter, props.nav, tree.nodes],
  )
  const View = VIEWS[layout]
  return (
    <ShellContext value={layout}>
      <View
        {...props}
        className={cx(still && 'lark-shell-still', props.className)}
        layout={layout}
        nav={nav}
        tree={tree}
        narrow={narrow}
        drawerOpen={drawerOpen}
        setDrawerOpen={setDrawerOpen}
      />
    </ShellContext>
  )
}

export function ShellPage(props: ShellPageProps) {
  const Page = PAGES[use(ShellContext)]
  return <Page {...props} />
}
