import { ChevronRight } from 'lucide-react'
import { useEffect, useId, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'
import { SpinIcon } from '../svg/SpinIcon'
import { useEnter, useReducedMotion } from './motion'

// 思考中、思考步骤。骨架照老组件库 Fluid Functionalism 的 ThinkingIndicator（ui/thinking-indicator.tsx）和
// ThinkingSteps（ui/thinking-steps.tsx）。老组件库用流光字和会变形的小图形表示“正在想”，本库没有这两样（样式表也不许自定义 @keyframes），
// 换成本库的转圈图标，放在字后面：思考中那一行和思考步骤的标题行一模一样，回复开始时前者换成后者，字和转圈都不挪位置。
// 数字都在 参考/老组件库实测/对话界面-关键尺寸.json 的“思考中”“思考步骤”里。

/** 轮换的词，一样长，换词时后面的转圈不动。 */
const WORDS = ['思考中', '规划中', '整理中', '推敲中']
/** 多久换一个词（毫秒），照老组件库。 */
export const THINKING_WORD_MS = 4000

export interface ThinkingIndicatorProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  /** 轮换显示的词，每 4 秒换一个；只给一个就不换。 */
  words?: string[]
  /** 读屏念的，默认“正在思考”。 */
  label?: string
}

/** 回复还没开始时的“思考中”：一个词加一个转圈，词隔一会儿换一个。 */
export function ThinkingIndicator({ words = WORDS, label = '正在思考', className, ...rest }: ThinkingIndicatorProps) {
  const still = useReducedMotion()
  const [tick, setTick] = useState(0)
  const cycle = !still && words.length > 1
  useEffect(() => {
    if (!cycle) return
    const timer = setInterval(() => setTick((t) => t + 1), THINKING_WORD_MS)
    return () => clearInterval(timer)
  }, [cycle])
  const longest = words.reduce((a, b) => (b.length > a.length ? b : a), '')
  const at = (n: number) => words[((n % words.length) + words.length) % words.length]
  return (
    <div {...rest} role="status" className={cx('lark-chat-thinking', still && 'lark-chat-still', className)}>
      <span className="lark-chat-sr-only">{label}</span>
      <span className="lark-chat-thinking__words" aria-hidden="true">
        {/* 最长的词占着宽度，换词时这一行不变宽变窄 */}
        <span className="lark-chat-thinking__reserve">{longest}</span>
        {tick > 0 && <Word key={tick - 1} text={at(tick - 1)} leaving />}
        <Word key={tick} text={at(tick)} animate={tick > 0} />
      </span>
      <SpinIcon className="lark-chat-thinking__spin" />
    </div>
  )
}

/** 一个词：新来的从下面滑上来，走的往上滑出去。 */
function Word({ text, leaving = false, animate = false }: { text: string; leaving?: boolean; animate?: boolean }) {
  const from = useEnter(animate)
  return <span className={cx('lark-chat-thinking__word', from && 'lark-chat-thinking__word--from', leaving && 'lark-chat-thinking__word--leave')}>{text}</span>
}

/** 一步走到哪了：做完、正在做、还没开始（不显示）、排在后面、出错。 */
export type ThinkingStepStatus = 'complete' | 'active' | 'pending' | 'upcoming' | 'error'

export interface ThinkingStepData {
  /** 列表里认它用的，不给就用位置。 */
  key?: string
  label: ReactNode
  /** 标签下面的说明。 */
  description?: ReactNode
  /** 标签后面的小字，比如用时、条数。 */
  meta?: ReactNode
  /** 默认 complete。pending 不显示（还没轮到它，先不露出来）。 */
  status?: ThinkingStepStatus
  /** 前面的图标（Lucide），不给是一个小圆点；正在做的一步换成转圈。 */
  icon?: ReactNode
  /** 标签做成链接（只认 http、https 和站内 / 开头的），在新标签页打开。 */
  href?: string
  /** 说明下面再放的东西，比如几个来源标签。 */
  children?: ReactNode
}

export interface ThinkingStepsProps {
  steps: ThinkingStepData[]
  /** 标题行的字，默认想着时“思考中”、想完“已思考”。 */
  title?: ReactNode
  /** 标题后面的小字，比如“12 秒”。 */
  meta?: ReactNode
  /** 还在想：标题后面转圈，没人动过时展开着；想完自动收起来。 */
  running?: boolean
  /** 受控的展开。不给就自己管：点过听点的，没点过想着时展开、想完收起，没说想没想时看 defaultOpen。 */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  style?: CSSProperties
}

const SAFE_HREF = /^(https?:\/\/|\/(?!\/))/i

/** 思考过程：一行可以点开的标题，展开是一串步骤，左边一列图标连着竖线。 */
export function ThinkingSteps({ steps, title, meta, running, open, defaultOpen = true, onOpenChange, className, style }: ThinkingStepsProps) {
  const still = useReducedMotion()
  const [toggled, setToggled] = useState<boolean>()
  const shown = open ?? toggled ?? running ?? defaultOpen
  const panelId = useId()
  // 挂上之后才出现的步骤放进场动效，打开时就有的不放
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
  }, [])
  const label = title ?? (running ? '思考中' : '已思考')
  const visible = steps.filter((s) => s.status !== 'pending')
  return (
    <div className={cx('lark-chat-steps', shown && 'lark-chat-steps--open', running && 'lark-chat-steps--running', still && 'lark-chat-still', className)} style={style}>
      <button
        type="button"
        className="lark-chat-steps__trigger"
        aria-expanded={shown}
        aria-controls={panelId}
        onClick={() => {
          setToggled(!shown)
          onOpenChange?.(!shown)
        }}
      >
        {/* 展开时字加粗：底下垫一份加粗的占着宽度，粗细换了这一行不变宽 */}
        <span className="lark-chat-steps__label">
          <span className="lark-chat-steps__label-text">{label}</span>
          <span className="lark-chat-steps__label-bold" aria-hidden="true">
            {label}
          </span>
        </span>
        {meta != null && <span className="lark-chat-steps__meta">{meta}</span>}
        {running ? <SpinIcon className="lark-chat-steps__mark" /> : iconNode(<ChevronRight />, 'lark-chat-steps__mark lark-chat-steps__chevron')}
      </button>
      <div id={panelId} className="lark-chat-steps__panel">
        <div className="lark-chat-steps__clip">
          <ol className="lark-chat-steps__list">
            {visible.map((step, i) => (
              <Step key={step.key ?? i} step={step} last={i === visible.length - 1} animate={mounted.current && !still} />
            ))}
          </ol>
        </div>
      </div>
    </div>
  )
}

const STATUS_TEXT: Partial<Record<ThinkingStepStatus, string>> = { active: '（进行中）', error: '（出错）', upcoming: '（未开始）' }

function Step({ step, last, animate }: { step: ThinkingStepData; last: boolean; animate: boolean }) {
  const from = useEnter(animate)
  const status = step.status ?? 'complete'
  const icon = status === 'active' ? <SpinIcon /> : step.icon != null ? iconNode(step.icon) : <span className="lark-chat-step__dot" />
  const statusText = STATUS_TEXT[status] && <span className="lark-chat-sr-only">{STATUS_TEXT[status]}</span>
  const link = step.href != null && SAFE_HREF.test(step.href)
  return (
    <li className={cx('lark-chat-step', `lark-chat-step--${status}`, from && 'lark-chat-step--from')}>
      <span className="lark-chat-step__rail" aria-hidden="true">
        <span className="lark-chat-step__icon">{icon}</span>
        {!last && <span className="lark-chat-step__line" />}
      </span>
      <div className="lark-chat-step__body">
        <div className="lark-chat-step__head">
          {link ? (
            <a className="lark-chat-step__label" href={step.href} target="_blank" rel="noopener noreferrer">
              {step.label}
              <span className="lark-chat-sr-only">（在新标签页打开）</span>
              {statusText}
            </a>
          ) : (
            <span className="lark-chat-step__label">
              {step.label}
              {statusText}
            </span>
          )}
          {step.meta != null && <span className="lark-chat-step__meta">{step.meta}</span>}
        </div>
        {step.description != null && <div className="lark-chat-step__desc">{step.description}</div>}
        {step.children}
      </div>
    </li>
  )
}
