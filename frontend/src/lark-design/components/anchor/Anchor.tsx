import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { useJoinedRef } from '../../refs'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'
import { Affix } from '../affix/Affix'

export interface AnchorItem {
  href: string
  title: ReactNode
  children?: AnchorItem[]
}

export interface AnchorProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onClick' | 'onChange'> {
  items?: AnchorItem[]
  getContainer?: () => HTMLElement | Window | null
  offsetTop?: number
  bounds?: number
  targetOffset?: number
  smooth?: boolean
  simple?: boolean
  affix?: boolean
  onClick?: (e: MouseEvent<HTMLAnchorElement>, link: { href: string; title: ReactNode }) => void
  onChange?: (activeHref: string) => void
  ref?: Ref<HTMLDivElement>
}

export interface AnchorLinkProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  href: string
  title: ReactNode
  children?: ReactNode
  ref?: Ref<HTMLDivElement>
}

type Ctx = {
  active: string
  register: (href: string) => () => void
  click: (e: MouseEvent<HTMLAnchorElement>, href: string, title: ReactNode) => void
}

const AnchorContext = createContext<Ctx | null>(null)

const SHELL_SCROLLERS =
  '.lark-shell-page__body, .lark-shell-page__canvas, .lark-shell-project__page-body, .lark-shell-site__main, .lark-shell-docs__page-body, .lark-shell-fluid__page-body, .lark-shell-suite__main, .lark-shell-topnav__main, .lark-shell-rail__main, .lark-shell-focus__main, .lark-scrollArea-y, .lark-scrollArea-both'

const docOf = (el: HTMLElement | null): Document | null => el?.ownerDocument ?? (typeof document !== 'undefined' ? document : null)

const winOf = (doc: Document | null): Window | null => {
  if (!doc) return typeof window !== 'undefined' ? window : null
  if (doc.defaultView) return doc.defaultView
  return typeof document !== 'undefined' && doc === document && typeof window !== 'undefined' ? window : null
}

const targetOf = (href: string, doc: Document | null) => {
  if (!doc) return null
  const hash = href.split('#')[1]
  if (!hash) return null
  try {
    return doc.getElementById(decodeURIComponent(hash))
  } catch {
    return doc.getElementById(hash)
  }
}

const isWindow = (c: HTMLElement | Window): c is Window => !('getBoundingClientRect' in c)
const topOf = (c: HTMLElement | Window) => (isWindow(c) ? 0 : c.getBoundingClientRect().top)
const scrollTopOf = (c: HTMLElement | Window) => (isWindow(c) ? c.scrollY : c.scrollTop)

function isScrollableY(el: HTMLElement): boolean {
  const win = winOf(el.ownerDocument)
  const cs = win?.getComputedStyle(el)
  const oy = (cs?.overflowY || cs?.overflow.split(/\s+/).at(-1) || el.style.overflowY || el.style.overflow.split(/\s+/).at(-1) || '').trim()
  if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return true
  if (oy === '' && el.matches(SHELL_SCROLLERS)) return true
  return false
}

function detectContainer(anchorRoot: HTMLElement | null, hrefs: readonly string[]): HTMLElement | Window | null {
  const doc = docOf(anchorRoot)
  let seed: HTMLElement | null = null
  for (const href of hrefs) {
    const found = targetOf(href, doc)
    if (found) {
      seed = found
      break
    }
  }
  const start = seed ?? anchorRoot
  const owner = start?.ownerDocument ?? doc
  for (let el = start?.parentElement ?? null; el && el !== owner?.body && el !== owner?.documentElement; el = el.parentElement) {
    if (isScrollableY(el)) return el
  }
  return winOf(owner)
}

export function Anchor({
  items,
  getContainer,
  offsetTop = 0,
  bounds = 5,
  targetOffset,
  smooth = true,
  simple = false,
  affix = false,
  onClick,
  onChange,
  className,
  style,
  children,
  ref,
  ...rest
}: AnchorProps) {
  const [active, setActive] = useState('')
  const links = useRef<string[]>([])
  const root = useRef<HTMLDivElement | null>(null)
  const [ink, setInk] = useState<{ top: number; height: number } | null>(null)
  const scrolling = useRef(false)
  const measureRaf = useRef(0)
  const stopWatch = useRef<(() => void) | null>(null)
  const latest = useRef({ getContainer, offsetTop, bounds, onChange, active })
  latest.current = { getContainer, offsetTop, bounds, onChange, active }

  const setRoot = useJoinedRef(root, ref)

  const resolveContainer = useCallback((): HTMLElement | Window | null => {
    const custom = latest.current.getContainer?.()
    if (custom) return custom
    return detectContainer(root.current, links.current)
  }, [])

  const activate = useCallback((href: string) => {
    if (href === latest.current.active) return
    latest.current.active = href
    setActive(href)
    latest.current.onChange?.(href)
  }, [])

  const compute = useCallback(() => {
    if (scrolling.current) return
    const { offsetTop, bounds } = latest.current
    const container = resolveContainer()
    if (!container) return
    const doc = docOf(root.current)
    const base = topOf(container)
    let best = ''
    let bestTop = -Infinity
    for (const href of links.current) {
      const el = targetOf(href, doc)
      if (!el) continue
      const top = el.getBoundingClientRect().top - base
      if (top <= offsetTop + bounds && top > bestTop) {
        best = href
        bestTop = top
      }
    }
    activate(best)
  }, [activate, resolveContainer])

  const scheduleCompute = useCallback(() => {
    if (scrolling.current || measureRaf.current) return
    measureRaf.current = requestAnimationFrame(() => {
      measureRaf.current = 0
      compute()
    })
  }, [compute])

  const clearScrollLock = useCallback(() => {
    stopWatch.current?.()
    stopWatch.current = null
    scrolling.current = false
  }, [])

  const watchScrollEnd = useCallback(
    (container: HTMLElement | Window) => {
      clearScrollLock()
      scrolling.current = true
      let watchRaf = 0
      let lastPos = scrollTopOf(container)
      let quietFrames = 0
      const finish = () => {
        if (watchRaf) cancelAnimationFrame(watchRaf)
        watchRaf = 0
        container.removeEventListener('scrollend', finish)
        if (stopWatch.current === finish) stopWatch.current = null
        scrolling.current = false
      }
      const step = () => {
        const pos = scrollTopOf(container)
        if (Math.abs(pos - lastPos) < 0.5) {
          if (++quietFrames >= 4) {
            finish()
            return
          }
        } else {
          lastPos = pos
          quietFrames = 0
        }
        watchRaf = requestAnimationFrame(step)
      }
      stopWatch.current = finish
      container.addEventListener('scrollend', finish, { passive: true })
      watchRaf = requestAnimationFrame(step)
    },
    [clearScrollLock],
  )

  const register = useCallback((href: string) => {
    links.current.push(href)
    let released = false
    return () => {
      if (released) return
      released = true
      const idx = links.current.indexOf(href)
      if (idx >= 0) links.current.splice(idx, 1)
    }
  }, [])

  useEffect(() => {
    const container = getContainer?.() ?? detectContainer(root.current, links.current)
    const win = winOf(docOf(root.current))
    compute()
    container?.addEventListener('scroll', scheduleCompute, { passive: true })
    win?.addEventListener('resize', scheduleCompute)
    return () => {
      container?.removeEventListener('scroll', scheduleCompute)
      win?.removeEventListener('resize', scheduleCompute)
      if (measureRaf.current) {
        cancelAnimationFrame(measureRaf.current)
        measureRaf.current = 0
      }
      clearScrollLock()
    }
  }, [getContainer, items, compute, scheduleCompute, clearScrollLock])

  const click = useCallback(
    (e: MouseEvent<HTMLAnchorElement>, href: string, title: ReactNode) => {
      onClick?.(e, { href, title })
      const el = targetOf(href, docOf(root.current))
      if (e.defaultPrevented || !el) return
      e.preventDefault()
      const container = resolveContainer()
      if (!container) return
      const top = scrollTopOf(container) + el.getBoundingClientRect().top - topOf(container) - (targetOffset ?? offsetTop)
      activate(href)
      watchScrollEnd(container)
      container.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
    },
    [activate, offsetTop, onClick, resolveContainer, smooth, targetOffset, watchScrollEnd],
  )

  useIsomorphicLayoutEffect(() => {
    const box = root.current
    const title = active && box ? box.querySelector<HTMLElement>('.lark-anchor-link__title--active') : null
    if (!box || !title) return setInk(null)
    const top = title.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    const { height } = boxSize(title)
    setInk((prev) => (prev && prev.top === top && prev.height === height ? prev : { top, height }))
  }, [active, items, children])

  const ctx = useMemo<Ctx>(() => ({ active, register, click }), [active, register, click])

  const body = (
    <div {...rest} ref={setRoot} className={cx('lark-anchor', simple && 'lark-anchor--simple', className)} style={style}>
      {!simple && ink && <div className="lark-anchor__ink" style={{ top: ink.top, height: ink.height }} />}
      <AnchorContext.Provider value={ctx}>{items ? renderItems(items) : children}</AnchorContext.Provider>
    </div>
  )
  return affix ? (
    <Affix offsetTop={offsetTop} target={getContainer ?? resolveContainer}>
      {body}
    </Affix>
  ) : (
    body
  )
}

const renderItems = (items: AnchorItem[]): ReactNode =>
  items.map((item) => (
    <AnchorLink key={item.href} href={item.href} title={item.title}>
      {item.children && renderItems(item.children)}
    </AnchorLink>
  ))

export function AnchorLink({ href, title, children, className, ref, ...rest }: AnchorLinkProps) {
  const ctx = useContext(AnchorContext)
  const register = ctx?.register
  useIsomorphicLayoutEffect(() => register?.(href), [register, href])
  const active = ctx?.active === href
  return (
    <div {...rest} ref={ref} className={cx('lark-anchor-link', className)}>
      <a
        href={href}
        title={typeof title === 'string' ? title : undefined}
        aria-current={active ? 'location' : undefined}
        className={cx('lark-anchor-link__title', active && 'lark-anchor-link__title--active')}
        onClick={(e) => ctx?.click(e, href, title)}
      >
        {title}
      </a>
      {children}
    </div>
  )
}
