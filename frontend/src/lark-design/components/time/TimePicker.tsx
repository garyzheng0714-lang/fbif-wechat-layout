import { isImeEvent } from '../../useInputWidth'
import { Clock } from '../../icons'
import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { useControlled } from '../../useControlled'
import { useFieldSize } from '../form/sizeContext'
import { List } from '../list/List'
import { pickerTrigger } from '../picker/trigger'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { formatTime, now, parseTime, snap, TimePanel, timeFooter, unitsOf, type TimeSteps, type TimeValue } from './TimePanel'

export interface TimePickerProps extends TimeSteps, Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline'> {
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  format?: string
  placeholder?: string
  allowClear?: boolean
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

export function TimePicker({
  value: valueProp,
  defaultValue = '',
  onChange,
  format = 'HH:mm:ss',
  placeholder = '请选择时间',
  allowClear = true,
  showNow = true,
  disabled = false,
  size: sizeProp,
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
  const size = useFieldSize(sizeProp)
  const [value, setValue] = useControlled(valueProp, defaultValue, onChange)
  const units = unitsOf(format)
  const steps = { hourStep, minuteStep, secondStep }
  const [draft, setDraft] = useState<TimeValue | null>(() => parseTime(value, format))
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

  const panelRef = useRef<HTMLDivElement>(null)
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeEvent(e)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!open) return popup.setOpen(true)
      if (typing !== null && !typing.trim()) return allowClear ? commit(null) : popup.setOpen(false)
      if (draft) commit(draft)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (open) panelRef.current?.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus()
      else popup.setOpen(true)
    }
  }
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
    <List ref={panelRef} className="lark-picker__list__box lark-time-panel-box" style={{ maxHeight: 'var(--lark-popup-max-height, calc(100dvh - 16px))', overflow: 'auto', padding: 0 }}>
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
