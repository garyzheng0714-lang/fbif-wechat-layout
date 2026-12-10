import dayjs, { type Dayjs } from 'dayjs'
import customParseFormat from 'dayjs/plugin/customParseFormat.js'
import { useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent } from 'react'
import { useControlled } from '../../useControlled'
import { Button } from '../button/Button'
import { List } from '../list/List'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Panel } from './Panel'
import { pickerTrigger } from './trigger'

dayjs.extend(customParseFormat)

export interface DatePickerProps extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline'> {
  /** 选中的日期，null 是没选。不写就自己管。 */
  value?: Date | null
  defaultValue?: Date | null
  /** 选了、清空了、手打出一个合法日期时调用：日期（当天零点）和按 format 写出来的字。 */
  onChange?: (date: Date | null, text: string) => void
  placeholder?: string
  /** 框里日期的写法，也是手打时认的写法，默认 YYYY-MM-DD（写法同 dayjs）。 */
  format?: string
  /** 有值时鼠标移上去，日历图标换成清空的叉，默认有。 */
  allowClear?: boolean
  disabled?: boolean
  /** 哪些日子不能选（灰掉、点不动）。 */
  disabledDate?: (date: Date) => boolean
  size?: 'sm' | 'md' | 'lg'
  /** 出错的红框。 */
  error?: boolean
  /** 把哪天当今天（圈出来、底下“今天”按钮选它），默认本机今天。用服务器时间时传进来。 */
  today?: Date
  /** 日历往哪边弹，默认朝下；那边放不下时自动翻到另一边。 */
  placement?: 'bottomLeft' | 'topLeft'
  /** 给里面真正的输入框的 id：表单的标签点了能聚焦到它、出错能跳到它。放在表单项里时表单会自己传。 */
  id?: string
  className?: string
  style?: CSSProperties
}

const preventBlur = (e: MouseEvent) => e.preventDefault()

/**
 * 日期选择：点框在下面（放不下就在上面）弹出日历，选一天就关上。
 * 能翻月、点头上的年月进选年选月、点“今天”、手打日期、清空，按退出键或点外面关上。
 */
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
  size = 'md',
  error = false,
  today: todayProp,
  placement = 'bottomLeft',
  className,
  style,
  ...control
}: DatePickerProps) {
  const [value, setValue] = useControlled<Date | null>(valueProp, defaultValue)
  const today = dayjs(todayProp).startOf('day')
  const selected = value ? dayjs(value) : null
  // 手打到一半的字；null 表示框里显示选中的日期
  const [typing, setTyping] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  // 日历正显示哪个月（取当月 1 号）
  const [view, setView] = useState(() => (selected ?? today).startOf('month'))
  const inputRef = useRef<HTMLInputElement>(null)

  const popup = usePopup({
    ...control,
    onOpenChange: (next) => {
      // 关上时手打的字收尾
      if (!next) finishTyping()
      control.onOpenChange?.(next)
    },
    disabled,
    prefix: 'lark-picker',
    motion: 'ud-slide-up',
    placement,
    // 弹出层离框多远：飞书这一处没量到位置，照下拉选择量到的 4
    gap: 4,
    openClass: false,
    // 飞书样式表里没有日历的 -hidden 规则，关上后不留在页面上
    unmountOnExit: true,
  })
  const open = popup.open
  const look = (focused || open) && !disabled

  // 每次真打开（点开的、外面传开的都算）：翻到这时选中的那个月，没选就是今天那个月
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setView((selected ?? today).startOf('month'))
  }

  // 最近一次定下的值：同一次操作里关上、失焦会先后收尾两次，比它就不会重复通知
  const latest = useRef(value)
  latest.current = value
  const isDisabled = (d: Dayjs) => disabledDate?.(d.toDate()) ?? false
  const commit = (d: Dayjs | null) => {
    setTyping(null)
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
  // 手打的字按 format 严格认，认得出、又没被禁用才算数（打出来的当场就选上了，见输入框的 onChange）
  const parse = (text: string) => {
    const d = dayjs(text, format, true)
    return d.isValid() && !isDisabled(d) ? d : null
  }
  // 打完了（回车、离开框）：字删光了算清空，没打完的作废，框里换回选中的日期
  const finishTyping = () => {
    if (typing === '' && allowClear) commit(null)
    setTyping(null)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (typing !== null) {
        finishTyping()
        popup.setOpen(false)
      } else popup.setOpen(!open)
    } else if (e.key === 'ArrowDown' && !open) {
      e.preventDefault()
      popup.setOpen(true)
    }
  }
  // 框和日历算一整块：焦点在两者之间挪不管，挪到外面才收尾、关上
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
      // 点框里任何地方都把焦点给输入框、打开日历；点着已经拿焦点的框不让它先失焦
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
          setTyping(text)
          if (!open) popup.setOpen(true)
          const d = parse(text)
          if (!d) return
          commit(d)
          setTyping(text)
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
    <List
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

  // 在日历上按下鼠标时焦点留在框里；键盘把焦点挪进日历（比如 Tab 到翻月的箭头上）也不算离开
  return popup.render(trigger, panel, { className: 'lark-picker-dropdown', onMouseDown: preventBlur, onBlur })
}
