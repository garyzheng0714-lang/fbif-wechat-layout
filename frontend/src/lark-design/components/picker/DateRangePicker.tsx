import { isImeEvent } from '../../useInputWidth'
import dayjs, { type Dayjs } from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat.js'
import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { useControlled } from '../../useControlled'
import { useMediaQuery } from '../../useMediaQuery'
import { Button } from '../button/Button'
import { useFieldSize } from '../form/sizeContext'
import { List } from '../list/List'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Space } from '../space/Space'
import { Panel, type DayLook } from './Panel'
import { pickerTrigger } from './trigger'

dayjs.extend(customParseFormat)

export interface DateRangePreset {
  label: ReactNode
  value: [Date, Date]
}

export interface DateRangePickerProps extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline'> {
  value?: [Date, Date] | null
  defaultValue?: [Date, Date] | null
  onChange?: (range: [Date, Date] | null, text: [string, string]) => void
  placeholder?: [string, string]
  format?: string
  presets?: DateRangePreset[]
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

type Ends = [Dayjs | null, Dayjs | null]
type Range = [Dayjs, Dayjs]
type Typing = [string | null, string | null]
const NOT_TYPING: Typing = [null, null]

const preventBlur = (e: MouseEvent) => e.preventDefault()
const order = (a: Dayjs, b: Dayjs): Range => (a.isAfter(b, 'day') ? [b, a] : [a, b])
const sameRange = (a: Range | null, b: Range | null) => (a && b ? a[0].isSame(b[0], 'day') && a[1].isSame(b[1], 'day') : a === b)
const within = (d: Dayjs, [lo, hi]: Range) => !d.isBefore(lo, 'day') && !d.isAfter(hi, 'day')

export function DateRangePicker({
  id,
  value: valueProp,
  defaultValue = null,
  onChange,
  placeholder = ['开始日期', '结束日期'],
  format = 'YYYY-MM-DD',
  presets = [],
  allowClear = false,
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
}: DateRangePickerProps) {
  const size = useFieldSize(sizeProp)
  const narrow = useMediaQuery('(max-width: 639.98px)')
  const [value, setValue] = useControlled<[Date, Date] | null>(valueProp, defaultValue)
  const today = dayjs(todayProp).startOf('day')
  const range: Range | null = value ? [dayjs(value[0]).startOf('day'), dayjs(value[1]).startOf('day')] : null
  const [pickedStart, setPickedStart] = useState<Dayjs | null>(null)
  const [hover, setHover] = useState<Dayjs | null>(null)
  const [typing, setTyping] = useState<Typing>(NOT_TYPING)
  const [focused, setFocused] = useState(false)
  const [view, setView] = useState(() => (range?.[0] ?? today).startOf('month'))
  const inputs = [useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null)] as const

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

  const isDisabled = (d: Dayjs) => disabledDate?.(d.toDate()) ?? false
  const parse = (text: string) => {
    const d = dayjs(text, format, true)
    return d.isValid() && !isDisabled(d) ? d : null
  }
  const base: Ends = pickedStart ? [pickedStart, null] : range ?? [null, null]
  const end = (side: 0 | 1) => typing[side] === null ? base[side] : parse(typing[side])
  const ends: Ends = [end(0), end(1)]
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setView((ends[0] ?? ends[1] ?? today).startOf('month'))
    else {
      setPickedStart(null)
      setHover(null)
      setTyping(NOT_TYPING)
    }
  }

  const selectable = ([lo, hi]: Range) => !isDisabled(lo) && !isDisabled(hi)
  const latest = useRef(range)
  latest.current = range
  const commit = (next: Range | null) => {
    const r = next && order(next[0].startOf('day'), next[1].startOf('day'))
    if (r && !selectable(r)) return false
    if (!sameRange(latest.current, r)) {
      latest.current = r
      const dates: [Date, Date] | null = r && [r[0].toDate(), r[1].toDate()]
      setValue(dates)
      onChange?.(dates, r ? [r[0].format(format), r[1].format(format)] : ['', ''])
    }
    setPickedStart(null)
    setTyping(NOT_TYPING)
    return true
  }

  const anchor = ends[0] && !ends[1] ? ends[0] : !ends[0] && ends[1] ? ends[1] : null
  const pick = (d: Dayjs) => {
    if (isDisabled(d)) return
    if (!anchor || isDisabled(anchor)) {
      setTyping(NOT_TYPING)
      setPickedStart(d)
      return
    }
    if (commit([anchor, d])) popup.setOpen(false)
  }
  const choose = (r: Range) => {
    if (commit(r)) popup.setOpen(false)
  }

  const onType = (side: 0 | 1, text: string) => {
    if (!open) popup.setOpen(true)
    const d = parse(text)
    const other = ends[side === 0 ? 1 : 0]
    if (d) setView(side === 0 ? d.startOf('month') : d.startOf('month').subtract(1, 'month'))
    if (d && other && commit([d, other])) return
    setTyping((t) => (side === 0 ? [text, t[1]] : [t[0], text]))
  }
  const shown = (side: 0 | 1) => typing[side] ?? ends[side]?.format(format) ?? ''

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeEvent(e)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      const wasTyping = typing.some((t) => t !== null)
      if (wasTyping) setTyping(NOT_TYPING)
      popup.setOpen(wasTyping ? false : !open)
    } else if (e.key === 'ArrowDown' && !open) {
      e.preventDefault()
      popup.setOpen(true)
    }
  }
  const onBlur = (e: FocusEvent) => {
    if (popup.contains(e.relatedTarget)) return
    setFocused(false)
    popup.setOpen(false)
  }

  const input = (side: 0 | 1) => (
    <input
      id={side === 0 ? id : undefined}
      ref={inputs[side]}
      className={`lark-native-input lark-picker-input lark-picker-input-${side === 0 ? 'start' : 'end'}`}
      value={shown(side)}
      placeholder={placeholder[side]}
      aria-label={placeholder[side]}
      disabled={disabled}
      autoComplete="off"
      onChange={(e) => onType(side, e.target.value)}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={onBlur}
    />
  )

  const trigger = pickerTrigger({
    kind: 'rangeInput',
    size,
    active: (focused || open) && !disabled,
    disabled,
    error,
    className,
    style,
    showClear: allowClear && !!range && !disabled,
    onClear: () => {
      commit(null)
      popup.setOpen(false)
    },
    onMouseDown: (e) => {
      if (!(e.target instanceof HTMLInputElement)) {
        e.preventDefault()
        inputs[0].current?.focus()
      }
      popup.setOpen(true)
    },
    children: (
      <>
        {input(0)}
        <div className="lark-picker-rangeInput-seperator">
          <div className="lark-picker-seperator" />
        </div>
        {input(1)}
      </>
    ),
  })

  const preview = anchor && hover ? order(anchor, hover) : null
  const look = (d: Dayjs, inView: boolean): DayLook => {
    if (!inView) return {}
    if (ends[0] && ends[1]) {
      const r = ends as Range
      return { selected: d.isSame(r[0], 'day') || d.isSame(r[1], 'day'), range: within(d, r) }
    }
    return { selected: !!anchor?.isSame(d, 'day'), preview: !!preview && within(d, preview) }
  }
  const panelProps = { today, weekStart, isDisabled, look, onPick: pick, onHover: setHover }

  const panel = (
    <List
      className="lark-picker__list__box"
      style={{
        maxWidth: 'var(--lark-popup-max-width, calc(100vw - 16px))',
        maxHeight: 'var(--lark-popup-max-height, calc(100dvh - 16px))',
        overflow: 'auto',
      }}
    >
      <div className="lark-picker-panels" onMouseLeave={() => setHover(null)}>
        {narrow ? (
          <Panel {...panelProps} side={0} singleNav view={view} onView={setView} />
        ) : (
          <>
            <Panel {...panelProps} side={0} view={view} onView={setView} />
            <Panel {...panelProps} side={1} view={view.add(1, 'month')} onView={(v) => setView(v.subtract(1, 'month'))} />
          </>
        )}
      </div>
      {presets.length > 0 && (
        <div className="lark-picker__footer">
          <div className="lark-picker__footer__range">
            <Space inline>
              {presets.map((p, i) => {
                const r = order(dayjs(p.value[0]).startOf('day'), dayjs(p.value[1]).startOf('day'))
                return (
                  <Button
                    key={i}
                    variant="text"
                    color="primary"
                    className="lark-picker__footer__range__preset-btn"
                    selected={sameRange(range, r)}
                    disabled={!selectable(r)}
                    onClick={() => choose(r)}
                  >
                    {p.label}
                  </Button>
                )
              })}
            </Space>
            <div style={{ flexGrow: 1, flexShrink: 1, flexBasis: '0%' }} />
          </div>
        </div>
      )}
    </List>
  )

  return popup.render(trigger, panel, { className: 'lark-picker-dropdown', onMouseDown: preventBlur, onBlur })
}
