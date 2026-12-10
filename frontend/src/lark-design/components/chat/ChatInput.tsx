import { ArrowUp } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { Button } from '../button/Button'
import { Textarea } from '../textarea/Textarea'

// 对话的输入框。骨架照老组件库 Fluid Functionalism 的 InputMessage（ui/input-message.tsx）：
// 圆角外框里上面是多行文字区（跟着字数长高，最多 8 行，再多在里面滚），下面一行左边放自定义按钮、右边是发送按钮。
// 回车发送，Shift+回车换行，输入法选字时的回车不算；空的发不出去。
// 对方正在回（busy）时：框里没字，发送按钮变成停止；框里有字，按钮和回车都是“加入排队”（排队由 Chat 管，这里只是照常调 onSend）。
// 文字区是本库的 Textarea，边框、内边距去掉，交给外框；发送按钮是本库的实心主色小方按钮。
// 数字都在 参考/老组件库实测/对话界面-关键尺寸.json 的“输入框”里。

export interface ChatInputProps {
  /** 受控的草稿。 */
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  /** 发出去（回车或点发送）：给的是去掉首尾空白的字，发完框里清空。 */
  onSend: (text: string) => void
  /** 对方正在回。 */
  busy?: boolean
  /** 点停止。不给的话停止按钮是灰的。 */
  onStop?: () => void
  placeholder?: string
  disabled?: boolean
  /** 最少几行高，默认 1。 */
  minRows?: number
  /** 最多长到几行，再多在里面滚，默认 8。 */
  maxRows?: number
  /** 下面一行左边放的按钮（加附件、选模式这类）。 */
  tools?: ReactNode
  /** 读屏念的文字区名字，默认“消息”。 */
  label?: string
  autoFocus?: boolean
  /** 拿到里面的文字区（比如要把焦点放回来）。 */
  ref?: Ref<HTMLTextAreaElement>
  className?: string
  style?: CSSProperties
}

/** 发送按钮现在是哪样：发送、加入排队、停止。 */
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
}: ChatInputProps) {
  const [text, setText] = useControlled(value, defaultValue, onValueChange)
  const area = useRef<HTMLTextAreaElement | null>(null)
  const setArea = useCallback(
    (el: HTMLTextAreaElement | null) => {
      area.current = el
      if (typeof ref === 'function') ref(el)
      else if (ref) ref.current = el
    },
    [ref],
  )

  const hasText = text.trim() !== ''
  const mode: ChatSendMode = !busy ? 'send' : hasText ? 'queue' : 'stop'
  const canSend = !disabled && hasText
  const submit = () => {
    if (!canSend) return
    onSend(text.trim())
    setText('')
  }

  // 跟着字数长高：先缩回 auto 量出内容要多高，再夹在最少、最多行数之间；超过最多行数才在里面滚
  const rows = useRef({ minRows, maxRows })
  rows.current = { minRows, maxRows }
  const resize = useCallback(() => {
    const el = area.current
    if (!el) return
    const cs = getComputedStyle(el)
    const line = parseFloat(cs.lineHeight) || 22
    const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
    const min = line * rows.current.minRows + pad
    const max = line * rows.current.maxRows + pad
    el.style.height = 'auto'
    const need = el.scrollHeight
    el.style.height = `${Math.min(Math.max(need, min), max)}px`
    el.style.overflowY = need > max ? 'auto' : 'hidden'
  }, [])
  useLayoutEffect(resize, [text, minRows, maxRows, resize])
  // 宽度变了（窗口拉窄、侧栏收起）折行跟着变，重新量；只看宽度，自己长高不再触发
  useLayoutEffect(() => {
    const el = area.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let width = -1
    const observer = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width
      if (w === width) return
      width = w
      resize()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [resize])

  return (
    <div
      className={cx('lark-chat-input', disabled && 'lark-chat-input--disabled', className)}
      style={style}
      // 点外框空白处也把焦点给文字区，按钮这些点了照常
      onClick={(event) => {
        if (disabled || (event.target as Element).closest(INTERACTIVE)) return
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
