import { useCallback, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from 'react'
import { useControlled } from '../../useControlled'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'
import { scrollIntoContainer, useListNav } from '../../useListNav'
import type { NavNode, NavOptions, ShellNav, ShellNavItem } from './types'

export type { NavNode, NavOptions, ShellNav }

const kids = (item: ShellNavItem) => item.children ?? []
const hit = (item: ShellNavItem, q: string) => [item.label, ...(item.keywords ?? [])].some((word) => word.toLowerCase().includes(q))
const sameChildren = (a: NavNode[], b: NavNode[]) => a.length === b.length && a.every((child, i) => child === b[i])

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

function showInBox(box: HTMLElement | null, el: HTMLElement | null | undefined) {
  if (!box || !el) return
  if (box.clientHeight > 0) {
    scrollIntoContainer(box, el)
    return
  }
  const outer = box.getBoundingClientRect()
  const rect = el.getBoundingClientRect()
  if (rect.top < outer.top) box.scrollTop -= outer.top - rect.top
  else if (rect.bottom > outer.bottom) box.scrollTop += rect.bottom - outer.bottom
}

export function useShellNav({
  nav,
  selectedKey,
  defaultSelectedKey,
  onSelect,
  navFilter,
  collapsed: collapsedProp,
  defaultCollapsed = false,
  onCollapsedChange,
  rail,
  openTop,
}: NavOptions): ShellNav {
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const notifySelect = useCallback((k: string | undefined) => {
    if (k !== undefined) onSelectRef.current?.(k)
  }, [])
  const [selected, setSelected] = useControlled<string | undefined>(selectedKey, defaultSelectedKey, notifySelect)
  const [collapsed, setCollapsed] = useControlled(collapsedProp, defaultCollapsed, onCollapsedChange)
  const railed = rail && collapsed
  const q = (navFilter ?? '').trim().toLowerCase()
  const parents = useMemo(() => indexParents(nav), [nav])
  const path = useMemo(() => pathTo(parents, selected), [parents, selected])
  const search = useMemo(() => searchNav(nav, q), [nav, q])

  const pathKey = path.slice(0, -1).join('\0')
  const topGroups = useMemo(() => (openTop ? nav.filter((i) => kids(i).length).map((i) => i.key) : []), [nav, openTop])
  const [own, setOwn] = useState(() => new Set([...path.slice(0, -1), ...topGroups]))
  const [knownTop, setKnownTop] = useState(() => new Set(topGroups))
  const [found, setFound] = useState(() => (q ? new Set([...own, ...search.groups]) : undefined))
  const [seen, setSeen] = useState({ selected, pathKey, q })
  const newTop = topGroups.filter((k) => !knownTop.has(k))
  if (seen.selected !== selected || seen.pathKey !== pathKey || seen.q !== q || newTop.length > 0) {
    if (seen.selected !== selected || seen.pathKey !== pathKey || seen.q !== q) setSeen({ selected, pathKey, q })
    if (newTop.length > 0) setKnownTop(new Set([...knownTop, ...newTop]))
    const up = seen.selected !== selected || seen.pathKey !== pathKey ? path.slice(0, -1) : []
    const toAdd = [...up, ...newTop]
    const nextOwn = toAdd.some((k) => !own.has(k)) ? new Set([...own, ...toAdd]) : own
    if (nextOwn !== own) setOwn(nextOwn)
    if (seen.q !== q) setFound(q ? new Set([...nextOwn, ...search.groups]) : undefined)
    else if (found && toAdd.some((k) => !found.has(k))) setFound(new Set([...found, ...toAdd]))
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
        const railNode = railed && (level === 1 || hasKids)
        const old = previous.current.get(item.key)
        const same =
          old &&
          old.item === item &&
          old.level === level &&
          old.parent === parent &&
          old.open === open &&
          old.rail === railNode &&
          old.hasKids === hasKids &&
          sameChildren(old.kids, children)
        const node = same ? old : { item, level, parent, hasKids, open, rail: railNode, lit: false, selected: false, tabStop: false, kids: children }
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
  useIsomorphicLayoutEffect(() => {
    previous.current = model.index
  }, [model])

  const { rows, keys } = model
  const listNav = useListNav({ items: model.items, orientation: 'vertical' })
  const [focused, setFocused] = useState<string>()
  const tabStop = [focused, litKey, rows[0]?.item.key].find((k) => k !== undefined && keys.has(k))

  const decorated = useRef(new WeakMap<NavNode, NavNode>())
  const nodes = useMemo(() => {
    const paths = new Set([litKey, selected, tabStop].flatMap((key) => pathTo(parents, key)))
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

  const els = useRef(new Map<string, HTMLElement>())
  const refs = useRef(new Map<string, (el: HTMLElement | null) => void>())
  const itemRef = listNav.ref
  const refFor = useCallback(
    (key: string) => {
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
    },
    [itemRef],
  )

  const [box, setBox] = useState<HTMLDivElement | null>(null)
  useIsomorphicLayoutEffect(() => {
    if (!box) return
    const show = () => showInBox(box, litKey === undefined ? undefined : els.current.get(litKey))
    show()
    let safety: ReturnType<typeof setTimeout> | undefined
    const clear = () => {
      if (safety !== undefined) clearTimeout(safety)
      safety = undefined
      box.removeEventListener('transitionrun', onRun)
      box.removeEventListener('transitionend', onEnd)
      box.removeEventListener('transitioncancel', clear)
    }
    const onEnd = () => {
      show()
      clear()
    }
    const onRun = () => {
      if (safety !== undefined) clearTimeout(safety)
      safety = setTimeout(clear, 600)
    }
    box.addEventListener('transitionrun', onRun)
    box.addEventListener('transitionend', onEnd)
    box.addEventListener('transitioncancel', clear)
    onRun()
    return clear
  }, [litKey, collapsed, box])

  const refocus = useRef<string>(undefined)
  useIsomorphicLayoutEffect(() => {
    const key = refocus.current
    refocus.current = undefined
    if (key !== undefined && !collapsed) listNav.focusKey(key)
  })

  const collapseRef = useRef<HTMLButtonElement>(null)
  const expandRef = useRef<HTMLButtonElement>(null)
  const handOver = useRef(false)
  useIsomorphicLayoutEffect(() => {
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
    if (box?.contains(document.activeElement)) refocus.current = node.item.key
    setGroup(node.item.key, true)
    setCollapsed(false)
  }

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
  useIsomorphicLayoutEffect(() => {
    actions.current = { box, activate }
  })
  const row = useCallback(
    (node: NavNode) => ({
      ref: refFor(node.item.key),
      role: 'treeitem' as const,
      'aria-level': node.level,
      'aria-expanded': node.hasKids && !node.rail ? node.open : undefined,
      'aria-selected': node.selected || undefined,
      tabIndex: node.tabStop ? 0 : -1,
      onFocus: (e: FocusEvent<HTMLElement>) => {
        setFocused(node.item.key)
        showInBox(actions.current.box, e.currentTarget)
      },
      onClick: () => actions.current.activate(node),
    }),
    [refFor],
  )

  return {
    nodes,
    selected,
    select: setSelected,
    collapsed,
    setCollapsed,
    empty: Boolean(q) && !rows.length && !railed,
    scrollRef: setBox,
    tree: { role: 'tree' as const, onKeyDown },
    row,
    collapseRef,
    expandRef,
    toggle,
  }
}
