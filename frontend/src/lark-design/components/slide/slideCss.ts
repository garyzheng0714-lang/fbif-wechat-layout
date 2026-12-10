import type { CSSProperties } from 'react'
import type { TransitionPhase, TransitionTimeout } from '../../useTransition'

export type SlideDirection = 'left' | 'right' | 'up' | 'down'

export interface SlideFamily {
  direction: SlideDirection
  distance: number
  timeout: TransitionTimeout
}

export const slideName = ({ direction, distance, timeout }: SlideFamily) =>
  `lark-slide-${direction}-${distance}-${timeout.appear}-${timeout.enter}-${timeout.exit}`

export function slideFamilyOf(cls: string): SlideFamily | null {
  const m = cls.match(/^(?:lark-|ud__)slide-(left|right|up|down)-(\d+)-(\d+)-(\d+)-(\d+)-/)
  if (!m) return null
  return { direction: m[1] as SlideDirection, distance: +m[2], timeout: { appear: +m[3], enter: +m[4], exit: +m[5] } }
}

const EASE = 'cubic-bezier(0.34, 0.69, 0.1, 1)'

function slideTransform(direction: SlideDirection, distance: number) {
  const axis = direction === 'left' || direction === 'right' ? 'X' : 'Y'
  const sign = direction === 'left' || direction === 'up' ? '' : '-'
  return { away: `translate${axis}(${sign}${distance}px)`, home: `translate${axis}(0px)` }
}

export function slideCss(family: SlideFamily): string {
  const phases: TransitionPhase[] = ['appear', 'enter', 'exited', 'enter-active', 'appear-active', 'appear-done', 'enter-done', 'exit', 'exit-active']
  return phases.map(phase => {
    const declarations = Object.entries(slideStyle(family, phase)).map(([property, value]) => `${property}: ${value};`).join(' ')
    const suffix = phase === 'exited' ? 'exit-done' : phase
    return `.${slideName(family)}-${suffix} { ${declarations} }`
  }).join('\n')
}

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
