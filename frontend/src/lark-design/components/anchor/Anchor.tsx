import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { Affix } from '../affix/Affix'

// 结构照飞书样式表的选择器推（量过的后台页面里没找到实例）：
// div.ud__anchor(--simple) > div.ud__anchor__ink + div.ud__anchor-link > a.ud__anchor-link__title(--active) + 下一级 div.ud__anchor-link。
// 左边那条灰轨道是 .ud__anchor:before，蓝色那段（ink）跟着亮着的链接上下滑。

export interface AnchorItem {
  /** 跳到哪：#加上目标元素的 id。 */
  href: string
  title: ReactNode
  /** 下一级。 */
  children?: AnchorItem[]
}

export interface AnchorProps {
  /** 目录项，也可以不给它、直接在里面写 AnchorLink。 */
  items?: AnchorItem[]
  /** 在哪个能滚的容器里找目标、滚动，默认整个窗口。 */
  getContainer?: () => HTMLElement | Window | null
  /** 目标滚到离容器顶多远以内算到了它，也是点了以后滚到的位置，默认 0。 */
  offsetTop?: number
  /** 目标离那条线多近就算到了，默认 5。 */
  bounds?: number
  /** 点了以后滚到离顶多远，不给用 offsetTop。 */
  targetOffset?: number
  /** 平滑滚过去，默认是。 */
  smooth?: boolean
  /** 简约样子：没有左边那条轨道，只有亮着的链接变蓝。 */
  simple?: boolean
  /** 钉在页面上不跟着滚（用 Affix）。 */
  affix?: boolean
  /** 点了某个链接。 */
  onClick?: (e: MouseEvent<HTMLAnchorElement>, link: { href: string; title: ReactNode }) => void
  /** 亮着的链接换了。 */
  onChange?: (activeHref: string) => void
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

export interface AnchorLinkProps {
  href: string
  title: ReactNode
  /** 下一级 AnchorLink。 */
  children?: ReactNode
  className?: string
}

type Ctx = {
  active: string
  register: (href: string) => () => void
  click: (e: MouseEvent<HTMLAnchorElement>, href: string, title: ReactNode) => void
}
const AnchorContext = createContext<Ctx | null>(null)

const targetOf = (href: string) => {
  const hash = href.split('#')[1]
  if (!hash) return null
  try {
    return document.getElementById(decodeURIComponent(hash))
  } catch {
    return document.getElementById(hash)
  }
}
const isWindow = (c: HTMLElement | Window): c is Window => !('getBoundingClientRect' in c)
const topOf = (c: HTMLElement | Window) => (isWindow(c) ? 0 : c.getBoundingClientRect().top)
const scrollTopOf = (c: HTMLElement | Window) => (isWindow(c) ? window.scrollY : c.scrollTop)

/**
 * 锚点目录：一列链接对着页面上的几段内容，滚到哪段哪个链接亮（左边蓝色那段滑过去），点链接平滑滚到那段。
 * 链接就是 a 标签，键盘 Tab 到上面按回车一样跳。
 */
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
}: AnchorProps) {
  const [active, setActive] = useState('')
  const links = useRef<string[]>([])
  const root = useRef<HTMLDivElement>(null)
  const [ink, setInk] = useState<{ top: number; height: number } | null>(null)
  // 点了链接正在滚过去时，不按滚动位置改亮着的那个（免得路过的几段一个个闪）
  const scrolling = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef({ getContainer, offsetTop, bounds, onChange, active })
  latest.current = { getContainer, offsetTop, bounds, onChange, active }

  const activate = useCallback((href: string) => {
    if (href === latest.current.active) return
    latest.current.active = href
    setActive(href)
    latest.current.onChange?.(href)
  }, [])

  const compute = useCallback(() => {
    if (scrolling.current) return
    const { getContainer, offsetTop, bounds } = latest.current
    const container = getContainer?.() ?? window
    const base = topOf(container)
    let best = ''
    let bestTop = -Infinity
    for (const href of links.current) {
      const el = targetOf(href)
      if (!el) continue
      const top = el.getBoundingClientRect().top - base
      if (top <= offsetTop + bounds && top > bestTop) {
        best = href
        bestTop = top
      }
    }
    activate(best)
  }, [activate])

  const register = useCallback(
    (href: string) => {
      links.current.push(href)
      return () => {
        links.current.splice(links.current.indexOf(href), 1)
      }
    },
    [],
  )

  const waitForScrollEnd = useCallback(() => {
    if (scrolling.current !== null) clearTimeout(scrolling.current)
    scrolling.current = setTimeout(() => { scrolling.current = null }, 150)
  }, [])

  useEffect(() => {
    const container = getContainer?.() ?? window
    const onScroll = () => scrolling.current === null ? compute() : waitForScrollEnd()
    compute()
    container.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', compute)
    return () => {
      container.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', compute)
      if (scrolling.current !== null) clearTimeout(scrolling.current)
      scrolling.current = null
    }
  }, [getContainer, compute, waitForScrollEnd])

  const click = useCallback(
    (e: MouseEvent<HTMLAnchorElement>, href: string, title: ReactNode) => {
      onClick?.(e, { href, title })
      const el = targetOf(href)
      if (e.defaultPrevented || !el) return
      e.preventDefault()
      const container = getContainer?.() ?? window
      const top = scrollTopOf(container) + el.getBoundingClientRect().top - topOf(container) - (targetOffset ?? offsetTop)
      activate(href)
      // 滚动停下来 150 毫秒后再交回给滚动位置判断；一直没有滚动事件（已经在那里）就 150 毫秒后交回
      waitForScrollEnd()
      container.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' })
    },
    [activate, getContainer, offsetTop, onClick, smooth, targetOffset, waitForScrollEnd],
  )

  // 蓝色那段：对着亮着的链接文字，量它在目录里的位置和高
  useLayoutEffect(() => {
    const box = root.current
    const title = active && box ? box.querySelector<HTMLElement>('.lark-anchor-link__title--active') : null
    if (!box || !title) return setInk(null)
    const top = title.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop
    const { height } = boxSize(title)
    setInk((prev) => (prev && prev.top === top && prev.height === height ? prev : { top, height }))
  }, [active, items, children])

  const ctx = useMemo<Ctx>(() => ({ active, register, click }), [active, register, click])

  const body = (
    <div ref={root} className={cx('lark-anchor', simple && 'lark-anchor--simple', className)} style={style}>
      {!simple && ink && <div className="lark-anchor__ink" style={{ top: ink.top, height: ink.height }} />}
      <AnchorContext.Provider value={ctx}>
        {items ? renderItems(items) : children}
      </AnchorContext.Provider>
    </div>
  )
  return affix ? <Affix offsetTop={offsetTop} target={getContainer}>{body}</Affix> : body
}

const renderItems = (items: AnchorItem[]): ReactNode =>
  items.map((item) => (
    <AnchorLink key={item.href} href={item.href} title={item.title}>
      {item.children && renderItems(item.children)}
    </AnchorLink>
  ))

/** 目录里的一项；里面再放 AnchorLink 就是下一级（往右缩 16）。只能放在 Anchor 里。 */
export function AnchorLink({ href, title, children, className }: AnchorLinkProps) {
  const ctx = useContext(AnchorContext)
  const register = ctx?.register
  useLayoutEffect(() => register?.(href), [register, href])
  const active = ctx?.active === href
  return (
    <div className={cx('lark-anchor-link', className)}>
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
