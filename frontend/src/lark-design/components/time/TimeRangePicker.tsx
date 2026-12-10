import { Clock } from 'lucide-react'
import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { useControlled } from '../../useControlled'
import { List } from '../list/List'
import { pickerTrigger } from '../picker/trigger'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { compare, formatTime, parseTime, TimePanel, timeFooter, unitsOf, type TimeSteps, type TimeValue } from './TimePanel'

export interface TimeRangePickerProps extends TimeSteps, Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline'> {
  /** 选中的一段：开始、结束两个按 format 写的字，null 是没选。不写就自己管。 */
  value?: [string, string] | null
  defaultValue?: [string, string] | null
  /** 两头都确定了、清空时调用；结束早于开始时自动对调。 */
  onChange?: (value: [string, string] | null) => void
  format?: string
  placeholder?: [string, string]
  allowClear?: boolean
  disabled?: boolean
  size?: 'sm' | 'md' | 'lg'
  error?: boolean
  placement?: 'bottomLeft' | 'topLeft'
  id?: string
  className?: string
  style?: CSSProperties
}

type Pair = [TimeValue | null, TimeValue | null]
const preventBlur = (e: MouseEvent) => e.preventDefault()

/**
 * 时间范围选择：两个框（开始、结束）中间一条短横线，点开弹出时分秒几列。
 * 先选开始，点“确定”跳到结束，再点“确定”两头一起定下并关上；直接点哪个框就改哪一头。点外面、按退出键关上，没定下的作废。
 */
export function TimeRangePicker({
  value: valueProp,
  defaultValue = null,
  onChange,
  format = 'HH:mm:ss',
  placeholder = ['开始时间', '结束时间'],
  allowClear = true,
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
}: TimeRangePickerProps) {
  const [value, setValue] = useControlled(valueProp, defaultValue, onChange)
  const units = unitsOf(format)
  const steps = { hourStep, minuteStep, secondStep }
  const fromValue = (): Pair => (value ? [parseTime(value[0], format), parseTime(value[1], format)] : [null, null])
  const [draft, setDraft] = useState<Pair>(fromValue)
  // 正在改哪一头
  const [side, setSide] = useState<0 | 1>(0)
  const [typing, setTyping] = useState<[string | null, string | null]>([null, null])
  const [focused, setFocused] = useState(false)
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
  const [snapshot, setSnapshot] = useState({ open, format, value: value?.[0] ?? null, end: value?.[1] ?? null })
  const valueChanged = snapshot.format !== format || snapshot.value !== (value?.[0] ?? null) || snapshot.end !== (value?.[1] ?? null)
  if (open !== snapshot.open || valueChanged) {
    setSnapshot({ open, format, value: value?.[0] ?? null, end: value?.[1] ?? null })
    if (!open || valueChanged) {
      setDraft(fromValue())
      setTyping([null, null])
    }
  }

  const finish = (pair: Pair) => {
    setTyping([null, null])
    if (!pair[0] || !pair[1]) return
    const [a, b] = compare(pair[0], pair[1]) > 0 ? [pair[1], pair[0]] : [pair[0], pair[1]]
    const next: [string, string] = [formatTime(a, format), formatTime(b, format)]
    if (!value || next[0] !== value[0] || next[1] !== value[1]) setValue(next)
    popup.setOpen(false)
  }
  // 确定：这一头定下；另一头还空着就跳过去，两头都有了就一起定下
  const confirm = () => {
    if (!draft[side]) return
    const other = side === 0 ? 1 : 0
    if (!draft[other]) {
      setSide(other)
      inputs[other].current?.focus()
      return
    }
    finish(draft)
  }

  const setOne = (i: 0 | 1, t: TimeValue | null) => setDraft((d) => (i === 0 ? [t, d[1]] : [d[0], t]))

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (!open) popup.setOpen(true)
      else confirm()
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

  const shownOf = (i: 0 | 1) => typing[i] ?? (open ? (draft[i] ? formatTime(draft[i]!, format) : '') : value?.[i] ?? '')
  const input = (i: 0 | 1) => (
    <input
      id={i === 0 ? id : undefined}
      ref={inputs[i]}
      className={`lark-native-input lark-picker-input lark-picker-input-${i === 0 ? 'start' : 'end'}`}
      value={shownOf(i)}
      placeholder={placeholder[i]}
      aria-label={placeholder[i]}
      disabled={disabled}
      autoComplete="off"
      onChange={(e) => {
        const text = e.target.value
        setTyping((t) => (i === 0 ? [text, t[1]] : [t[0], text]))
        if (!open) popup.setOpen(true)
        setOne(i, parseTime(text, format))
      }}
      onKeyDown={onKeyDown}
      onFocus={() => {
        setFocused(true)
        setSide(i)
      }}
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
    icon: <Clock />,
    showClear: allowClear && !!value && !disabled,
    onClear: () => {
      setDraft([null, null])
      setValue(null)
      popup.setOpen(false)
    },
    onMouseDown: (e) => {
      if (!(e.target instanceof HTMLInputElement)) {
        e.preventDefault()
        inputs[side].current?.focus()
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

  const panel = (
    <List className="lark-picker__list__box" style={{ maxHeight: 'var(--lark-popup-max-height, calc(100dvh - 16px))', overflow: 'auto', padding: 0 }}>
      <TimePanel
        units={units}
        value={draft[side]}
        steps={steps}
        onPick={(t) => {
          setTyping([null, null])
          setOne(side, t)
        }}
      />
      {timeFooter({ onOk: confirm, okDisabled: !draft[side], okText: side === 0 && !draft[1] ? '下一步' : '确定' })}
    </List>
  )

  return popup.render(trigger, panel, { className: 'lark-picker-dropdown', onMouseDown: preventBlur, onBlur })
}
