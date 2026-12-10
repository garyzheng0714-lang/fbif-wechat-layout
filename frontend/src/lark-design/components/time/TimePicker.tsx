import { Clock } from 'lucide-react'
import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { useControlled } from '../../useControlled'
import { List } from '../list/List'
import { pickerTrigger } from '../picker/trigger'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { formatTime, now, parseTime, snap, TimePanel, timeFooter, unitsOf, type TimeSteps, type TimeValue } from './TimePanel'

export interface TimePickerProps extends TimeSteps, Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline'> {
  /** 选中的时间，按 format 写的字，空字是没选。不写就自己管。 */
  value?: string
  defaultValue?: string
  /** 点了确定、此刻、回车、清空时调用。 */
  onChange?: (value: string) => void
  /** 框里的写法，也决定有哪几列：HH:mm:ss（默认）、HH:mm 等，写法同 dayjs。 */
  format?: string
  placeholder?: string
  /** 有值时鼠标移上去，时钟图标换成清空的叉，默认有。 */
  allowClear?: boolean
  /** 底下带“此刻”，默认带。 */
  showNow?: boolean
  disabled?: boolean
  size?: 'sm' | 'md' | 'lg'
  error?: boolean
  placement?: 'bottomLeft' | 'topLeft'
  id?: string
  className?: string
  style?: CSSProperties
}

const preventBlur = (e: MouseEvent) => e.preventDefault()

/**
 * 时间选择：点框弹出时、分、秒几列，点格子先选着，点“确定”（或回车）才算数，“此刻”直接选上现在。
 * 框里能直接打字，按 format 认出来的就跟着选到那一格。点外面、按退出键关上，没确定的作废。
 */
export function TimePicker({
  value: valueProp,
  defaultValue = '',
  onChange,
  format = 'HH:mm:ss',
  placeholder = '请选择时间',
  allowClear = true,
  showNow = true,
  disabled = false,
  size = 'md',
  error = false,
  placement = 'bottomLeft',
  hourStep,
  minuteStep,
  secondStep,
  id,
  className,
  style,
  ...control
}: TimePickerProps) {
  const [value, setValue] = useControlled(valueProp, defaultValue, onChange)
  const units = unitsOf(format)
  const steps = { hourStep, minuteStep, secondStep }
  // 开着时正选着、还没确定的时间
  const [draft, setDraft] = useState<TimeValue | null>(() => parseTime(value, format))
  // 手打到一半的字；null 表示框里显示正选着的时间
  const [typing, setTyping] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const popup = usePopup({
    ...control,
    disabled,
    prefix: 'lark-picker',
    motion: 'ud-slide-up',
    placement,
    gap: 4,
    openClass: false,
    unmountOnExit: true,
  })
  const open = popup.open
  // 每次打开从选中的值开始，关上时没确定的作废
  const [snapshot, setSnapshot] = useState({ open, format, value })
  const valueChanged = snapshot.format !== format || snapshot.value !== value
  if (open !== snapshot.open || valueChanged) {
    setSnapshot({ open, format, value })
    if (!open || valueChanged) {
      setDraft(parseTime(value, format))
      setTyping(null)
    }
  }

  const commit = (t: TimeValue | null) => {
    const text = t ? formatTime(t, format) : ''
    setTyping(null)
    setDraft(t)
    if (text !== value) setValue(text)
    popup.setOpen(false)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!open) return popup.setOpen(true)
      // 字删光了回车算清空
      if (typing !== null && !typing.trim()) return allowClear ? commit(null) : popup.setOpen(false)
      if (draft) commit(draft)
    } else if (e.key === 'ArrowDown' && !open) {
      e.preventDefault()
      popup.setOpen(true)
    }
  }
  // 框和弹出层算一整块：焦点在两者之间挪不管，挪到外面才关上
  const onBlur = (e: FocusEvent) => {
    if (popup.contains(e.relatedTarget)) return
    setFocused(false)
    popup.setOpen(false)
  }

  const shown = typing ?? (open ? (draft ? formatTime(draft, format) : '') : value)

  const trigger = pickerTrigger({
    kind: 'dateInput',
    size,
    active: (focused || open) && !disabled,
    disabled,
    error,
    className,
    style,
    icon: <Clock />,
    showClear: allowClear && !!value && !disabled,
    onClear: () => commit(null),
    onMouseDown: (e) => {
      if (e.target !== inputRef.current) e.preventDefault()
      inputRef.current?.focus()
      popup.setOpen(true)
    },
    children: (
      <input
        id={id}
        ref={inputRef}
        className="lark-native-input lark-picker-input"
        value={shown}
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={disabled}
        autoComplete="off"
        onChange={(e) => {
          const text = e.target.value
          setTyping(text)
          if (!open) popup.setOpen(true)
          setDraft(parseTime(text, format))
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={onBlur}
      />
    ),
  })

  const panel = (
    <List className="lark-picker__list__box" style={{ maxHeight: 'var(--lark-popup-max-height, calc(100dvh - 16px))', overflow: 'auto', padding: 0 }}>
      <TimePanel
        units={units}
        value={draft}
        steps={steps}
        onPick={(t) => {
          setTyping(null)
          setDraft(t)
        }}
      />
      {timeFooter({ onNow: showNow ? () => commit(snap(now(), steps)) : undefined, onOk: () => draft && commit(draft), okDisabled: !draft })}
    </List>
  )

  return popup.render(trigger, panel, { className: 'lark-picker-dropdown', onMouseDown: preventBlur, onBlur })
}
