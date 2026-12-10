import { useCallback, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react'
import { useControlled } from '../../useControlled'
import { useListNav } from '../../useListNav'
import type { ShellNavItem, ShellProps } from './Shell'

// 各布局共用的导航逻辑，只写这一份：选中、搜索筛选、展开收起、键盘、滚到选中项、收起侧边栏。
// 各布局拿 nodes 照自己的结构排，每一行套上 row(node) 给的属性，外层套上 tree 给的属性，就有了这些行为。

/** 导航树上的一行，已经按搜索词筛过。 */
export interface NavNode {
  item: ShellNavItem
  level: number
  parent?: string
  hasKids: boolean
  /** 下级现在显示着（管理后台式收起成图标时一律不显示）。 */
  open: boolean
  /** 带选中的样子：选中的那项；管理后台式收起成图标时是它所在的一级。 */
  lit: boolean
  selected: boolean
  tabStop: boolean
  rail: boolean
  /** 筛过的下级，不管展没展开（管理后台式收起的组也把下级放在页面上，点开有展开动画）。 */
  kids: NavNode[]
}

export interface NavOptions extends Pick<ShellProps, 'nav' | 'selectedKey' | 'defaultSelectedKey' | 'onSelect' | 'navFilter' | 'collapsed' | 'defaultCollapsed' | 'onCollapsedChange'> {
  /** 收起侧边栏时导航收成一列一级图标（管理后台式）；不是的话收起就整个藏起来。 */
  rail: boolean
  /** 一开始就展开所有一级组（飞书项目、云文档的分组默认展开）；不是的话只展开选中项的上级。 */
  openTop: boolean
}

const kids = (item: ShellNavItem) => item.children ?? []
const hit = (item: ShellNavItem, q: string) => [item.label, ...(item.keywords ?? [])].some((word) => word.toLowerCase().includes(q))
const sameChildren = (a: NavNode[], b: NavNode[]) => a.length === b.length && a.every((child, i) => child === b[i])

/** 搜一次树，同时记住匹配的祖先。组名匹配时保留整组。 */
function searchNav(items: ShellNavItem[], query: string) {
  const matches = new Set<string>()
  const self = new Set<string>()
  const groups: string[] = []
  function visit(item: ShellNavItem) {
    const own = hit(item, query)
    if (own) self.add(item.key)
    let found = own
    for (const child of kids(item)) if (visit(child)) found = true
    if (found) matches.add(item.key)
    if (found && kids(item).length) groups.push(item.key)
    return found
  }
  if (query) items.forEach(visit)
  return { matches, self, groups }
}

function indexParents(nav: ShellNavItem[]) {
  const parents = new Map<string, string | undefined>()
  function visit(items: ShellNavItem[], parent?: string) {
    for (const item of items) {
      if (!parents.has(item.key)) parents.set(item.key, parent)
      if (item.children) visit(item.children, item.key)
    }
  }
  visit(nav)
  return parents
}

function pathTo(parents: Map<string, string | undefined>, key?: string) {
  const path: string[] = []
  if (key !== undefined && parents.has(key)) {
    while (key !== undefined) {
      path.push(key)
      key = parents.get(key)
    }
  }
  return path.reverse()
}

/** 各布局只负责画一项。不可变的行连同孩子均相同时，React 可直接复用整段。 */
export function renderNavRows(draw: (node: NavNode, render: (node: NavNode) => ReactNode) => ReactNode) {
  const cache = new WeakMap<NavNode, ReactNode>()
  function render(node: NavNode): ReactNode {
    if (cache.has(node)) return cache.get(node)
    const element = draw(node, render)
    cache.set(node, element)
    return element
  }
  return render
}

/** 把 el 滚进 box 的可见范围：已经看得见就不动，在上面就往上滚到刚好露出，在下面就往下滚到刚好露出。 */
function reveal(box: HTMLElement | null, el: Element | null | undefined) {
  if (!box || !el) return
  const outer = box.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  if (rect.top < outer.top) box.scrollTop -= outer.top - rect.top
  else if (rect.bottom > outer.bottom) box.scrollTop += rect.bottom - outer.bottom
}

export function useShellNav({ nav, selectedKey, defaultSelectedKey, onSelect, navFilter, collapsed: collapsedProp, defaultCollapsed = false, onCollapsedChange, rail, openTop }: NavOptions) {
  const [selected, setSelected] = useControlled<string | undefined>(selectedKey, defaultSelectedKey, (k) => k !== undefined && onSelect?.(k))
  const [collapsed, setCollapsed] = useControlled(collapsedProp, defaultCollapsed, onCollapsedChange)
  const railed = rail && collapsed
  const q = (navFilter ?? '').trim().toLowerCase()
  const parents = useMemo(() => indexParents(nav), [nav])
  const path = useMemo(() => pathTo(parents, selected), [parents, selected])
  const search = useMemo(() => searchNav(nav, q), [nav, q])

  // 展开着的组：用户自己点开的，加上选中项的各级上级（选中项一变就并进来，用户还能再收起）。
  // 搜索时另记一份：搜之前展开的加上搜索对上的组，搜索时点开收起只改这份；清空搜索就扔掉，回到搜之前的样子
  const [own, setOwn] = useState(() => new Set([...path.slice(0, -1), ...(openTop ? nav.filter((i) => kids(i).length).map((i) => i.key) : [])]))
  const [found, setFound] = useState(() => (q ? new Set([...own, ...search.groups]) : undefined))
  const [seen, setSeen] = useState({ selected, q })
  if (seen.selected !== selected || seen.q !== q) {
    setSeen({ selected, q })
    const up = seen.selected !== selected ? path.slice(0, -1) : []
    const nextOwn = up.some((k) => !own.has(k)) ? new Set([...own, ...up]) : own
    if (nextOwn !== own) setOwn(nextOwn)
    if (seen.q !== q) setFound(q ? new Set([...nextOwn, ...search.groups]) : undefined)
    else if (found && up.some((k) => !found.has(k))) setFound(new Set([...found, ...up]))
  }
  const openSet = found ?? own
  const setGroup = (key: string, to: boolean) => {
    if (openSet.has(key) === to) return
    const next = new Set(openSet)
    if (to) next.add(key)
    else next.delete(key)
    if (found) setFound(next)
    else setOwn(next)
  }

  // 收起成图标时只看得见一级，选中项所在的那个一级带选中底色
  const litKey = railed ? path[0] : selected
  const previous = useRef(new Map<string, NavNode>())
  const model = useMemo(() => {
    const index = new Map<string, NavNode>()
    function build(items: ShellNavItem[], level: number, parent: string | undefined, all: boolean): NavNode[] {
      const result: NavNode[] = []
      for (const item of items) {
        if (!all && !search.matches.has(item.key)) continue
        const hasKids = !!item.children?.length
        const open = hasKids && !railed && openSet.has(item.key)
        const children = hasKids ? build(kids(item), level + 1, item.key, all || search.self.has(item.key)) : []
        const rail = railed && (level === 1 || hasKids)
        const old = previous.current.get(item.key)
        const same = old && old.item === item && old.level === level && old.parent === parent &&
          old.open === open && old.rail === rail && old.hasKids === hasKids && sameChildren(old.kids, children)
        const node = same ? old : { item, level, parent, hasKids, open, rail, lit: false, selected: false, tabStop: false, kids: children }
        index.set(item.key, node)
        result.push(node)
      }
      return result
    }
    const nodes = build(nav, 1, undefined, !q)
    const rows: NavNode[] = []
    function visible(list: NavNode[]) {
      for (const node of list) {
        rows.push(node)
        if (node.open) visible(node.kids)
      }
    }
    visible(nodes)
    return { nodes, index, rows, items: rows.map(({ item }) => item), keys: new Set(rows.map(({ item }) => item.key)) }
  }, [nav, search, q, railed, openSet])
  useLayoutEffect(() => { previous.current = model.index }, [model])

  const { rows, keys } = model
  const listNav = useListNav({ items: model.items, orientation: 'vertical' })
  const [focused, setFocused] = useState<string>()
  const tabStop = [focused, litKey, rows[0]?.item.key].find(k => k !== undefined && keys.has(k))

  // 只有选中行和 Tab 停靠行所在的路径需要换标记。其余分组直接复用，连孩子都不遍历。
  const decorated = useRef(new WeakMap<NavNode, NavNode>())
  const nodes = useMemo(() => {
    const paths = new Set([litKey, selected, tabStop].flatMap(key => pathTo(parents, key)))
    function mark(node: NavNode): NavNode {
      const key = node.item.key
      if (!paths.has(key)) return node
      const lit = key === litKey
      const active = key === selected
      const tab = key === tabStop
      const children = node.kids.map(mark)
      if (!lit && !active && !tab && sameChildren(node.kids, children)) return node
      const old = decorated.current.get(node)
      if (old && old.lit === lit && old.selected === active && old.tabStop === tab && sameChildren(old.kids, children)) return old
      const marked = { ...node, lit, selected: active, tabStop: tab, kids: children }
      decorated.current.set(node, marked)
      return marked
    }
    return model.nodes.map(mark)
  }, [model, parents, selected, litKey, tabStop])

  // 每行的元素按 key 记下来：滚到选中项时要找它
  const els = useRef(new Map<string, HTMLElement>())
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>())
  const itemRef = listNav.ref
  const refFor = useCallback((key: string) => {
    let r = refs.current.get(key)
    if (!r) {
      const inner = itemRef(key)
      r = (el) => {
        inner(el)
        if (el) {
          els.current.set(key, el)
          refs.current.set(key, r!)
        } else {
          els.current.delete(key)
          refs.current.delete(key)
        }
      }
      refs.current.set(key, r)
    }
    return r
  }, [itemRef])

  // 选中项不在导航的可见范围里时（比如直接打开靠后的一页），首次显示、选中变了、侧边栏展开收起、导航换个地方重新挂上（老组件库式窄屏拉开抽屉）后把它就近滚进来。
  // 它所在的组刚展开、还在长高时，导航能滚的高度还没到，长完（transitionend）再对一次
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    if (!box) return
    const show = () => reveal(box, litKey === undefined ? undefined : els.current.get(litKey))
    show()
    box.addEventListener('transitionend', show)
    const done = setTimeout(() => box.removeEventListener('transitionend', show), 400)
    return () => {
      clearTimeout(done)
      box.removeEventListener('transitionend', show)
    }
  }, [litKey, collapsed, box])

  // 管理后台式收起时一级项外面套着文字提示，展开后拿掉，这一项会重新挂到页面上、焦点跟着丢掉：
  // 收起时在组上按回车（或点它）展开导航的，挂好后把焦点还给这一项
  const refocus = useRef<string>(undefined)
  useLayoutEffect(() => {
    const key = refocus.current
    refocus.current = undefined
    if (key !== undefined && !collapsed) listNav.focusKey(key)
  })

  // 收起、展开是两个按钮的布局：按的那个按钮会藏起来，焦点交给另一个
  const collapseRef = useRef<HTMLButtonElement>(null)
  const expandRef = useRef<HTMLButtonElement>(null)
  const handOver = useRef(false)
  useLayoutEffect(() => {
    if (!handOver.current) return
    handOver.current = false
    ;(collapsed ? expandRef : collapseRef).current?.focus()
  }, [collapsed])
  const toggle = (to: boolean) => {
    handOver.current = true
    setCollapsed(to)
  }

  const activate = (node: NavNode) => {
    if (!node.hasKids) return setSelected(node.item.key)
    if (!railed) return setGroup(node.item.key, !node.open)
    // 收起成图标时点一个组：把导航展开，并打开这个组
    if (box?.contains(document.activeElement)) refocus.current = node.item.key
    setGroup(node.item.key, true)
    setCollapsed(false)
  }

  // 方向键上下走、Home / End、回车空格交给 useListNav；左右键收起展开一组（右键在展开的组上进到第一个看得见的下级，左键在下级上回到上级）
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const row = focused !== undefined && keys.has(focused) ? model.index.get(focused) : undefined
    if (!railed && row && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      if (e.key === 'ArrowRight' && row.hasKids) {
        const child = row.kids[0]
        if (!row.open) setGroup(row.item.key, true)
        else if (child) listNav.focusKey(child.item.key)
      }
      if (e.key === 'ArrowLeft') {
        if (row.hasKids && row.open) setGroup(row.item.key, false)
        else if (row.parent) listNav.focusKey(row.parent)
      }
      return
    }
    listNav.onKeyDown(e)
  }

  const actions = useRef({ box, activate })
  useLayoutEffect(() => { actions.current = { box, activate } })
  const row = useCallback((node: NavNode) => ({
    ref: refFor(node.item.key),
    role: 'treeitem' as const,
    'aria-level': node.level,
    'aria-expanded': node.hasKids && !node.rail ? node.open : undefined,
    'aria-selected': node.selected || undefined,
    tabIndex: node.tabStop ? 0 : -1,
    onFocus: (e: FocusEvent<HTMLElement>) => {
      setFocused(node.item.key)
      reveal(actions.current.box, e.currentTarget)
    },
    onClick: () => actions.current.activate(node),
  }), [refFor])

  return {
    nodes,
    selected,
    select: setSelected,
    collapsed,
    setCollapsed,
    /** 有搜索词、一项都没对上（收起成图标时不算）。 */
    empty: Boolean(q) && !rows.length && !railed,
    /** 挂在导航能滚的那一层上。 */
    scrollRef: setBox,
    /** 挂在装着各行的外层上。 */
    tree: { role: 'tree' as const, onKeyDown },
    /** 挂在每一行上。 */
    row,
    /** 两个按钮的布局：收起按钮、展开按钮的 ref 和点击。 */
    collapseRef,
    expandRef,
    toggle,
  }
}

export type ShellNav = ReturnType<typeof useShellNav>
