import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

// 对话界面几个部件共用的：系统设了“减少动效”没有、主要靠触屏还是鼠标，以及新挂上的元素怎么放进场动效。
// 动效全用 CSS 过渡（项目样式表里不许自定义 @keyframes），起始样子挂一个类，下一帧拿掉，过渡就动起来。

const watch = (query: string) => (onChange: () => void) => {
  if (typeof matchMedia !== 'function') return () => {}
  const list = matchMedia(query)
  list.addEventListener('change', onChange)
  return () => list.removeEventListener('change', onChange)
}
const read = (query: string) => () => typeof matchMedia === 'function' && matchMedia(query).matches

const REDUCE = '(prefers-reduced-motion: reduce)'
const TOUCH = '(hover: none)'
const watchReduce = watch(REDUCE)
const readReduce = read(REDUCE)
const watchTouch = watch(TOUCH)
const readTouch = read(TOUCH)

/** 系统设了减少动效：进场、滑动、展开收起都直接到位（样式上挂 lark-chat-still）。 */
export const useReducedMotion = () => useSyncExternalStore(watchReduce, readReduce, () => false)

/** 主要靠触屏（没有鼠标悬停）：要悬停才露出来的东西一直露着。 */
export const useTouch = () => useSyncExternalStore(watchTouch, readTouch, () => false)

/**
 * 进场：animate 为真时，第一次渲染返回 true（挂起始样子的类），下一帧变 false（拿掉类，CSS 过渡动起来）。
 * 只看挂上那一刻的 animate，之后再变不管；为假（首屏就有的历史、减少动效）一开始就是最终样子。
 */
export function useEnter(animate: boolean) {
  const [from, setFrom] = useState(animate)
  useLayoutEffect(() => {
    if (!from) return
    const frame = requestAnimationFrame(() => {
      // 先逼浏览器把起始样子算出来，再拿掉类，过渡才会动（读位置不读尺寸，见 src/boxSize.ts）
      void document.body.getBoundingClientRect()
      setFrom(false)
    })
    return () => cancelAnimationFrame(frame)
    // 只在挂上时走一次
  }, [])
  return from
}
