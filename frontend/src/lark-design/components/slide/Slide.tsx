import { cloneElement, type CSSProperties, type ReactElement } from 'react'
import { cx } from '../../cx'
import { transitionClass, useTransition, type TransitionTimeout } from '../../useTransition'
import { slideName, slideStyle, type SlideDirection } from './slideCss'

export type { SlideDirection }

export interface SlideProps {
  /** 显示还是收起。从 false 变 true 滑进来，从 true 变 false 滑出去，滑完从页面上拿掉。 */
  in: boolean
  direction?: SlideDirection
  /** 滑多远（像素），一般就是面板自己的宽或高。 */
  distance: number
  /** 出现、进场、退场各走多少毫秒，默认和飞书成员详情抽屉一样：300、300、200。 */
  timeout?: TransitionTimeout
  /** 滑出去走完了。 */
  onExited?: () => void
  /** 要滑的那一个元素，类名和进出场样式直接加在它身上（和飞书一样不另套一层）。 */
  children: ReactElement<{ className?: string; style?: CSSProperties }>
}

const DEFAULT_TIMEOUT: TransitionTimeout = { appear: 300, enter: 300, exit: 200 }

/**
 * 滑进滑出：给唯一的子元素挂上 lark-slide-<方向>-<距离>-<出现>-<进场>-<退场>-* 这一族类名，并用 CSSOM style 驱动过渡
 * （不往 <head> 注入 <style> 元素，严格 CSP style-src 'self' 下零违规）。收起并滑完后子元素从页面上拿掉。
 */
export function Slide({ in: show, direction = 'left', distance, timeout = DEFAULT_TIMEOUT, onExited, children }: SlideProps) {
  const family = { direction, distance, timeout }
  const name = slideName(family)
  const phase = useTransition(show, timeout, onExited)
  if (phase === 'exited') return null
  return cloneElement(children, {
    className: cx(children.props.className, transitionClass(name, phase)),
    style: { ...children.props.style, ...slideStyle(family, phase) },
  })
}
