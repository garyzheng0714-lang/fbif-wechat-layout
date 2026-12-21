import { isImeEvent } from '../../useInputWidth'
import dayjs, { type Dayjs } from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat.js'
import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { useControlled } from '../../useControlled'
import { Button } from '../button/Button'
import { useFieldSize } from '../form/sizeContext'
import { List } from '../list/List'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Panel } from './Panel'
import { pickerTrigger } from './trigger'

dayjs.extend(customParseFormat)

export interface DatePickerProps extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline'> {
  value?: Date | null
  defaultValue?: Date | null
  onChange?: (date: Date | null, text: string) => void
  placeholder?: string
  format?: string
  allowClear?: boolean
  disabled?: boolean
  disabledDate?: (date: Date) => boolean
  size?: 'sm' | 'md' | 'lg'
  error?: boolean
  today?: Date
  weekStart?: 0 | 1
  placement?: 'bottomLeft' | 'topLeft'
  id?: string
  className?: string
  style?: CSSProperties
}

const preventBlur = (e: MouseEvent) => e.preventDefault()

export function DatePicker({
  id,
  value: valueProp,
  defaultValue = null,
  onChange,
  placeholder = '请选择日期',
  format = 'YYYY-MM-DD',
  allowClear = true,
  disabled = false,
  disabledDate,
  size: sizeProp,
  error = false,
  today: todayProp,
  weekStart = 1,
  placement = 'bottomLeft',
  className,
  style,
  ...control
}: DatePickerProps) {
  const size = useFieldSize(sizeProp)
  const [value, setValue] = useControlled<Date | null>(valueProp, defaultValue)
  const today = dayjs(todayProp).startOf('day')
  const selected = value ? dayjs(value) : null
  const [typing, setTyping] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  const [view, setView] = useState(() => (selected ?? today).startOf('month'))
  const inputRef = useRef<HTMLInputElement>(null)
  const pendingClear = useRef(false)

  const popup = usePopup({
    ...control,
    onOpenChange: (next) => {
      if (!next) finishTyping()
      control.onOpenChange?.(next)
    },
    disabled,
    prefix: 'lark-picker',
    motion: 'ud-slide-up',
    placement,
    gap: 4,
    openClass: false,
    unmountOnExit: true,
  })
  const open = popup.open
  const look = (focused || open) && !disabled

  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setView((selected ?? today).startOf('month'))
  }

  const latest = useRef(value)
  latest.current = value
  const isDisabled = (d: Dayjs) => disabledDate?.(d.toDate()) ?? false
  const commit = (d: Dayjs | null, text: string | null = null) => {
    pendingClear.current = false
    setTyping(text)
    const next = d?.startOf('day') ?? null
    const prev = latest.current ? dayjs(latest.current) : null
    if (next ? prev?.isSame(next, 'day') : !prev) return
    latest.current = next?.toDate() ?? null
    setValue(latest.current)
    onChange?.(latest.current, next?.format(format) ?? '')
  }
  const pick = (d: Dayjs) => {
    if (isDisabled(d)) return
    commit(d)
    popup.setOpen(false)
  }
  const parse = (text: string) => {
    const d = dayjs(text, format, true)
    return d.isValid() && !isDisabled(d) ? d : null
  }
  const finishTyping = () => {
    if (pendingClear.current && allowClear) commit(null)
    else setTyping(null)
    pendingClear.current = false
  }

  const panelRef = useRef<HTMLDivElement>(null)
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeEvent(e)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (typing !== null) {
        finishTyping()
        popup.setOpen(false)
      } else popup.setOpen(!open)
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (open) panelRef.current?.querySelector<HTMLElement>('[data-cell][tabindex="0"]')?.focus()
      else popup.setOpen(true)
    }
  }
  const onBlur = (e: FocusEvent) => {
    if (popup.contains(e.relatedTarget)) return
    setFocused(false)
    finishTyping()
    popup.setOpen(false)
  }

  const showClear = allowClear && !!selected && !disabled

  const trigger = pickerTrigger({
    kind: 'dateInput',
    size,
    active: look,
    disabled,
    error,
    className,
    style,
    showClear,
    onClear: () => {
      commit(null)
      popup.setOpen(false)
    },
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
        value={typing ?? selected?.format(format) ?? ''}
        placeholder={placeholder}
        aria-label={placeholder}
        disabled={disabled}
        autoComplete="off"
        onChange={(e) => {
          const text = e.target.value
          if (!open) popup.setOpen(true)
          const d = parse(text)
          if (!d) {
            pendingClear.current = text === ''
            setTyping(text)
            return
          }
          commit(d, text)
          setView(d.startOf('month'))
        }}
        onKeyDown={onKeyDown}
        onFocus={() => setFocused(true)}
        onBlur={onBlur}
      />
    ),
  })

  const todayDisabled = isDisabled(today)

  const panel = (
    <List ref={panelRef}
      className="lark-picker__list__box"
      style={{
        maxWidth: 'var(--lark-popup-max-width, calc(100vw - 16px))',
        maxHeight: 'var(--lark-popup-max-height, calc(100dvh - 16px))',
        overflow: 'auto',
      }}
    >
      <Panel
        view={view}
        onView={setView}
        today={today}
        weekStart={weekStart}
        isDisabled={isDisabled}
        look={(d) => ({ selected: !!selected?.isSame(d, 'day') })}
        onPick={pick}
      />
      <div className="lark-picker__footer lark-picker__footer-container">
        <div className="lark-picker__footer__date">
          <Button variant="text" color="primary" disabled={todayDisabled} onClick={() => pick(today)}>
            今天
          </Button>
        </div>
      </div>
    </List>
  )

  return popup.render(trigger, panel, { className: 'lark-picker-dropdown', onMouseDown: preventBlur, onBlur })
}
