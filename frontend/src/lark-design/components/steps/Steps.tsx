import { Check, ChevronRight, Close } from '../../icons'
import { Children, isValidElement, useRef, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useMediaQuery } from '../../useMediaQuery'
import { iconNode } from '../icon/icon'

export type StepStatus = 'wait' | 'process' | 'finish' | 'error'

export interface StepProps {
  title?: ReactNode
  subTitle?: ReactNode
  description?: ReactNode
  icon?: ReactNode
  status?: StepStatus
  disabled?: boolean
}

export interface StepsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
  items?: StepProps[]
  current?: number
  initial?: number
  status?: StepStatus
  direction?: 'horizontal' | 'vertical'
  labelPlacement?: 'horizontal' | 'vertical'
  responsive?: boolean
  finishTone?: 'primary' | 'success'
  type?: 'default' | 'navigation' | 'dot'
  showIcon?: boolean
  onChange?: (current: number) => void
  className?: string
  style?: CSSProperties
  children?: ReactNode
  ref?: Ref<HTMLDivElement>
}

const NARROW = '(max-width: 639.98px)'

export function Step(props: StepProps) {
  void props
  return null
}

export function Steps({
  items,
  current = 0,
  initial = 0,
  status = 'process',
  direction = 'horizontal',
  labelPlacement = 'horizontal',
  responsive = true,
  finishTone = 'primary',
  type = 'default',
  showIcon: showIconProp,
  onChange,
  className,
  style,
  children,
  ref,
  ...rest
}: StepsProps) {
  const steps: StepProps[] = items ?? Children.toArray(children).filter(isValidElement).map((el) => el.props as StepProps)
  const dot = type === 'dot'
  const navigation = type === 'navigation'
  const narrow = useMediaQuery(NARROW)
  const layout = direction === 'vertical' || (responsive && narrow && !navigation) ? 'vertical' : 'horizontal'
  const vertical = layout === 'vertical'
  const label = vertical ? 'horizontal' : dot ? 'vertical' : labelPlacement
  const containers = useRef<(HTMLDivElement | null)[]>([])

  const statusOf = (i: number): StepStatus => {
    const own = steps[i]?.status
    if (own) return own
    const n = i + initial
    return n < current ? 'finish' : n === current ? status : 'wait'
  }

  const move = (e: KeyboardEvent, i: number) => {
    const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp'
    const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown'
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (!steps[i].disabled && i + initial !== current) onChange?.(i + initial)
      return
    }
    if (!back && !forward) return
    e.preventDefault()
    for (let j = i + (back ? -1 : 1); j >= 0 && j < steps.length; j += back ? -1 : 1) {
      if (steps[j].disabled) continue
      containers.current[j]?.focus()
      return
    }
  }

  return (
    <div
      ref={ref}
      {...rest}
      className={cx(
        'lark-steps',
        `lark-steps--${layout}`,
        `lark-steps--label-${label}`,
        dot && 'lark-steps--dot',
        navigation && 'lark-steps--navigation',
        vertical && !dot && 'lark-steps--vertical-icon',
        finishTone === 'success' && 'lark-steps--finish-success',
        className,
      )}
      style={style}
    >
      {steps.map((step, i) => {
        const s = statusOf(i)
        const active = i + initial === current
        const clickable = !!onChange && !step.disabled
        const showIcon = showIconProp ?? (!navigation || step.icon != null)
        const icon = dot ? (
          <span className="lark-steps__icon">
            <span className="lark-steps__icon-dot" style={{ display: 'block', width: '100%', height: '100%', borderRadius: '50%' }} />
          </span>
        ) : step.icon != null ? (
          <span className={cx('lark-steps__icon', 'lark-steps--include-icon')}>{iconNode(step.icon)}</span>
        ) : (
          <span className="lark-steps__icon">
            {s === 'finish' ? iconNode(<Check />) : s === 'error' ? iconNode(<Close />) : i + 1}
          </span>
        )
        const title = (
          <div className="lark-steps__item-title">
            <div className="lark-steps__item-title-inner" style={{ display: 'inline-block', verticalAlign: 'top' }}>
              {step.title}
            </div>
            {step.subTitle != null && <span className="lark-steps__item-subtitle">{step.subTitle}</span>}
          </div>
        )
        return (
          <div
            key={i}
            className={cx(
              'lark-steps__item',
              `lark-steps__item--${s}`,
              active && 'lark-steps__item--active',
              clickable && 'lark-steps__item--clickable',
              step.disabled && 'lark-steps__item--disabled',
              statusOf(i + 1) === 'error' && i + 1 < steps.length && 'lark-steps--next-error',
              i > 0 && `lark-steps--pre-${statusOf(i - 1)}`,
              navigation && 'lark-steps__item--with-indicator',
              navigation && !showIcon && 'lark-steps__item--without-icon',
            )}
          >
            <div
              ref={(el) => {
                containers.current[i] = el
              }}
              className="lark-steps__item-container"
              role={onChange ? 'button' : undefined}
              tabIndex={clickable ? 0 : undefined}
              aria-current={active ? 'step' : undefined}
              aria-disabled={onChange && step.disabled ? true : undefined}
              onClick={clickable && !active ? () => onChange(i + initial) : undefined}
              onKeyDown={onChange ? (e) => move(e, i) : undefined}
            >
              <div className="lark-steps__item-tail" />
              <div className="lark-steps__item-content">
                {showIcon && <div className="lark-steps__item-icon">{icon}</div>}
                {title}
              </div>
              {step.description != null && <div className="lark-steps__item-description">{step.description}</div>}
              {vertical && <div className="lark-steps__item-padding" />}
            </div>
            {navigation && <div className="lark-steps__item-arrow">{iconNode(<ChevronRight />)}</div>}
          </div>
        )
      })}
    </div>
  )
}
