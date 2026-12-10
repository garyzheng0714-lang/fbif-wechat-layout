import { Check, ChevronRight, X } from 'lucide-react'
import { Children, isValidElement, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

// 结构照飞书样式表的选择器推（量过的后台页面里没找到实例）：
// div.ud__steps > div.ud__steps__item > div.ud__steps__item-container >
//   div.ud__steps__item-tail（横排标签在下、点状、竖排点状时的连线）
//   div.ud__steps__item-content（横排、竖排：图标和标题一行；标签在下：图标在上、标题在下）
//     div.ud__steps__item-icon > span.ud__steps__icon（数字、对勾、叉、自己的图标，点状时是 span.ud__steps__icon-dot）
//     div.ud__steps__item-title > div.ud__steps__item-title-inner + span.ud__steps__item-subtitle
//   div.ud__steps__item-description
//   div.ud__steps__item-padding（竖排时两步之间的空）
// 导航式每步后面多一个 div.ud__steps__item-arrow。
// 横排时标题后面那条线是 .ud__steps__item-title:after；竖排默认用图标上下的 :before、:after 两条线（ud__steps--vertical-icon）。

export type StepStatus = 'wait' | 'process' | 'finish' | 'error'

export interface StepProps {
  title?: ReactNode
  /** 标题后面灰色的小字。 */
  subTitle?: ReactNode
  /** 标题下面的说明。 */
  description?: ReactNode
  /** 换掉圆圈里的数字（放 Lucide 图标，自己会套图标外壳）。 */
  icon?: ReactNode
  /** 单独指定这一步的状态，不跟着 current 算。 */
  status?: StepStatus
  /** 能点切换时，这一步不让点。 */
  disabled?: boolean
}

export interface StepsProps {
  /** 每一步，也可以不给它、在里面写 Step。 */
  items?: StepProps[]
  /** 到了第几步（从 initial 起算），默认 0。前面的算完成、它自己是 status、后面的是等待。 */
  current?: number
  /** 第一步的编号，默认 0。 */
  initial?: number
  /** 当前这步的状态，默认 process（进行中）；给 error 时它变红，它前面那条线也变红。 */
  status?: StepStatus
  /** 横排还是竖排，默认横排。 */
  direction?: 'horizontal' | 'vertical'
  /** 横排时标题在图标右边（horizontal，默认）还是下面（vertical）。竖排时总在右边。 */
  labelPlacement?: 'horizontal' | 'vertical'
  /** 普通、导航（底下一条蓝线标出当前，步与步之间是箭头）、点状。点状横排时标题总在下面。 */
  type?: 'default' | 'navigation' | 'dot'
  /** 导航模式是否显示圆圈编号图标，默认不传时导航模式仅在传入 step.icon 时显示。 */
  showIcon?: boolean
  /** 给了就能点哪一步跳到哪一步（键盘 Tab 到它上面按回车、空格，左右或上下键在几步之间挪）。 */
  onChange?: (current: number) => void
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

/** 写在 Steps 里的一步，只是把参数交给 Steps，自己不画东西。 */
export function Step(props: StepProps) {
  void props
  return null
}

/** 步骤条：一串编号圆圈连成线，标出走到了哪一步。 */
export function Steps({
  items,
  current = 0,
  initial = 0,
  status = 'process',
  direction = 'horizontal',
  labelPlacement = 'horizontal',
  type = 'default',
  showIcon: showIconProp,
  onChange,
  className,
  style,
  children,
}: StepsProps) {
  const steps: StepProps[] = items ?? Children.toArray(children).filter(isValidElement).map((el) => el.props as StepProps)
  const vertical = direction === 'vertical'
  const dot = type === 'dot'
  const navigation = type === 'navigation'
  // 竖排时标题总在右边；点状横排时标题总在下面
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
      className={cx(
        'lark-steps',
        `lark-steps--${direction}`,
        `lark-steps--label-${label}`,
        dot && 'lark-steps--dot',
        navigation && 'lark-steps--navigation',
        vertical && !dot && 'lark-steps--vertical-icon',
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
            {/* 样式表只给点上色、没给大小（飞书写在元素上），这里铺满外面那个 8x8 的圆 */}
            <span className="lark-steps__icon-dot" style={{ display: 'block', width: '100%', height: '100%', borderRadius: '50%' }} />
          </span>
        ) : step.icon != null ? (
          <span className={cx('lark-steps__icon', 'lark-steps--include-icon')}>{iconNode(step.icon)}</span>
        ) : (
          <span className="lark-steps__icon">
            {s === 'finish' ? iconNode(<Check />) : s === 'error' ? iconNode(<X />) : i + 1}
          </span>
        )
        const title = (
          <div className="lark-steps__item-title">
            {/* 副标题跟在标题文字后面同一行（标签在下时样式表把副标题改成单独一行）；这一层飞书没给排法，写在元素上 */}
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
