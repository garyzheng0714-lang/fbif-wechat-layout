import { ChevronRight } from 'lucide-react'
import { useEffect, useId, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'
import { SpinIcon } from '../svg/SpinIcon'
import { useEnter, useReducedMotion } from './motion'

const WORDS = ['思考中', '规划中', '整理中', '推敲中']
export const THINKING_WORD_MS = 4000

export interface ThinkingIndicatorProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  words?: string[]
  label?: string
  ref?: Ref<HTMLDivElement>
}

export function ThinkingIndicator({ words = WORDS, label = '正在思考', className, ref, ...rest }: ThinkingIndicatorProps) {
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
    <div ref={ref} role="status" {...rest} className={cx('lark-chat-thinking', still && 'lark-chat-still', className)}>
      <span className="lark-chat-sr-only">{label}</span>
      <span className="lark-chat-thinking__words" aria-hidden="true">
        <span className="lark-chat-thinking__reserve">{longest}</span>
        {tick > 0 && <Word key={tick - 1} text={at(tick - 1)} leaving />}
        <Word key={tick} text={at(tick)} animate={tick > 0} />
      </span>
      <SpinIcon className="lark-chat-thinking__spin" />
    </div>
  )
}

function Word({ text, leaving = false, animate = false }: { text: string; leaving?: boolean; animate?: boolean }) {
  const from = useEnter(animate)
  return <span className={cx('lark-chat-thinking__word', from && 'lark-chat-thinking__word--from', leaving && 'lark-chat-thinking__word--leave')}>{text}</span>
}

export type ThinkingStepStatus = 'complete' | 'active' | 'pending' | 'upcoming' | 'error'

export interface ThinkingStepData {
  key?: string
  label: ReactNode
  description?: ReactNode
  meta?: ReactNode
  status?: ThinkingStepStatus
  icon?: ReactNode
  href?: string
  children?: ReactNode
}

export interface ThinkingStepsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  steps: ThinkingStepData[]
  title?: ReactNode
  meta?: ReactNode
  running?: boolean
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

const SAFE_HREF = /^(https?:\/\/|\/(?!\/))/i

export function ThinkingSteps({
  steps,
  title,
  meta,
  running,
  open,
  defaultOpen = true,
  onOpenChange,
  className,
  style,
  ref,
  ...rest
}: ThinkingStepsProps) {
  const still = useReducedMotion()
  const [toggled, setToggled] = useState<boolean>()
  const shown = open ?? toggled ?? running ?? defaultOpen
  const panelId = useId()
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
  }, [])
  const label = title ?? (running ? '思考中' : '已思考')
  const visible = steps.filter((s) => s.status !== 'pending')
  return (
    <div
      ref={ref}
      {...rest}
      className={cx('lark-chat-steps', shown && 'lark-chat-steps--open', running && 'lark-chat-steps--running', still && 'lark-chat-still', className)}
      style={style}
    >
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
