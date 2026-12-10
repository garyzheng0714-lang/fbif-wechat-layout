// 滑进滑出那一族样式怎么拼。纯函数、不碰页面：Slide 动画样式和 pnpm check 共用这份口径，拿量到的那一族和飞书的原文比。
// 只能写抹得掉的类型（node 直接跑这个文件，不经过编译）。
import type { CSSProperties } from 'react'
import type { TransitionPhase, TransitionTimeout } from '../../useTransition'

/** 往哪个方向滑进来：left 是从右往左滑进来（右边的抽屉用它），up 是从下往上。 */
export type SlideDirection = 'left' | 'right' | 'up' | 'down'

/** 一族滑动样式：方向、滑多远、出现/进场/退场各多少毫秒。类名里就是这几个数。 */
export interface SlideFamily {
  direction: SlideDirection
  distance: number
  timeout: TransitionTimeout
}

/** 这一族的类名前缀，比如 lark-slide-left-480-300-300-200。 */
export const slideName = ({ direction, distance, timeout }: SlideFamily) =>
  `lark-slide-${direction}-${distance}-${timeout.appear}-${timeout.enter}-${timeout.exit}`

/** 从一个类名认出它属于哪一族（我们的 lark-slide-… 和飞书的 ud__slide-… 都认），认不出给 null。 */
export function slideFamilyOf(cls: string): SlideFamily | null {
  const m = cls.match(/^(?:lark-|ud__)slide-(left|right|up|down)-(\d+)-(\d+)-(\d+)-(\d+)-/)
  if (!m) return null
  return { direction: m[1] as SlideDirection, distance: +m[2], timeout: { appear: +m[3], enter: +m[4], exit: +m[5] } }
}

// 飞书打开抽屉时写进页面的 ud__slide-left-480-300-300-200-* 这一族的原文在 参考/管理后台实测/原始样式/运行时写入.css，这里照它拼
const EASE = 'cubic-bezier(0.34, 0.69, 0.1, 1)'

function slideTransform(direction: SlideDirection, distance: number) {
  const axis = direction === 'left' || direction === 'right' ? 'X' : 'Y'
  // 朝左、朝上滑进来的，没进来时停在右边、下边（飞书量到的朝左那一族是 translateX(480px)）；朝右、朝下的方向照这个反过来，没量到
  const sign = direction === 'left' || direction === 'up' ? '' : '-'
  return { away: `translate${axis}(${sign}${distance}px)`, home: `translate${axis}(0px)` }
}

/** 一族类名的样式：开始和收完时透明、停在滑开的位置，-active 带过渡，其余不透明、停在原位。 */
export function slideCss(family: SlideFamily): string {
  const { direction, distance, timeout } = family
  const name = slideName(family)
  const { away: awayTf, home: homeTf } = slideTransform(direction, distance)
  const away = `opacity: 0; transform: ${awayTf};`
  const home = `opacity: 1; transform: ${homeTf};`
  const move = (ms: number) => `transition: opacity ${ms}ms ${EASE}, transform ${ms}ms ${EASE};`
  return [
    `.${name}-appear { ${away} }`,
    `.${name}-enter { ${away} }`,
    `.${name}-exit-done { ${away} }`,
    `.${name}-enter-active { ${home} ${move(timeout.enter)} }`,
    `.${name}-appear-active { ${home} ${move(timeout.appear)} }`,
    `.${name}-appear-done { ${home} }`,
    `.${name}-enter-done { ${home} }`,
    `.${name}-exit { ${home} }`,
    `.${name}-exit-active { ${away} ${move(timeout.exit)} }`,
  ].join('\n')
}

/**
 * 运行时用 CSSOM style 驱动进出场，不在 <head> 注入 <style> 元素：
 * 严格 CSP（style-src 'self'）下不会触发 style-src-elem 违规，动画曲线与位移和 slideCss 完全同源。
 */
export function slideStyle(family: SlideFamily, phase: TransitionPhase): CSSProperties {
  const { direction, distance, timeout } = family
  const { away: awayTf, home: homeTf } = slideTransform(direction, distance)
  const away: CSSProperties = { opacity: 0, transform: awayTf }
  const home: CSSProperties = { opacity: 1, transform: homeTf }
  const move = (ms: number): CSSProperties => ({ transition: `opacity ${ms}ms ${EASE}, transform ${ms}ms ${EASE}` })
  switch (phase) {
    case 'appear':
    case 'enter':
    case 'exited':
      return away
    case 'appear-active':
      return { ...home, ...move(timeout.appear) }
    case 'enter-active':
      return { ...home, ...move(timeout.enter) }
    case 'exit-active':
      return { ...away, ...move(timeout.exit) }
    case 'appear-done':
    case 'enter-done':
    case 'exit':
      return home
  }
}
