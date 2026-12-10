import { cloneElement, type CSSProperties, type ReactElement } from 'react'
import { cx } from '../../cx'
import { transitionClass, useTransition, type TransitionTimeout } from '../../useTransition'
import { slideName, slideStyle, type SlideDirection } from './slideCss'

export type { SlideDirection }

export interface SlideProps {
  in: boolean
  direction?: SlideDirection
  distance: number
  timeout?: TransitionTimeout
  onExited?: () => void
  children: ReactElement<{ className?: string; style?: CSSProperties }>
}

const DEFAULT_TIMEOUT: TransitionTimeout = { appear: 300, enter: 300, exit: 200 }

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
