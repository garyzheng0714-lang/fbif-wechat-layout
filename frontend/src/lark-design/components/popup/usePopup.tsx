import {
  arrow as arrowMiddleware,
  autoUpdate,
  computePosition,
  flip,
  getOverflowAncestors,
  hide as hideMiddleware,
  offset,
  platform,
  shift,
  size as sizeMiddleware,
  type Placement,
} from '@floating-ui/dom'
import { boxSize } from '../../boxSize'
import { closeLayer, isTopLayer, openLayer } from '../../layers'
import {
  cloneElement,
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type Ref,
  type SyntheticEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useTransition, type TransitionPhase } from '../../useTransition'
import { useMountPoint } from '../portal/Portal'

// 文字提示、气泡卡片、下拉菜单、下拉选择共用的“贴着触发元素弹出”：
// 定位（@floating-ui/dom）、悬停 / 点击 / 聚焦打开、点外面和按退出键关上、关上时焦点还给触发元素、进出场动画、
// 关上后留在页面上挂 -hidden、挂在哪（body 末尾、指定的容器、紧跟触发元素），都在这一个文件里。
// 各组件只调 usePopup，拿到 render(触发元素, 弹出来的内容) 就够了。

/** 往哪边弹，飞书的叫法。带 Center 的是下拉菜单那套叫法，和不带的一样居中。 */
export type PopupPlacement =
  | 'top'
  | 'topLeft'
  | 'topRight'
  | 'topCenter'
  | 'bottom'
  | 'bottomLeft'
  | 'bottomRight'
  | 'bottomCenter'
  | 'left'
  | 'leftTop'
  | 'leftBottom'
  | 'right'
  | 'rightTop'
  | 'rightBottom'

/** 怎么打开：鼠标移上去、点一下、拿到焦点。 */
export type PopupTrigger = 'hover' | 'click' | 'focus'

/** 几个弹出组件对外共有的开关。 */
export interface PopupControl {
  /** 怎么打开，可以给几种。 */
  trigger?: PopupTrigger | PopupTrigger[]
  /** 往哪边弹。放不下时自动翻到对面。 */
  placement?: PopupPlacement
  /** 开没开。不写就自己管。 */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** 不让打开。 */
  disabled?: boolean
  /** 弹出来的东西紧跟在触发元素后面渲染（同一个父元素里），不挂到页面最外层。外面有裁切（overflow）的地方别用。 */
  inline?: boolean
  /** 挂到哪个元素末尾，默认 body（飞书成员页的“更多”菜单挂在列表容器里）。容器能滚、带定位都行，位置照样贴着触发元素。inline 时不管它。 */
  container?: HTMLElement
}

interface PopupOptions extends PopupControl {
  /** 弹出层最外层的类名，比如 lark-tooltip；-placement-xxx、-hidden、-open 都从它派生。 */
  prefix: string
  /** 进出场动画用飞书样式表里哪一套。 */
  motion: 'ud-tooltip-zoom' | 'ud-slide-up'
  /** 弹出层盒子边缘到触发元素的距离（有小箭头时连箭头一起算）。 */
  gap: number
  /** 带小箭头。 */
  arrow?: boolean
  /** 弹出层最小宽度跟触发元素一样宽（下拉选择）。 */
  matchWidth?: boolean
  /** 打开时挂在触发元素上的类名，默认 `${prefix}-open`；false 不挂。 */
  openClass?: string | false
  /** 关上（退场动画走完）后从页面上拿掉，不留着挂 -hidden；每次打开里面都是新挂上的。true 让日历在退场途中再开也重置；'after-exit' 保留正在退场的内容直到动画结束。 */
  unmountOnExit?: boolean | 'after-exit'
  /** 按退出键关上，默认关。飞书的日期范围选择按退出键关不掉，它传 false。 */
  closeOnEscape?: boolean
}

export interface Popup {
  open: boolean
  setOpen: (open: boolean) => void
  /** 这个元素在触发元素或弹出层里面。焦点在两者之间挪动（比如从输入框按 Tab 进弹出层）不算离开，失焦时拿它判断。 */
  contains: (node: EventTarget | null) => boolean
  /** 渲染触发元素和弹出层。触发元素要能接 ref 和事件（我们的组件、普通标签、iconNode 包的图标都行）；root 是弹出层最外层上另加的属性。 */
  render: (trigger: ReactElement, content: ReactNode, root?: HTMLAttributes<HTMLDivElement>) => ReactNode
}

// 飞书样式表里两套动画都是 0.2s
const MOTION_MS = { appear: 200, enter: 200, exit: 200 }
// 鼠标移上去、移开后等多久再开关（推测：飞书没写在样式表里，取常见的 0.1 秒）
const HOVER_DELAY = 100
// 贴着窗口边时留的空隙、小箭头离弹出层圆角的最小距离（推测）
const EDGE_PADDING = 8
const ARROW_PADDING = 8
// 小箭头的大小：飞书量到的是朝下的 16x8；朝左右的转过来
const ARROW_LONG = 16
const ARROW_SHORT = 8
// 小箭头的形状：飞书的图没照搬，自己画的带圆尖三角。按箭头所在的那条边分
const ARROW_PATH = {
  bottom: 'M0 0L6.5 6.5Q8 8 9.5 6.5L16 0',
  top: 'M0 8L6.5 1.5Q8 0 9.5 1.5L16 8',
  right: 'M0 0L6.5 6.5Q8 8 6.5 9.5L0 16',
  left: 'M8 0L1.5 6.5Q0 8 1.5 9.5L8 16',
} as const

type Side = 'top' | 'bottom' | 'left' | 'right'
const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' }

// 定位时弹出层的宽高用我们自己量的（见 boxSize），不用定位库默认读的 offsetWidth / offsetHeight
const measured = { ...platform, getDimensions: boxSize }

function toFloating(p: PopupPlacement): Placement {
  const [, side, align] = /^(top|bottom|left|right)(Left|Right|Top|Bottom|Center)?$/.exec(p)!
  if (!align || align === 'Center') return side as Placement
  return `${side}-${align === 'Left' || align === 'Top' ? 'start' : 'end'}` as Placement
}

function fromFloating(p: Placement, center: boolean): PopupPlacement {
  const [side, align] = p.split('-') as [Side, 'start' | 'end' | undefined]
  const vertical = side === 'top' || side === 'bottom'
  if (!align) return (center && vertical ? `${side}Center` : side) as PopupPlacement
  return `${side}${align === 'start' ? (vertical ? 'Left' : 'Top') : vertical ? 'Right' : 'Bottom'}` as PopupPlacement
}

// 动画走到哪一步挂哪些类，和飞书（rc-motion）一样：动画途中带着动画名本身，走完什么都不挂
function motionClass(motion: string, phase: TransitionPhase) {
  switch (phase) {
    case 'appear':
    case 'enter':
      return `${motion} ${motion}-${phase}`
    case 'appear-active':
    case 'enter-active': {
      const kind = phase.slice(0, -'-active'.length)
      return `${motion} ${motion}-${kind} ${motion}-${phase}`
    }
    case 'exit':
      return `${motion} ${motion}-leave`
    case 'exit-active':
      return `${motion} ${motion}-leave ${motion}-leave-active`
    default:
      return undefined
  }
}

/** 把元素交给一个 ref；回调 ref 返回了清理函数（React 19 的写法）就把它交回来。 */
function assignRef<T>(ref: Ref<T> | undefined, value: T | null): (() => void) | undefined {
  if (typeof ref === 'function') {
    const cleanup = ref(value)
    return typeof cleanup === 'function' ? cleanup : undefined
  }
  if (ref) (ref as { current: T | null }).current = value
  return undefined
}

function chain<E>(a: ((e: E) => void) | undefined, b: (e: E) => void) {
  return (e: E) => {
    a?.(e)
    b(e)
  }
}

interface Position {
  x: number
  y: number
  placement: Placement
  /** 小箭头中心离弹出层左边（或上边）多远 */
  arrow?: number
  width: number
  /** 弹出层所在这一侧到窗口边的最大可用宽高（放不下时让列表自己滚动，绝不挪上去盖住触发元素）。 */
  maxWidth?: number
  maxHeight?: number
  /** 触发元素已完全滚出外层滚动容器可视区（例如滚到顶栏后面）时藏起弹层，避免浮在顶栏上。 */
  hidden?: boolean
}

type TriggerProps = {
  ref?: Ref<HTMLElement>
  className?: string
  onClick?: (e: SyntheticEvent) => void
  onMouseEnter?: (e: SyntheticEvent) => void
  onMouseLeave?: (e: SyntheticEvent) => void
  onFocus?: (e: SyntheticEvent) => void
  onBlur?: (e: SyntheticEvent) => void
  onPointerDown?: (e: SyntheticEvent) => void
}

/**
 * 贴着触发元素弹出一层。返回开关和 render：
 * render(触发元素, 内容) 把触发元素原样放回去（挂上 ref、开关事件、打开时的类名），内容包进弹出层最外层，
 * 默认挂到 body（或 container）末尾的两层空 div 里（飞书也是），inline 时紧跟在触发元素后面。
 * 第一次渲染在服务端和浏览器里一样（水合对得上）：不带 inline 的只有触发元素，挂上页面之后才把弹出层挂出去；
 * 带 inline 的按打开后的样子原地渲染，位置等挂上页面量完再写上去。pnpm structure 比骨架走的就是这条路。
 */
export function usePopup(options: PopupOptions): Popup {
  const { prefix, motion, gap, arrow = false, matchWidth = false, inline = false, container, disabled = false, placement = 'bottomLeft', unmountOnExit = false, closeOnEscape = true } = options
  const hasTrigger = (trigger: PopupTrigger) => Array.isArray(options.trigger) ? options.trigger.includes(trigger) : options.trigger === trigger
  const openClass = options.openClass ?? `${prefix}-open`

  const [open, set] = useControlled(options.open, options.defaultOpen ?? false, options.onOpenChange)
  const shown = open && !disabled
  const latest = useRef({ open: shown, set })
  latest.current = { open: shown, set }
  const change = useCallback((next: boolean) => {
    if (next !== latest.current.open) latest.current.set(next)
  }, [])

  // 鼠标移进移出：等一会儿再开关，中途又移回来就取消
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const later = (next: boolean) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => change(next), HOVER_DELAY)
  }
  useEffect(() => () => clearTimeout(timer.current), [])

  const phase = useTransition(shown, MOTION_MS)
  const [retained, setRetained] = useState(false)
  if (!unmountOnExit && shown && !retained) setRetained(true)
  const visible = phase !== 'exited'
  const opened = visible || shown || (!unmountOnExit && retained)
  // 日历退场途中再开也要重置内容；提示和卡片接着未完成的动效继续用原来的内容。
  const [round, setRound] = useState(0)
  const [wasShown, setWasShown] = useState(shown)
  if (unmountOnExit === true && shown !== wasShown) {
    setWasShown(shown)
    if (shown) setRound(round + 1)
  }
  const holder = useMountPoint(opened && !inline, container)

  const anchor = useRef<HTMLElement | null>(null)
  // 关闭时只登记触发元素。打开后替换触发元素才需要重装定位监听。
  const [anchorVersion, setAnchorVersion] = useState(0)
  const [floating, setFloating] = useState<HTMLElement | null>(null)
  const [arrowEl, setArrowEl] = useState<HTMLElement | null>(null)
  const [pos, setPos] = useState<Position | null>(null)

  // 开着的时候跟着触发元素走：滚动、改大小、触发元素挪位置都重新算
  useLayoutEffect(() => {
    const reference = anchor.current
    if (!visible || !reference || !floating) return
    let alive = true
    let revision = 0
    let pending = false
    const update = () => {
      revision++
      if (pending) return
      pending = true
      queueMicrotask(() => {
        pending = false
        if (!alive) return
        const request = revision
        const bounds: { width?: number; height?: number } = {}
        // 放不下时先翻到空间更大的一侧（bestFit），只沿主轴让出窗口边（绝不 crossAxis 挪上去压住触发元素），
        // 再把这一侧的可用宽高通过 CSS 变量传给下拉列表自己出滚动条。
        const middleware = [
          offset(gap),
          flip({ padding: EDGE_PADDING, fallbackStrategy: 'bestFit' }),
          shift({ padding: EDGE_PADDING }),
          sizeMiddleware({
            padding: EDGE_PADDING,
            apply({ availableWidth, availableHeight, elements }) {
              if (!alive || request !== revision) return
              // 模拟页面没排版时窗口是 0，算出来 <= 0 就不管，让组件用自己的默认高度
              bounds.width = availableWidth > 0 ? Math.max(80, Math.floor(availableWidth)) : undefined
              bounds.height = availableHeight > 0 ? Math.max(72, Math.floor(availableHeight)) : undefined
              if (bounds.width !== undefined) elements.floating.style.setProperty('--lark-popup-max-width', `${bounds.width}px`)
              else elements.floating.style.removeProperty('--lark-popup-max-width')
              if (bounds.height !== undefined) elements.floating.style.setProperty('--lark-popup-max-height', `${bounds.height}px`)
              else elements.floating.style.removeProperty('--lark-popup-max-height')
            },
          }),
          ...(arrowEl ? [arrowMiddleware({ element: arrowEl, padding: ARROW_PADDING })] : []),
          hideMiddleware(),
        ]
        void computePosition(reference, floating, {
          placement: toFloating(placement), strategy: 'absolute', platform: measured, middleware,
        }).then(({ x, y, placement: actual, middlewareData }) => {
          if (!alive || request !== revision) return
          const a = middlewareData.arrow
          const vertical = actual.startsWith('top') || actual.startsWith('bottom')
          const refRect = reference.getBoundingClientRect()
          const hasLayout =
            (refRect.width > 0 || refRect.height > 0) &&
            (document.documentElement.clientHeight > 0 || document.documentElement.clientWidth > 0)
          const hidden = hasLayout && !!middlewareData.hide?.referenceHidden
          const next: Position = {
            x: Math.round(x),
            y: Math.round(y),
            placement: actual,
            arrow: a ? Math.round((vertical ? a.x ?? 0 : a.y ?? 0) + ARROW_LONG / 2) : undefined,
            width: matchWidth ? boxSize(reference).width : 0,
            maxWidth: bounds.width,
            maxHeight: bounds.height,
            hidden,
          }
          setPos((p) =>
            p &&
            p.x === next.x &&
            p.y === next.y &&
            p.placement === next.placement &&
            p.arrow === next.arrow &&
            p.width === next.width &&
            p.maxWidth === next.maxWidth &&
            p.maxHeight === next.maxHeight &&
            p.hidden === next.hidden
              ? p
              : next,
          )
        })
      })
    }
    const ancestors = new Set([...getOverflowAncestors(reference), ...getOverflowAncestors(floating)])
    for (const el of ancestors) {
      el.addEventListener('scroll', update, { passive: true })
      el.addEventListener('resize', update)
    }
    const stop = autoUpdate(reference, floating, update, { ancestorScroll: false, ancestorResize: false })
    return () => {
      alive = false
      for (const el of ancestors) {
        el.removeEventListener('scroll', update)
        el.removeEventListener('resize', update)
      }
      stop()
    }
  }, [visible, anchorVersion, floating, arrowEl, placement, gap, matchWidth])

  // 点在触发元素和弹出层（连同里面再弹出来的）以外的地方就关上；React 的事件会穿过 portal 冒泡，里面再弹出来的也算在里面
  const inside = useRef<Event | null>(null)
  const markInside = (e: SyntheticEvent) => {
    inside.current = e.nativeEvent
  }
  const panel = useRef(floating)
  panel.current = floating
  useEffect(() => {
    if (!shown) return
    // 排进浮层顺序；关上时焦点还在弹出层里（比如用键盘在菜单里选了一项、按了退出键）就还给触发元素
    const me = openLayer({ restore: anchor.current, panel: () => panel.current, takesFocus: false })
    const onDown = (e: PointerEvent) => {
      if (inside.current !== e) change(false)
    }
    // 抢在弹窗之前（捕获阶段）处理退出键，标记处理过，外面的弹窗就不跟着关；上面还盖着别的浮层时不管
    const onKey = (e: KeyboardEvent) => {
      if (!closeOnEscape || e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || !isTopLayer(me)) return
      e.preventDefault()
      change(false)
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey, true)
      closeLayer(me)
    }
  }, [shown, change, closeOnEscape])

  // 触发元素自己的 ref 也要照顾到：放在这里，合并的回调保持不变，React 不会每次渲染都重新挂一遍。
  // 合并的回调返回清理函数（React 19 的写法），卸下时 React 调它：触发元素的 ref 交过清理函数就调它，没交就照老规矩给它 null
  const childRef = useRef<Ref<HTMLElement> | undefined>(undefined)
  const triggerRef = useCallback((el: HTMLElement) => {
    anchor.current = el
    if (latest.current.open) setAnchorVersion(v => v + 1)
    const ref = childRef.current
    const cleanup = assignRef(ref, el)
    return () => {
      anchor.current = null
      if (latest.current.open) setAnchorVersion(v => v + 1)
      if (cleanup) cleanup()
      else assignRef(ref, null)
    }
  }, [])

  const render: Popup['render'] = (trigger, content, root = {}) => {
    const t = trigger as ReactElement<TriggerProps>
    const p = t.props
    childRef.current = p.ref
    const bound = cloneElement(t, {
      ref: triggerRef,
      className: cx(p.className, shown && openClass) || undefined,
      onPointerDown: shown ? chain(p.onPointerDown, markInside) : p.onPointerDown,
      ...(hasTrigger('hover') && !disabled
        ? { onMouseEnter: chain(p.onMouseEnter, () => later(true)), onMouseLeave: chain(p.onMouseLeave, () => later(false)) }
        : null),
      ...(hasTrigger('click') && !disabled ? { onClick: chain(p.onClick, () => change(!latest.current.open)) } : null),
      ...(hasTrigger('focus') && !disabled
        ? { onFocus: chain(p.onFocus, () => change(true)), onBlur: chain(p.onBlur, () => change(false)) }
        : null),
    })

    if (!opened) return bound

    const actual = pos?.placement ?? toFloating(placement)
    const side = actual.split('-')[0] as Side
    const vertical = side === 'top' || side === 'bottom'
    const arrowSide = OPPOSITE[side]
    const [w, h] = vertical ? [ARROW_LONG, ARROW_SHORT] : [ARROW_SHORT, ARROW_LONG]
    const center = pos?.arrow ?? 0

    // 位置、跟触发元素一样宽，都是挂上页面量完才有；量之前（连同服务端）不写，两边第一次渲染一样
    const style = {
      ...(matchWidth && pos ? { minWidth: pos.width } : null),
      ...(pos ? { left: pos.x, top: pos.y } : !inline ? { left: 0, top: 0 } : null),
      ...(pos?.maxWidth !== undefined ? { '--lark-popup-max-width': `${pos.maxWidth}px` } : null),
      ...(pos?.maxHeight !== undefined ? { '--lark-popup-max-height': `${pos.maxHeight}px` } : null),
      ...(pos?.hidden ? { visibility: 'hidden', pointerEvents: 'none' } : null),
      // 照飞书底下的 rc-trigger：没开着（退场途中、关上藏着）就不接鼠标，正在退场的这层不能替下面的东西接走点击
      ...(shown ? null : { pointerEvents: 'none' }),
      ...root.style,
    } as CSSProperties
    const box = (
      <div
        {...root}
        ref={setFloating}
        className={cx(
          prefix,
          root.className,
          `${prefix}-placement-${fromFloating(actual, /Center$/.test(placement))}`,
          phase === 'exited' && `${prefix}-hidden`,
          motionClass(motion, phase),
        )}
        style={style}
        onPointerDown={chain(root.onPointerDown, markInside)}
        onMouseEnter={hasTrigger('hover') ? chain(root.onMouseEnter, () => later(true)) : root.onMouseEnter}
        onMouseLeave={hasTrigger('hover') ? chain(root.onMouseLeave, () => later(false)) : root.onMouseLeave}
      >
        <Fragment key={round}>{content}</Fragment>
        {arrow && (
          <div
            ref={setArrowEl}
            className={`${prefix}__arrow ${prefix}__arrow-${arrowSide}`}
            style={{ ...(vertical ? { left: center } : { top: center }), width: w, height: h }}
          >
            <svg className={`${prefix}__arrow__streamline`} style={{ position: 'absolute', left: 0, top: 0 }} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
              <path className={`${prefix}__arrow__streamline__content`} d={ARROW_PATH[arrowSide]} />
            </svg>
          </div>
        )}
      </div>
    )

    if (inline) {
      return (
        <>
          {bound}
          {box}
        </>
      )
    }
    return (
      <>
        {bound}
        {holder && createPortal(<div>{box}</div>, holder)}
      </>
    )
  }

  const contains: Popup['contains'] = (node) =>
    node instanceof Node && [anchor.current, panel.current].some((el) => !!el?.contains(node))

  return { open: shown, setOpen: change, contains, render }
}
