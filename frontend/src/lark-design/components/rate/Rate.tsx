import { Star } from 'lucide-react'
import { useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'
import { Tooltip } from '../tooltip/Tooltip'

// 结构照飞书样式表的选择器推（量过的后台页面里没找到实例）：
// div.ud__rate > div.ud__rate__characters > div.ud__rate__character(--full / --half)
//   > div.ud__rate__character-half-body > div.ud__rate__character-half-body-wrap > 图标（左半颗，半选时露出来）
//   + div.ud__rate__character-body > 图标（整颗）
// 下面可以跟一行 div.ud__rate__des 说明文字。星星图标用 Lucide 的 Star 填实。

export interface RateProps {
  /** 几颗（受控），允许半颗时可以是 x.5。 */
  value?: number
  /** 一开始几颗（不受控），默认 0。 */
  defaultValue?: number
  onChange?: (value: number) => void
  /** 鼠标移上去预览的分数变了（移开时是 undefined）。 */
  onHoverChange?: (value: number | undefined) => void
  /** 一共几颗，默认 5。 */
  count?: number
  /** 能选半颗。 */
  allowHalf?: boolean
  /** 再点一下当前的分数就清零，默认是。 */
  allowClear?: boolean
  /** 只看不能改。 */
  disabled?: boolean
  /** 每颗星上的提示文字，按顺序。 */
  tooltips?: string[]
  /** 星星下面一行说明，给函数就按当前（或鼠标预览的）分数算。 */
  description?: ReactNode | ((value: number) => ReactNode)
  /** 换掉星星（放 Lucide 图标）。 */
  character?: ReactNode
  /** 读屏念的名字。 */
  'aria-label'?: string
  className?: string
  style?: CSSProperties
}

const STAR = <Star fill="currentColor" strokeWidth={0} />

/**
 * 评分：一排星星，点哪颗就是几分，鼠标移上去先预览。允许半颗时点星星左半边是半颗。
 * 键盘：Tab 到上面，左右（上下）键加减一颗（半颗），Home、End 到零分、满分。
 */
export function Rate({
  value,
  defaultValue = 0,
  onChange,
  onHoverChange,
  count = 5,
  allowHalf = false,
  allowClear = true,
  disabled = false,
  tooltips,
  description,
  character = STAR,
  'aria-label': ariaLabel,
  className,
  style,
}: RateProps) {
  const [score, setScore] = useControlled(value, defaultValue, onChange)
  const [hover, setHover] = useState<number>()
  const shown = hover ?? score
  const step = allowHalf ? 0.5 : 1

  const preview = (next: number | undefined) => {
    if (next === hover) return
    setHover(next)
    onHoverChange?.(next)
  }
  const pick = (next: number) => setScore(allowClear && next === score ? 0 : next)
  // 鼠标在第 i 颗上：允许半颗时看落在左半边还是右半边
  const at = (e: MouseEvent<HTMLElement>, i: number) => {
    if (!allowHalf) return i + 1
    const { left } = e.currentTarget.getBoundingClientRect()
    const { width } = boxSize(e.currentTarget)
    return e.clientX - left < width / 2 ? i + 0.5 : i + 1
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const keys: Record<string, number> = {
      ArrowRight: score + step,
      ArrowUp: score + step,
      ArrowLeft: score - step,
      ArrowDown: score - step,
      Home: 0,
      End: count,
    }
    if (!(e.key in keys)) return
    e.preventDefault()
    const next = Math.min(count, Math.max(0, keys[e.key]))
    if (next !== score) setScore(next)
  }

  const label = tooltips?.[Math.ceil(score) - 1]
  const des = typeof description === 'function' ? description(shown) : description
  const icon = iconNode(character)

  return (
    <div
      className={cx('lark-rate', className)}
      style={style}
      role="slider"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={count}
      aria-valuenow={score}
      aria-valuetext={label ? `${score} 分，${label}` : `${score} 分`}
      aria-disabled={disabled || undefined}
      tabIndex={disabled ? undefined : 0}
      onKeyDown={disabled ? undefined : onKeyDown}
    >
      {/* 只看时不接鼠标：没有悬停放大，也不是手形 */}
      <div className="lark-rate__characters" style={disabled ? { pointerEvents: 'none' } : undefined} onMouseLeave={() => preview(undefined)}>
        {Array.from({ length: count }, (_, i) => {
          const full = shown >= i + 1
          const half = !full && shown >= i + 0.5
          const star = (
            <div
              key={i}
              className={cx('lark-rate__character', full && 'lark-rate__character--full', half && 'lark-rate__character--half')}
              onMouseMove={(e) => preview(at(e, i))}
              onClick={(e) => pick(at(e, i))}
            >
              <div className="lark-rate__character-half-body">
                <div className="lark-rate__character-half-body-wrap">{icon}</div>
              </div>
              <div className="lark-rate__character-body">{icon}</div>
            </div>
          )
          const tip = tooltips?.[i]
          return tip ? (
            <Tooltip key={i} title={tip}>
              {star}
            </Tooltip>
          ) : (
            star
          )
        })}
      </div>
      {des != null && <div className="lark-rate__des">{des}</div>}
    </div>
  )
}
