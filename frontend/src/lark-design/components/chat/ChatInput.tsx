import { ArrowUp } from 'lucide-react'
import { useCallback, useRef, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useJoinedRef } from '../../refs'
import { useControlled } from '../../useControlled'
import { useIsomorphicLayoutEffect } from '../../useIsomorphicLayoutEffect'
import { Button } from '../button/Button'
import { Textarea } from '../textarea/Textarea'

export interface ChatInputProps extends Omit<HTMLAttributes<HTMLDivElement>, 'defaultValue' | 'onChange'> {
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  onSend: (text: string) => void
  busy?: boolean
  onStop?: () => void
  placeholder?: string
  disabled?: boolean
  minRows?: number
  maxRows?: number
  tools?: ReactNode
  label?: string
  autoFocus?: boolean
  ref?: Ref<HTMLTextAreaElement>
  className?: string
  style?: CSSProperties
}

export type ChatSendMode = 'send' | 'queue' | 'stop'

export const SEND_LABEL: Record<ChatSendMode, string> = { send: '发送', queue: '加入排队', stop: '停止' }

const INTERACTIVE = 'button, a, input, select, textarea, [role="button"]'

export function ChatInput({
  value,
  defaultValue = '',
  onValueChange,
  onSend,
  busy = false,
  onStop,
  placeholder,
  disabled = false,
  minRows = 1,
  maxRows = 8,
  tools,
  label = '消息',
  autoFocus,
  ref,
  className,
  style,
  onClick,
  ...rest
}: ChatInputProps) {
  const [text, setText] = useControlled(value, defaultValue, onValueChange)
  const area = useRef<HTMLTextAreaElement | null>(null)
  const metrics = useRef<{ el: HTMLTextAreaElement | null; line: number; pad: number }>({ el: null, line: 22, pad: 0 })

  const setLocalArea = useCallback((el: HTMLTextAreaElement | null) => {
    area.current = el
    metrics.current.el = null
  }, [])
  const setArea = useJoinedRef(setLocalArea, ref)

  const hasText = text.trim() !== ''
  const mode: ChatSendMode = !busy ? 'send' : hasText ? 'queue' : 'stop'
  const canSend = !disabled && hasText
  const submit = () => {
    if (!canSend) return
    onSend(text.trim())
    setText('')
  }

  const rows = useRef({ minRows, maxRows })
  rows.current = { minRows, maxRows }
  const resize = useCallback(() => {
    const el = area.current
    if (!el) return
    if (metrics.current.el !== el) {
      const cs = getComputedStyle(el)
      metrics.current = {
        el,
        line: parseFloat(cs.lineHeight) || 22,
        pad: (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0),
      }
    }
    const { line, pad } = metrics.current
    const min = line * rows.current.minRows + pad
    const max = line * rows.current.maxRows + pad
    el.style.height = 'auto'
    const need = el.scrollHeight
    el.style.height = `${Math.min(Math.max(need, min), max)}px`
    el.style.overflowY = need > max ? 'auto' : 'hidden'
  }, [])
  useIsomorphicLayoutEffect(resize, [text, minRows, maxRows, resize])

  useIsomorphicLayoutEffect(() => {
    const el = area.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let width = -1
    const observer = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width
      if (w === width) return
      width = w
      metrics.current.el = null
      resize()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [resize])

  return (
    <div
      {...rest}
      className={cx('lark-chat-input', disabled && 'lark-chat-input--disabled', className)}
      style={style}
      onClick={(event) => {
        onClick?.(event)
        if (event.defaultPrevented || disabled || (event.target as Element).closest(INTERACTIVE)) return
        area.current?.focus()
      }}
    >
      <Textarea
        ref={setArea}
        value={text}
        onChange={(next) => setText(next)}
        rows={minRows}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={label}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          if (mode !== 'stop') submit()
        }}
      />
      <div className="lark-chat-input__footer">
        <div className="lark-chat-input__tools">{tools}</div>
        <div className="lark-chat-input__actions">
          <Button
            variant="filled"
            color="primary"
            size="sm"
            shape="square"
            className="lark-chat-input__send"
            aria-label={SEND_LABEL[mode]}
            disabled={mode === 'stop' ? disabled || !onStop : !canSend}
            icon={mode === 'stop' ? undefined : <ArrowUp />}
            onClick={() => (mode === 'stop' ? onStop?.() : submit())}
          >
            {mode === 'stop' && <span className="lark-chat-input__stop" />}
          </Button>
        </div>
      </div>
    </div>
  )
}
