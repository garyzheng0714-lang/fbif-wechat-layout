import dayjs, { type Dayjs } from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat.js'
import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { useControlled } from '../../useControlled'
import { Button } from '../button/Button'
import { List } from '../list/List'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Space } from '../space/Space'
import { Panel, type DayLook } from './Panel'
import { pickerTrigger } from './trigger'

dayjs.extend(customParseFormat)

/** 底下一排快捷项里的一项：点了直接选上这段、关上日历。这段的头或尾那天不能选，这项就是禁用的。 */
export interface DateRangePreset {
  label: ReactNode
  value: [Date, Date]
}

export interface DateRangePickerProps extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline'> {
  /** 选中的一段（头尾两天，都算在里面），null 是没选。不写就自己管。 */
  value?: [Date, Date] | null
  defaultValue?: [Date, Date] | null
  /** 定下一段、清空时调用：头尾两天（早的在前，都是当天零点）和按 format 写出来的字。受控时框里显示的是外面传回来的 value。 */
  onChange?: (range: [Date, Date] | null, text: [string, string]) => void
  /** 两个框里没值时的灰字。 */
  placeholder?: [string, string]
  /** 框里日期的写法，也是手打时认的写法，默认 YYYY-MM-DD（写法同 dayjs）。 */
  format?: string
  /** 底下一排快捷项，比如近 7 天、本月。不给就没有底下那一排。 */
  presets?: DateRangePreset[]
  /** 有值时鼠标移上去，日历图标换成清空的叉。飞书量到的没有，默认不带。 */
  allowClear?: boolean
  disabled?: boolean
  /** 哪些日子不能选（灰掉、点不动）。头或尾落在这种日子上的一段选不了，中间夹着的不管：点日历、点快捷项、手打都一样。 */
  disabledDate?: (date: Date) => boolean
  size?: 'sm' | 'md' | 'lg'
  /** 出错的红框。 */
  error?: boolean
  /** 把哪天当今天（圈出来），默认本机今天。用服务器时间时传进来。 */
  today?: Date
  /** 日历往哪边弹，默认朝下；那边放不下时自动翻到另一边。 */
  placement?: 'bottomLeft' | 'topLeft'
  /** 给开始日期那个输入框的 id：表单的标签点了能聚焦到它。 */
  id?: string
  className?: string
  style?: CSSProperties
}

/** 两头：开始、结束，没定的是 null。 */
type Ends = [Dayjs | null, Dayjs | null]
type Range = [Dayjs, Dayjs]
/** 两个框里各自手打着的字，null 是照定下的值显示。 */
type Typing = [string | null, string | null]
const NOT_TYPING: Typing = [null, null]

const preventBlur = (e: MouseEvent) => e.preventDefault()
/** 早的在前。 */
const order = (a: Dayjs, b: Dayjs): Range => (a.isAfter(b, 'day') ? [b, a] : [a, b])
const sameRange = (a: Range | null, b: Range | null) => (a && b ? a[0].isSame(b[0], 'day') && a[1].isSame(b[1], 'day') : a === b)
const within = (d: Dayjs, [lo, hi]: Range) => !d.isBefore(lo, 'day') && !d.isAfter(hi, 'day')

/**
 * 日期范围选择：两个框（开始、结束）中间一条短横线，点开弹出两个月并排的日历。
 * 点第一下定一头，鼠标移动时预览这一段，点第二下定另一头并关上；先点的晚于后点的自动对调。
 * 底下的快捷项点了直接选上。点外面、焦点挪到外面关上（没选完的作废），按退出键关不掉（飞书就是这样）。
 */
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
  size = 'md',
  error = false,
  today: todayProp,
  placement = 'bottomLeft',
  className,
  style,
  ...control
}: DateRangePickerProps) {
  const [value, setValue] = useControlled<[Date, Date] | null>(valueProp, defaultValue)
  const today = dayjs(todayProp).startOf('day')
  const range: Range | null = value ? [dayjs(value[0]).startOf('day'), dayjs(value[1]).startOf('day')] : null
  // 只定了一头（点了第一下、手打了一头）时两头定到哪了；null 是没在选，就是定下的那段
  const [draft, setDraft] = useState<Ends | null>(null)
  // 只定了一头时鼠标停在哪天（预览）
  const [hover, setHover] = useState<Dayjs | null>(null)
  const [typing, setTyping] = useState<Typing>(NOT_TYPING)
  const [focused, setFocused] = useState(false)
  // 左边那块日历显示哪个月（当月 1 号），右边那块是下个月
  const [view, setView] = useState(() => (range?.[0] ?? today).startOf('month'))
  const inputs = [useRef<HTMLInputElement>(null), useRef<HTMLInputElement>(null)] as const

  const popup = usePopup({
    ...control,
    disabled,
    prefix: 'lark-picker',
    motion: 'ud-slide-up',
    placement,
    // 弹出层离框多远：范围甲量到框底 220、日历顶 224
    gap: 4,
    // 开着时框上不挂 -open（量到的）
    openClass: false,
    // 飞书样式表里没有日历的 -hidden 规则，关上后不留在页面上
    unmountOnExit: true,
    closeOnEscape: false,
  })
  const open = popup.open

  const ends: Ends = draft ?? range ?? [null, null]
  // 开关变了（自己开关的、外面传的都算）：打开时翻到这时定着的头一个月（手打着只定了一头的就是那头，都没有就是今天那个月）；
  // 关上时没选完的、打到一半的都作废
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setView((ends[0] ?? ends[1] ?? today).startOf('month'))
    else {
      setDraft(null)
      setHover(null)
      setTyping(NOT_TYPING)
    }
  }

  const isDisabled = (d: Dayjs) => disabledDate?.(d.toDate()) ?? false
  /** 这一段的头尾两天都能选（中间夹着不能选的不管，比如周末不能选时照样跨周）：点日历、点快捷项、手打都过这一道。 */
  const selectable = ([lo, hi]: Range) => !isDisabled(lo) && !isDisabled(hi)
  // 最近一次交出去的值：同一次操作里通知过就不再通知
  const latest = useRef(range)
  latest.current = range
  /**
   * 定下一段（null 是清空）：早的在前、归到当天零点；头尾有一天不能选就不收，返回 false。
   * 收了之后两个框都照定下的值显示（受控时就是外面传回来的 value），打到一半的字、只定了一头的都清掉。
   */
  const commit = (next: Range | null) => {
    const r = next && order(next[0].startOf('day'), next[1].startOf('day'))
    if (r && !selectable(r)) return false
    if (!sameRange(latest.current, r)) {
      latest.current = r
      const dates: [Date, Date] | null = r && [r[0].toDate(), r[1].toDate()]
      setValue(dates)
      onChange?.(dates, r ? [r[0].format(format), r[1].format(format)] : ['', ''])
    }
    setDraft(null)
    setTyping(NOT_TYPING)
    return true
  }

  // 只定了一头时，定了的那头
  const anchor = ends[0] && !ends[1] ? ends[0] : !ends[0] && ends[1] ? ends[1] : null
  const pick = (d: Dayjs) => {
    if (isDisabled(d)) return
    if (!anchor) {
      setTyping(NOT_TYPING)
      setDraft([d, null])
      return
    }
    if (commit([anchor, d])) popup.setOpen(false)
  }
  const choose = (r: Range) => {
    if (commit(r)) popup.setOpen(false)
  }

  // 手打的字按 format 严格认，认得出、又没被禁用才算认出一天
  const parse = (text: string) => {
    const d = dayjs(text, format, true)
    return d.isValid() && !isDisabled(d) ? d : null
  }
  // 认出一天、另一头也有：凑成完整一段交出去（不关日历）。没打完的、交不出去的字只留在这个框里；
  // 只有这一头的先当定了一头，等日历上点另一头
  const onType = (side: 0 | 1, text: string) => {
    if (!open) popup.setOpen(true)
    const d = parse(text)
    const other = ends[side === 0 ? 1 : 0]
    if (d) setView(side === 0 ? d.startOf('month') : d.startOf('month').subtract(1, 'month'))
    if (d && other && commit([d, other])) return
    setTyping((t) => (side === 0 ? [text, t[1]] : [t[0], text]))
    if (d && !other) setDraft(side === 0 ? [d, null] : [null, d])
  }
  const shown = (side: 0 | 1) => typing[side] ?? ends[side]?.format(format) ?? ''

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      // 打着字按回车：字作废、关上，框里换回定下的值；没打字就开关日历
      const wasTyping = typing.some((t) => t !== null)
      if (wasTyping) setTyping(NOT_TYPING)
      popup.setOpen(wasTyping ? false : !open)
    } else if (e.key === 'ArrowDown' && !open) {
      e.preventDefault()
      popup.setOpen(true)
    }
  }
  // 两个框和日历算一整块：焦点在里面挪（两个框之间、Tab 进日历）不管，挪到外面才关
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
      // 点在框里别处（短横线、图标）：焦点给开始那个框；点着哪个框就是哪个框。都打开日历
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

  // 日子在日历上的样子：两头都定了，这一段铺底色、两头蓝底；只定了一头，那头蓝底、到鼠标停的那天预览。别的月的日子不算
  const preview = anchor && hover ? order(anchor, hover) : null
  const look = (d: Dayjs, inView: boolean): DayLook => {
    if (!inView) return {}
    if (ends[0] && ends[1]) {
      const r = ends as Range
      return { selected: d.isSame(r[0], 'day') || d.isSame(r[1], 'day'), range: within(d, r) }
    }
    return { selected: !!anchor?.isSame(d, 'day'), preview: !!preview && within(d, preview) }
  }
  const panelProps = { today, isDisabled, look, onPick: pick, onHover: setHover }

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
        <Panel {...panelProps} side={0} view={view} onView={setView} />
        <Panel {...panelProps} side={1} view={view.add(1, 'month')} onView={(v) => setView(v.subtract(1, 'month'))} />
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
            {/* 占满右边剩下的地方（量到的） */}
            <div style={{ flexGrow: 1, flexShrink: 1, flexBasis: '0%' }} />
          </div>
        </div>
      )}
    </List>
  )

  // 在日历上按下鼠标时焦点留在框里；键盘把焦点挪进日历也不算离开
  return popup.render(trigger, panel, { className: 'lark-picker-dropdown', onMouseDown: preventBlur, onBlur })
}
