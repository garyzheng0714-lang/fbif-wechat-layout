import { useCallback, useEffect, useRef } from 'react'
import { closeLayer, isTopLayer, openLayer, type Layer } from './layers'

// 页面滚动锁：开着几层就记几次，最后一层关掉才放开
let locks = 0
let saved: { overflow: string; paddingRight: string } | null = null

function lockScroll() {
  if (locks++ > 0) return
  const body = document.body
  saved = { overflow: body.style.overflow, paddingRight: body.style.paddingRight }
  // 滚动条藏起来后页面会变宽一条，右边补上同样宽的内边距，页面不跳。
  // 滚动条宽只能拿窗口宽减页面可用宽（clientWidth），没有别的量法，所以这里照旧读 clientWidth
  const bar = window.innerWidth - document.documentElement.clientWidth
  if (bar > 0) body.style.paddingRight = `${parseFloat(getComputedStyle(body).paddingRight) + bar}px`
  body.style.overflow = 'hidden'
}

function unlockScroll() {
  if (--locks > 0 || !saved) return
  document.body.style.overflow = saved.overflow
  document.body.style.paddingRight = saved.paddingRight
  saved = null
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

/** Tab 走到最后一个再往后跳回第一个，Shift+Tab 反过来；焦点在外面时拉回来。 */
function trap(e: KeyboardEvent, panel: HTMLElement) {
  const items = panel.querySelectorAll<HTMLElement>(FOCUSABLE)
  const visibleEdge = (fromStart: boolean) => {
    for (let i = fromStart ? 0 : items.length - 1; i >= 0 && i < items.length; i += fromStart ? 1 : -1) {
      if (items[i].getClientRects().length) return items[i]
    }
  }
  // 常见的“在中间继续按 Tab”只需要看前进方向的边界，不必量整张表单。
  const edge = visibleEdge(e.shiftKey)
  if (!edge) {
    e.preventDefault()
    panel.focus()
    return
  }
  const active = document.activeElement
  if (active === edge || !panel.contains(active) || (e.shiftKey && active === panel)) {
    e.preventDefault()
    visibleEdge(!e.shiftKey)?.focus()
  }
}

export interface OverlayOptions {
  /** 按 Tab 只在弹层里面转，不跑到后面的页面上。带遮罩、挡住整页的弹窗要。 */
  trapFocus?: boolean
}

/**
 * 盖在页面上的一层（弹窗、抽屉）共用的行为，open 为 true 时生效：
 * 按退出键关掉最上面那层（调 onClose）、锁住页面滚动、焦点进到弹层里、关上时焦点还给打开前的那个元素，可选把 Tab 圈在弹层里。
 * 几层叠着时按 src/layers.ts 那一份顺序：被盖着的层先关掉不抢焦点。
 * 返回一个 ref，挂在弹层里拿焦点的那个元素上（它要带 tabIndex={-1}）。
 */
export function useOverlay(open: boolean, onClose: (() => void) | undefined, { trapFocus = false }: OverlayOptions = {}) {
  const panel = useRef<HTMLElement | null>(null)
  const layer = useRef<Layer | null>(null)
  const latest = useRef({ open, onClose, trapFocus })
  latest.current = { open, onClose, trapFocus }
  // 原地渲染时面板先挂上，Portal 里可能后挂上。两边都到齐才交焦点。
  const focusPanel = useCallback(() => {
    const el = panel.current
    if (el && latest.current.open && layer.current && isTopLayer(layer.current) && !el.contains(document.activeElement)) {
      el.focus({ preventScroll: true })
    }
  }, [])
  const setPanel = useCallback((el: HTMLElement | null) => {
    // 整层直接卸载时 ref 先清空，稍后的收尾还要靠原面板找回被它打开的上层。
    if (!el && layer.current) return
    panel.current = el
    focusPanel()
  }, [focusPanel])

  useEffect(() => {
    if (!open) return
    const me = openLayer({
      restore: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      panel: () => panel.current,
      takesFocus: true,
    })
    layer.current = me
    lockScroll()
    focusPanel()
    const onKey = (e: KeyboardEvent) => {
      // 里面的下拉之类自己处理过的按键、输入法正在选字时不管（Safari 取消选字那一下不报正在选字，只报 229）
      if (!isTopLayer(me) || e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      const { onClose, trapFocus } = latest.current
      if (e.key === 'Escape' && onClose) {
        e.preventDefault()
        onClose()
      } else if (e.key === 'Tab' && trapFocus && panel.current) trap(e, panel.current)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      layer.current = null
      unlockScroll()
      closeLayer(me)
      if (!panel.current?.isConnected) panel.current = null
    }
  }, [open, focusPanel])

  return setPanel
}
