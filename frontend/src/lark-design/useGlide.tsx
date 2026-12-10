import { useCallback, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import { boxSize } from './boxSize'

// 一列行共用两块会滑的底色，照老组件库 Fluid Functionalism 的做法（hooks/use-fluid-hover.ts、components/fluid-hover-highlight.tsx、
// sidebar-menu.tsx 里选中的底色，时长在 lib/springs.ts）：
//   指着的那块：亮的行换了就滑过去（spring.fast，0.08 秒）；没有亮的行就在原地淡掉，下次在新亮的那行淡入，不从老地方滑过来。
//     谁说了算有两种：
//       pointer  这里自己跟鼠标（老组件库式侧边栏）：鼠标到哪行亮哪行，行和行之间那 2 的缝里不灭、缝里点一下算点在亮着的那行，
//                移到这一列外面就灭；键盘走到哪行也亮在哪行。
//       marked   组件自己记着亮哪行（菜单、下拉选择：鼠标、键盘都改它），亮的那行带 data-glide="hover"，这里只管跟过去。
//   选中的那块：带 data-glide="selected" 的那行换了就滑过去（spring.moderate，0.16 秒）；行自己挪了（展开收起、宽度变了）直接到位不滑；
//     这一列没有了选中的行就原地淡掉，有了直接出现（选中的换到别的列时，那一列的直接出现，不从这列滑过去）。
// 系统设了减少动效：只淡入淡出，不滑。
//
// 用法：外层（ul、div）挂 ref，孩子里放 layer；能亮的行带 data-glide（值里写 hover、selected，空格隔开）。
// 两块底色垫在行下面（外层这里补上 isolation、没定位的补上 position: relative，底色 z-index -1），行不用动。
// 颜色、圆角给类名（cls，后面加 --hover、--selected）或者行内样式（look，照飞书生成的样式表不往里加类时用）。
// pointer 时指着的那行带 data-glide-hover，字色这些跟着它变，不用 :hover（缝里 :hover 会断一下）。

/** 缝里离亮着的那行多近还算它（老组件库 4）。 */
const HOLD = 4
/** spring.fast / spring.moderate 的时长，淡入淡出一律 0.08 秒。 */
export const GLIDE_MS = { hover: 80, selected: 160, fade: 80 }
/** 不回弹的弹簧（临界阻尼，按时长停稳）抽成 20 段折线；不认 linear() 的浏览器退回 ease-out。 */
const SPRING = 'linear(0, 0.079, 0.236, 0.403, 0.551, 0.671, 0.764, 0.833, 0.883, 0.919, 0.944, 0.962, 0.974, 0.983, 0.988, 0.992, 0.995, 0.997, 0.998, 0.998, 1)'

let curve: string | undefined
const ease = () => (curve ??= typeof CSS !== 'undefined' && CSS.supports?.('transition-timing-function', SPRING) ? SPRING : 'ease-out')
let reduce: MediaQueryList | undefined
const still = () => typeof matchMedia === 'function' && (reduce ??= matchMedia('(prefers-reduced-motion: reduce)')).matches

const LAYER: CSSProperties = { position: 'absolute', top: 0, left: 0, zIndex: -1, width: 0, height: 0, opacity: 0, pointerEvents: 'none' }

interface Box {
  x: number
  y: number
  w: number
  h: number
}
const same = (a: Box | null, b: Box | null) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)

/**
 * 行在外层里的位置（外层内边距的左上角起，算上外层滚过的）。弹层打开时整块在缩放，量到的屏幕上的数按外层排版的大小折回去，
 * 底色在缩放的那层里面，跟着一起缩。
 */
function boxOf(row: HTMLElement, host: HTMLElement): Box {
  const r = row.getBoundingClientRect()
  const h = host.getBoundingClientRect()
  const size = boxSize(host)
  const sx = size.width ? h.width / size.width : 1
  const sy = size.height ? h.height / size.height : 1
  return {
    x: (r.left - h.left) / (sx || 1) - host.clientLeft + host.scrollLeft,
    y: (r.top - h.top) / (sy || 1) - host.clientTop + host.scrollTop,
    w: r.width / (sx || 1),
    h: r.height / (sy || 1),
  }
}

/** 把一块底色放到 box：glide 滑过去；snap 直接到位（没显示的话淡入）；appear 直接到位直接显示；box 为空在原地淡掉。 */
function put(el: HTMLElement | null, box: Box | null, how: 'glide' | 'snap' | 'appear', ms: number) {
  if (!el) return
  const s = el.style
  const fade = `opacity ${GLIDE_MS.fade}ms linear`
  if (!box) {
    s.transition = fade
    s.opacity = '0'
    return
  }
  if (how === 'glide' && !still()) {
    const e = ease()
    s.transition = `transform ${ms}ms ${e}, width ${ms}ms ${e}, height ${ms}ms ${e}, ${fade}`
  } else s.transition = how === 'appear' ? 'none' : fade
  s.transform = `translate(${box.x}px, ${box.y}px)`
  s.width = `${box.w}px`
  s.height = `${box.h}px`
  s.opacity = '1'
}

const focusVisible = (el: Element) => {
  try {
    return el.matches(':focus-visible')
  } catch {
    return false
  }
}

export interface GlideOptions {
  /** 两块底色的类名前缀，加 --hover、--selected。 */
  cls?: string
  /** 两块底色额外的行内样式（颜色、圆角）。 */
  look?: { hover?: CSSProperties; selected?: CSSProperties }
  /** 底色用什么元素：外层是 ul 时用 li。 */
  tag?: 'li' | 'div' | 'span'
  /** 指着的那块谁说了算，见文件开头。 */
  hover?: 'pointer' | 'marked'
}

/** 飞书的下拉列表（菜单、下拉选择）：组件自己记着亮哪项，亮着的灰底和飞书项自己画的一样（填充色、圆角 4）。 */
export const LIST_GLIDE = { hover: 'marked', look: { hover: { backgroundColor: 'var(--lark-fill-hover)', borderRadius: 4 } } } as const satisfies GlideOptions

export function useGlide({ cls, look, tag = 'span', hover = 'pointer' }: GlideOptions = {}): { ref: (host: HTMLElement | null) => () => void; layer: ReactNode } {
  const hoverEl = useRef<HTMLElement>(null)
  const pickEl = useRef<HTMLElement>(null)
  const st = useRef({
    host: null as HTMLElement | null,
    lit: null as HTMLElement | null,
    litBox: null as Box | null,
    picked: null as HTMLElement | null,
    pickBox: null as Box | null,
    inside: false,
    keys: false,
    x: 0,
    y: 0,
  })
  const marked = hover === 'marked'

  /** 指着的那块换到 row（null 是灭掉）。 */
  const light = useCallback((row: HTMLElement | null) => {
    const s = st.current
    if (row === s.lit) return
    const was = s.lit
    if (!marked) {
      was?.removeAttribute('data-glide-hover')
      row?.setAttribute('data-glide-hover', '')
    }
    s.lit = row
    s.litBox = row && s.host ? boxOf(row, s.host) : null
    put(hoverEl.current, s.litBox, was ? 'glide' : 'snap', GLIDE_MS.hover)
  }, [marked])

  /** 量一遍：亮的、选中的换了就滑过去，行挪了就跟上。每次重画后、外层尺寸变了时调。 */
  const sync = useCallback(() => {
    const s = st.current
    const host = s.host
    if (!host) return
    if (marked) light(host.querySelector<HTMLElement>('[data-glide~="hover"]'))
    else if (s.lit && !host.contains(s.lit)) light(null)
    if (s.lit) {
      const box = boxOf(s.lit, host)
      if (!same(box, s.litBox)) put(hoverEl.current, (s.litBox = box), 'snap', 0)
    }
    const row = host.querySelector<HTMLElement>('[data-glide~="selected"]')
    const box = row && boxOf(row, host)
    if (row === s.picked && same(box, s.pickBox)) return
    const how = row !== s.picked ? (s.picked ? 'glide' : 'appear') : 'snap'
    s.picked = row
    s.pickBox = box
    put(pickEl.current, box, how, GLIDE_MS.selected)
  }, [light, marked])

  useLayoutEffect(sync)

  // 挂上时返回收尾；拿 null 调也收尾（套在别的 ref 里、不管返回值时用）
  const off = useRef<(() => void) | null>(null)
  const attach = useCallback((host: HTMLElement) => {
    const s = st.current
    s.host = host
    // 底色要按外层摆、垫在行下面
    host.style.isolation = 'isolate'
    if (/^(static)?$/.test(getComputedStyle(host).position)) host.style.position = 'relative'
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : undefined
    resize?.observe(host)
    sync()
    const done = () => {
      resize?.disconnect()
      s.lit?.removeAttribute('data-glide-hover')
      Object.assign(s, { host: null, lit: null, litBox: null, picked: null, pickBox: null, inside: false, keys: false })
    }
    if (marked) return done

    const rowOf = (target: EventTarget | null) => {
      const row = target instanceof Element ? target.closest<HTMLElement>('[data-glide]') : null
      return row && host.contains(row) && row.getAttribute('aria-disabled') !== 'true' ? row : null
    }
    // 行缝里：上下 HOLD 以内一边是亮着的那行、一边是别的行，亮着的不动
    const inSeam = () => {
      if (!s.lit) return false
      const up = rowOf(document.elementFromPoint(s.x, s.y - HOLD))
      const down = rowOf(document.elementFromPoint(s.x, s.y + HOLD))
      return (up === s.lit && !!down && down !== s.lit) || (down === s.lit && !!up && up !== s.lit)
    }
    const track = (target: EventTarget | null) => light(rowOf(target) ?? (inSeam() ? s.lit : null))
    // 鼠标不动、列表滚了：换成现在在鼠标底下的那行（和浏览器自己的 :hover 一样）
    const onScroll = () => track(document.elementFromPoint(s.x, s.y))
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      if (!s.inside) document.addEventListener('scroll', onScroll, { capture: true, passive: true })
      s.inside = true
      s.keys = false
      s.x = e.clientX
      s.y = e.clientY
      track(e.target)
    }
    const onLeave = () => {
      if (!s.inside) return
      s.inside = false
      document.removeEventListener('scroll', onScroll, { capture: true })
      if (!s.keys) light(null)
    }
    // 点在缝里算点在亮着的那行：亮着的就是点得到的
    const onClick = (e: MouseEvent) => {
      if (s.inside && s.lit && !rowOf(e.target)) s.lit.click()
    }
    const onFocusIn = (e: FocusEvent) => {
      const row = rowOf(e.target)
      if (!row || !focusVisible(row)) return
      s.keys = true
      light(row)
    }
    const onFocusOut = (e: FocusEvent) => {
      if (!s.keys || host.contains(e.relatedTarget as Node | null)) return
      s.keys = false
      if (!s.inside) light(null)
    }
    host.addEventListener('pointermove', onMove)
    host.addEventListener('pointerleave', onLeave)
    host.addEventListener('click', onClick)
    host.addEventListener('focusin', onFocusIn)
    host.addEventListener('focusout', onFocusOut)
    return () => {
      host.removeEventListener('pointermove', onMove)
      host.removeEventListener('pointerleave', onLeave)
      host.removeEventListener('click', onClick)
      host.removeEventListener('focusin', onFocusIn)
      host.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('scroll', onScroll, { capture: true })
      done()
    }
  }, [light, sync, marked])
  const ref = useCallback(
    (host: HTMLElement | null) => {
      off.current?.()
      off.current = host && attach(host)
      return () => {
        off.current?.()
        off.current = null
      }
    },
    [attach],
  )

  const Tag = tag
  const hoverStyle = useMemo(() => ({ ...LAYER, ...look?.hover }), [look?.hover])
  const pickStyle = useMemo(() => ({ ...LAYER, ...look?.selected }), [look?.selected])
  // 两块都垫在行下面；选中的在指着的上面：指着选中的那行时颜色不叠深（选中的底色要是不透明的）
  const layer = (
    <>
      <Tag ref={hoverEl as never} role="none" aria-hidden className={cls && `${cls} ${cls}--hover`} style={hoverStyle} />
      <Tag ref={pickEl as never} role="none" aria-hidden className={cls && `${cls} ${cls}--selected`} style={pickStyle} />
    </>
  )
  return { ref, layer }
}
