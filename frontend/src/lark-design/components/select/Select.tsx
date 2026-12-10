import { Check, ChevronDown } from 'lucide-react'
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { useVirtual, spacerStyle } from '../../useVirtual'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { canUnmountLabel, moveKey, scrollIntoContainer, usePopupListRef, type PopupListMemory } from '../../useListNav'
import { iconNode } from '../icon/icon'
import { Overflow } from '../overflow/Overflow'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Tag } from '../tag/Tag'
import { LIST_GLIDE, useGlide } from '../../useGlide'

// 亮着的那项的灰底：整列共用一块，换项时滑过去（src/useGlide.tsx，老组件库的做法）
const GLIDE = { ...LIST_GLIDE, tag: 'div' } as const
// 飞书下拉列表默认最高 256（约 8 项），超出在框内滚动；空间更紧时还会按 --lark-popup-max-height 收窄，绝不撑满整屏
const DEFAULT_LIST_HEIGHT = 256

export interface SelectOption {
  value: string
  label: ReactNode
  /** label 不是纯文字（比如带头像）时给：打字筛选按它比。 */
  text?: string
  disabled?: boolean
}

interface SelectBase extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'> {
  options: SelectOption[]
  /** 没选时显示的灰字。 */
  placeholder?: ReactNode
  /** 能在框里打字筛选项。多选时总是能打字。 */
  showSearch?: boolean
  /** 显示右边的小箭头，默认显示。 */
  showArrow?: boolean
  size?: 'sm' | 'md' | 'lg'
  /** 边框：普通、无边框、只有下划线。 */
  border?: 'normal' | 'noborder' | 'underlined'
  disabled?: boolean
  /** 出错的红框。 */
  error?: boolean
  /** 一打开就高亮的项（键盘上下键走的那种高亮），默认是选中的那项。 */
  defaultActiveValue?: string
  /** 一挂上就把焦点给框（服务端渲染时也按拿着焦点的样子出）。 */
  autoFocus?: boolean
  /** 下拉列表的最大高度（像素），默认 256，超出在列表内滚动；屏幕剩余空间更小时还会自动收窄。 */
  listHeight?: number
  /** 给里面真正的输入框的 id：表单的标签点了能聚焦到它、出错能跳到它。放在表单项里时表单会自己传。 */
  id?: string
  className?: string
  style?: CSSProperties
}

interface SingleProps extends SelectBase {
  multiple?: false
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
}

interface MultipleProps extends SelectBase {
  /** 多选：选中的项变成框里的小标签，点标签上的叉去掉。 */
  multiple: true
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[]) => void
}

export type SelectProps = SingleProps | MultipleProps

const textOf = (o: SelectOption) => o.text ?? (typeof o.label === 'string' || typeof o.label === 'number' ? String(o.label) : o.value)
const toArray = (v: string | string[] | undefined) => (v === undefined ? undefined : Array.isArray(v) ? v : [v])

/**
 * 下拉选择：点开在框下面弹出一列选项，选中的打勾。默认只读（只能点选），showSearch 能打字筛选，multiple 多选。
 * 弹出的列表最窄和框一样宽。
 */
export function Select(props: SelectProps) {
  const { options, placeholder, showArrow = true, size = 'md', border = 'normal', disabled = false, error = false, defaultActiveValue, autoFocus = false, listHeight = DEFAULT_LIST_HEIGHT, className, style } = props
  const multiple = props.multiple === true
  const searchable = multiple || props.showSearch === true
  const [values, setValues] = useControlled<string[]>(toArray(props.value), toArray(props.defaultValue) ?? [], (next) =>
    multiple ? (props.onChange as MultipleProps['onChange'])?.(next) : (props.onChange as SingleProps['onChange'])?.(next[0] ?? ''),
  )
  const [search, setSearch] = useState('')
  // 关上后列表照关上那一刻打的字筛（rc-select 关着时也不更新列表），输入框照样清空：
  // 不然退场动画途中列表变回全部选项，鼠标底下换了一个人。飞书样式表给这层写了 pointer-events: auto !important，退场途中照样点得到
  const [frozen, setFrozen] = useState('')
  // 聚焦的样子跟着真实的焦点走（飞书也是）：列表关了焦点还在框上，照样挂着
  const [focused, setFocused] = useState(autoFocus && !disabled)
  // 打开时高亮指定的那项，没指定就是选中的那项
  const firstActive = () => defaultActiveValue ?? values[0] ?? options.find((o) => !o.disabled)?.value
  const [active, setActive] = useState<string | undefined>(() => ((props.open ?? props.defaultOpen) && !disabled ? firstActive() : undefined))
  const inputRef = useRef<HTMLInputElement>(null)

  const release = useMemo(() => options.every((o) => canUnmountLabel(o.label)), [options])
  const memory = useRef<PopupListMemory>({})
  const popup = usePopup({
    unmountOnExit: release && 'after-exit',
    open: props.open,
    defaultOpen: props.defaultOpen,
    onOpenChange: props.onOpenChange,
    inline: props.inline,
    container: props.container,
    disabled,
    prefix: 'lark-select__dropdown',
    motion: 'ud-slide-up',
    placement: 'bottomLeft',
    gap: 4,
    matchWidth: true,
    openClass: false,
  })
  const open = popup.open
  // 一开一关都在这里收拾，开关由外面管（open 从外面传）时也一样：打开时定高亮的项，关上时清掉打的字和高亮
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setActive(firstActive())
    else {
      setFrozen(search)
      setSearch('')
      setActive(undefined)
    }
  }

  const query = open ? search : frozen
  const shown = useMemo(() => {
    const needle = query.toLowerCase()
    return needle ? options.filter((o) => textOf(o).toLowerCase().includes(needle)) : options
  }, [options, query])
  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options])
  const selected = values.map((v) => byValue.get(v)).filter((o): o is SelectOption => o !== undefined)
  const selectedSet = new Set(values)
  const nav = useMemo(() => shown.map((o) => ({ key: o.value, disabled: o.disabled })), [shown])
  const win = useVirtual(shown.length, 32, { gap: 1, height: listHeight })
  const glide = useGlide(GLIDE)
  const attachVirtual = win.ref
  const attachGlide = glide.ref
  const menuEl = useRef<HTMLDivElement | null>(null)
  const pendingScroll = useRef<string | undefined>(undefined)
  const attachMenu = useCallback(
    (node: HTMLDivElement | null) => {
      menuEl.current = node
      attachVirtual?.(node)
      attachGlide(node)
    },
    [attachVirtual, attachGlide],
  )
  const menuRef = usePopupListRef(memory.current, attachMenu)
  const listId = useId()
  const accessibleWindow = options.length >= 40
  const activeIndex = useMemo(() => shown.findIndex((o) => o.value === active), [active, shown])
  const { reveal } = win
  const previousSearch = useRef(search)
  const wasOpenForScroll = useRef(false)
  useLayoutEffect(() => {
    const filtered = search !== previousSearch.current
    previousSearch.current = search
    const justOpened = open && !wasOpenForScroll.current
    wasOpenForScroll.current = open
    if (!open) {
      pendingScroll.current = undefined
      return
    }
    if (win.enabled) {
      if (win.ready && (filtered || memory.current.top === undefined)) reveal(Math.max(0, activeIndex))
      return
    }
    // 少于 40 项走原生滚动时，用键盘移动高亮或首次打开停在靠后的选中项，也要把该项滚进可视区（鼠标悬停不滚）
    const target = pendingScroll.current ?? (filtered || (justOpened && memory.current.top === undefined) ? active : undefined)
    pendingScroll.current = undefined
    if (target === undefined || !menuEl.current) return
    const idx = shown.findIndex((o) => o.value === target)
    if (idx < 0) return
    scrollIntoContainer(menuEl.current, menuEl.current.querySelectorAll<HTMLElement>('.lark-select__list__item')[idx] ?? null)
  }, [open, search, shown, active, activeIndex, win.ready, win.enabled, reveal]) // 鼠标移过行时不改变滚动位置。

  const pick = (o: SelectOption) => {
    if (o.disabled) return
    if (multiple) {
      setValues(values.includes(o.value) ? values.filter((v) => v !== o.value) : [...values, o.value])
      setSearch('')
    } else {
      if (values[0] !== o.value) setValues([o.value])
      popup.setOpen(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) return popup.setOpen(true)
      const next = moveKey(nav, active, e.key === 'ArrowDown' ? 'next' : 'prev')
      if (next !== undefined) {
        setActive(next)
        if (win.enabled) reveal(shown.findIndex((o) => o.value === next))
        else pendingScroll.current = next
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const o = shown.find((x) => x.value === active && !x.disabled)
      if (open && o) pick(o)
      else popup.setOpen(!open)
    } else if (e.key === 'Backspace' && multiple && !search && values.length) {
      setValues(values.slice(0, -1))
    }
  }

  const input = (
    <input
      id={props.id}
      ref={inputRef}
      className={cx('lark-native-input', 'lark-select__selector__search__input', searchable && focused && 'lark-select__selector__search__input-inputting')}
      type="search"
      role="combobox"
      aria-expanded={accessibleWindow ? open : undefined}
      aria-controls={accessibleWindow && open ? listId : undefined}
      aria-activedescendant={accessibleWindow && open && activeIndex >= win.start && activeIndex < win.end ? `${listId}-${activeIndex}` : undefined}
      readOnly={!searchable}
      disabled={disabled}
      autoFocus={autoFocus}
      autoComplete="off"
      value={search}
      onChange={(e) => {
        setSearch(e.target.value)
        if (!open) popup.setOpen(true)
      }}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        // 跨源 iframe（如飞书多维表格应用）或后台窗口里点开下拉时，Chromium 会在 mousedown 后补发一次窗口级失焦
        //（relatedTarget 为空且 document.activeElement 仍停在这个输入框上）：并非焦点移到了别处，不收起下拉
        if (!e.relatedTarget && document.activeElement === e.currentTarget) return
        setFocused(false)
        popup.setOpen(false)
      }}
    />
  )

  // 多选时输入框跟着打的字变宽：旁边藏着一个一样字号的量字用的 span
  const measureRef = useRef<HTMLSpanElement>(null)
  const [inputWidth, setInputWidth] = useState(6)
  useLayoutEffect(() => {
    if (!multiple || !measureRef.current) return
    // 量出来的字宽再留 2 像素放光标（推测，飞书量到的是 3.79 宽的字配 6 宽的框）
    setInputWidth(Math.ceil(measureRef.current.getBoundingClientRect().width) + 2)
  }, [multiple, search])

  const content = multiple ? (
    <>
      {!selected.length && !search && <div className="lark-select__selector__placeholder lark-textOverflow">{placeholder}</div>}
      <Overflow
        className="lark-select__selector__search"
        items={selected}
        itemKey={(o) => o.value}
        renderItem={(o) => (
          <div>
            <Tag
              variant="select"
              className="lark-select__selector__tag"
              closable={!disabled}
              disabled={disabled}
              onMouseDown={(e) => {
                // 点标签（和上面的叉）不抢焦点、不开关下拉
                e.preventDefault()
                e.stopPropagation()
              }}
              onClose={(e) => {
                e.stopPropagation()
                setValues(values.filter((v) => v !== o.value))
              }}
            >
              {o.label}
            </Tag>
          </div>
        )}
        suffixClassName="lark-select__selector__search__suffix"
        suffixStyle={{ maxWidth: '100%' }}
        suffix={
          <span className="lark-select__selector__search__input_container" style={{ width: inputWidth }}>
            {input}
            <span ref={measureRef} className="lark-select__selector__search__measure" aria-hidden="true">
              {search || ' '}
            </span>
          </span>
        }
      />
    </>
  ) : (
    <>
      {selected[0] && !search ? (
        <div className={cx('lark-select__selector__selectItem', 'lark-textOverflow', searchable && focused && 'lark-select__selector__selectItem-inputting')}>
          {selected[0].label}
        </div>
      ) : (
        !selected[0] && !search && <div className="lark-select__selector__placeholder lark-textOverflow">{placeholder}</div>
      )}
      <div className="lark-select__selector__search">{input}</div>
    </>
  )

  const trigger = (
    <div className={cx('lark-select', focused && 'lark-select--focus', className)} style={style}>
      <div
        className={cx(
          'lark-select__selector',
          `lark-select__selector-border-${border}`,
          `lark-select__selector-${size}`,
          !showArrow && 'lark-select__selector-hide-arrow',
          selected.length > 0 && 'lark-select__selector-not-empty',
          !searchable && 'lark-select__selector-readOnly',
          multiple && 'lark-select__selector-multiple',
          focused && 'lark-select__selector-focus',
          open && 'lark-select__selector-open',
          disabled && 'lark-select__selector-disabled',
          error && 'lark-select__selector-error',
        )}
        // 多选时框最高 188，再多的标签在框里滚（飞书写在元素上）
        style={multiple ? { maxHeight: 188 } : undefined}
        onMouseDown={(e) => {
          // 点框里任何地方都把焦点给输入框；点着已经拿焦点的框不让它先失焦
          if (disabled) return
          if (e.target !== inputRef.current) e.preventDefault()
          inputRef.current?.focus()
          popup.setOpen(searchable ? true : !open)
        }}
      >
        <div className="lark-select__selector__content">{content}</div>
        {showArrow && <div className="lark-select__selector__arrow">{iconNode(<ChevronDown />)}</div>}
      </div>
    </div>
  )

  return popup.render(
    trigger,
    <div className="lark-select__list">
      <div
        ref={menuRef}
        id={accessibleWindow ? listId : undefined}
        role={accessibleWindow ? 'listbox' : undefined}
        aria-multiselectable={accessibleWindow && multiple ? true : undefined}
        className="lark-select__list__menu"
        style={{
          boxSizing: 'border-box',
          maxHeight: `min(${listHeight}px, calc(var(--lark-popup-max-height, ${listHeight + 2}px) - 2px))`,
          overflowX: 'hidden',
          overflowY: 'auto',
          ...(win.enabled ? { overflowAnchor: 'none' } : null),
        }}
      >
        {glide.layer}
        {win.before > 0 && <div aria-hidden="true" style={spacerStyle(win.before)} />}
        {shown.length ? (
          shown.slice(win.start, win.end).map((o, i) => {
            const isSelected = selectedSet.has(o.value)
            const isActive = active === o.value
            return (
              <div
                key={o.value}
                data-lark-index={win.enabled ? win.start + i : undefined}
                id={accessibleWindow ? `${listId}-${win.start + i}` : undefined}
                role={accessibleWindow ? 'option' : undefined}
                aria-posinset={accessibleWindow ? win.start + i + 1 : undefined}
                aria-setsize={accessibleWindow ? shown.length : undefined}
                aria-selected={accessibleWindow ? isSelected : undefined}
                aria-disabled={accessibleWindow ? o.disabled : undefined}
                className={cx(
                  'lark-select__list__item',
                  isSelected && 'lark-select__list__item-selected',
                  isActive && 'lark-select__list__item-active',
                  o.disabled && 'lark-select__list__item-disabled',
                  o.disabled && isActive && 'lark-select__list__item-disabled-active',
                )}
                data-glide={isActive && !o.disabled ? 'hover' : undefined}
                onMouseEnter={() => setActive(o.value)}
                onClick={() => pick(o)}
              >
                <div className="lark-select__list__item__content lark-textOverflow">{o.label}</div>
                <div className="lark-select__list__item__check">{isSelected && iconNode(<Check />)}</div>
              </div>
            )
          })
        ) : (
          <div className="lark-select__list__empty">没有匹配的选项</div>
        )}
        {win.after > 0 && <div aria-hidden="true" style={spacerStyle(win.after)} />}
      </div>
    </div>,
    // 在列表上按下鼠标时焦点留在框里；宽度也不超出视口可用范围
    {
      style: { maxWidth: 'var(--lark-popup-max-width, calc(100vw - 16px))' },
      onMouseDown: (e) => e.preventDefault(),
    },
  )
}
