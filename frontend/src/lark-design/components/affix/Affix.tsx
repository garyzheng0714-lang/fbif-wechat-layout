import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'

// 飞书样式表里只有一条 .ud__affix { position: fixed; z-index: 10 }，量过的后台页面里没找到实例。
// 结构照它参照的组件库：外面一层占位（没有类名，固定时写上原来的宽高，页面不跳），里面一层固定时才挂 ud__affix、写上位置和宽高。

export interface AffixProps {
  /** 离窗口（或 target）顶部多远时钉住。offsetTop、offsetBottom 都不给时按 0 钉在顶上。 */
  offsetTop?: number
  /** 离窗口（或 target）底部多远时钉住。 */
  offsetBottom?: number
  /** 跟着哪个能滚的容器算，默认整个窗口。 */
  target?: () => HTMLElement | Window | null
  /** 钉住、松开时调。 */
  onChange?: (affixed: boolean) => void
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

type Fixed = { top?: number; bottom?: number; left: number; width: number; height: number }

const edgesOf = (t: HTMLElement | Window) => {
  if (!('getBoundingClientRect' in t)) return { top: 0, bottom: window.innerHeight }
  const { top, bottom } = t.getBoundingClientRect()
  return { top, bottom }
}

/**
 * 固钉：内容滚到离顶（或离底）offsetTop（offsetBottom）时钉在那里，滚回来再放开。
 * 钉住时原来的位置留着一样大的空，下面的内容不跳上来。
 */
export function Affix({ offsetTop, offsetBottom, target, onChange, className, style, children }: AffixProps) {
  const holder = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [fixed, setFixed] = useState<Fixed | null>(null)
  const latest = useRef({ offsetTop, offsetBottom, target, onChange, affixed: false })
  latest.current = { ...latest.current, offsetTop, offsetBottom, target, onChange }

  const update = useCallback(() => {
    const el = holder.current
    const content = inner.current
    if (!el || !content) return
    const { offsetTop, offsetBottom, target, onChange } = latest.current
    const scroller = target?.() ?? window
    const area = edgesOf(scroller)
    const box = el.getBoundingClientRect()
    // 宽量占位那层（块级，一直是容器那么宽），高量内容那层（钉住前后一样高）
    const { width } = boxSize(el)
    const { height } = boxSize(content)
    const top = offsetBottom === undefined && offsetTop === undefined ? 0 : offsetTop
    let next: Fixed | null = null
    if (top !== undefined && box.top - area.top < top) next = { top: area.top + top, left: box.left, width, height }
    else if (offsetBottom !== undefined && area.bottom - box.top - height < offsetBottom)
      next = { bottom: window.innerHeight - area.bottom + offsetBottom, left: box.left, width, height }
    setFixed((prev) =>
      prev === next || (prev && next && prev.top === next.top && prev.bottom === next.bottom && prev.left === next.left && prev.width === next.width && prev.height === next.height)
        ? prev
        : next,
    )
    const affixed = next !== null
    if (affixed !== latest.current.affixed) {
      latest.current.affixed = affixed
      onChange?.(affixed)
    }
  }, [])

  useLayoutEffect(() => {
    update()
    // 在窗口上抓捕获阶段的滚动：哪一层滚都收得到。后台页面多半是页面外壳里那块内容区在滚，不是窗口本身；
    // 指定的容器、容器外面再套的滚动区也都算进来
    const listen = { capture: true, passive: true }
    window.addEventListener('scroll', update, listen)
    window.addEventListener('resize', update)
    const resize = new ResizeObserver(update)
    if (inner.current) resize.observe(inner.current)
    if (holder.current) resize.observe(holder.current)
    return () => {
      window.removeEventListener('scroll', update, listen)
      window.removeEventListener('resize', update)
      resize.disconnect()
    }
  }, [target, update])

  // offsetTop、offsetBottom 改了马上重算
  useLayoutEffect(update, [offsetTop, offsetBottom, update])

  return (
    <div ref={holder} style={fixed ? { width: fixed.width, height: fixed.height } : undefined}>
      <div
        ref={inner}
        className={cx(fixed && 'lark-affix', className)}
        style={fixed ? { top: fixed.top, bottom: fixed.bottom, left: fixed.left, width: fixed.width, ...style } : style}
      >
        {children}
      </div>
    </div>
  )
}
