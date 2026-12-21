import { useTypedWidth } from '../../useInputWidth'
import { Check, ChevronDown } from '../../icons'
import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { spacerStyle } from '../../useVirtual'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { canUnmountLabel } from '../../useListNav'
import { usePickList } from '../../usePickList'
import { useFieldSize } from '../form/sizeContext'
import { iconNode } from '../icon/icon'
import { ClearIcon } from '../input/clearIcon'
import { Overflow } from '../overflow/Overflow'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Tag } from '../tag/Tag'

const DEFAULT_LIST_HEIGHT = 256

export interface SelectOption {
  value: string
  label: ReactNode
  text?: string
  disabled?: boolean
}

interface SelectBase extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'> {
  options: SelectOption[]
  placeholder?: ReactNode
  showSearch?: boolean
  showArrow?: boolean
  allowClear?: boolean
  size?: 'sm' | 'md' | 'lg'
  border?: 'normal' | 'noborder' | 'underlined'
  disabled?: boolean
  error?: boolean
  defaultActiveValue?: string
  autoFocus?: boolean
  listHeight?: number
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
  multiple: true
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[]) => void
}

export type SelectProps = SingleProps | MultipleProps

const textOf = (o: SelectOption) => o.text ?? (typeof o.label === 'string' || typeof o.label === 'number' ? String(o.label) : o.value)
const toArray = (v: string | string[] | undefined) => (v === undefined ? undefined : Array.isArray(v) ? v : [v])
const filterOptions = (options: readonly SelectOption[], query: string) => {
  const needle = query.toLowerCase()
  return needle ? options.filter((o) => textOf(o).toLowerCase().includes(needle)) : options
}

export function Select(props: SelectProps) {
  const { options, placeholder, showArrow = true, allowClear = false, size: sizeProp, border = 'normal', disabled = false, error = false, defaultActiveValue, autoFocus = false, listHeight = DEFAULT_LIST_HEIGHT, className, style } = props
  const size = useFieldSize(sizeProp)
  const multiple = props.multiple === true
  const searchable = multiple || props.showSearch === true
  const [values, setValues] = useControlled<string[]>(toArray(props.value), toArray(props.defaultValue) ?? [], (next) =>
    multiple ? (props.onChange as MultipleProps['onChange'])?.(next) : (props.onChange as SingleProps['onChange'])?.(next[0] ?? ''),
  )
  const [focused, setFocused] = useState(autoFocus && !disabled)
  const [hover, setHover] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const release = useMemo(() => options.every((o) => canUnmountLabel(o.label)), [options])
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
  const list = usePickList({
    items: options,
    open,
    setOpen: popup.setOpen,
    filter: filterOptions,
    preferred: defaultActiveValue ?? values[0],
    rowHeight: 32,
    gap: 4,
    listHeight,
    rowSelector: '.lark-select__list__item',
    onPick: (o) => pick(o),
  })
  const { search, shown, active, activeIndex, win, listId } = list
  const byValue = useMemo(() => new Map(options.map((o) => [o.value, o])), [options])
  const selected = values.map((v) => byValue.get(v)).filter((o): o is SelectOption => o !== undefined)
  const selectedSet = new Set(values)
  const accessibleWindow = options.length >= 40

  const pick = (o: SelectOption) => {
    if (o.disabled) return
    if (multiple) {
      setValues(values.includes(o.value) ? values.filter((v) => v !== o.value) : [...values, o.value])
      list.setSearch('')
    } else {
      if (values[0] !== o.value) setValues([o.value])
      popup.setOpen(false)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!list.onKeyDown(e) && e.key === 'Backspace' && multiple && !search && values.length) setValues(values.slice(0, -1))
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
      onChange={(e) => list.type(e.target.value)}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.relatedTarget && document.activeElement === e.currentTarget) return
        setFocused(false)
        popup.setOpen(false)
      }}
    />
  )

  const { measure: measureRef, width: inputWidth } = useTypedWidth(multiple, search)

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

  const showClear = allowClear && selected.length > 0 && !disabled && hover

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
        style={multiple ? { maxHeight: 188 } : undefined}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onMouseDown={(e) => {
          if (disabled) return
          if ((e.target as HTMLElement).closest('.lark-tag__close-icon')) {
            e.preventDefault()
            return
          }
          if (e.target !== inputRef.current) e.preventDefault()
          inputRef.current?.focus()
          popup.setOpen(searchable ? true : !open)
        }}
      >
        <div className="lark-select__selector__content">{content}</div>
        {showClear ? (
          <div
            className="lark-select__selector__clear"
            style={{ opacity: 1 }}
            role="button"
            aria-label="清空"
            onMouseDown={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onClick={(e) => {
              e.stopPropagation()
              setValues([])
              list.setSearch('')
            }}
          >
            {iconNode(<ClearIcon />)}
          </div>
        ) : (
          showArrow && <div className="lark-select__selector__arrow">{iconNode(<ChevronDown />)}</div>
        )}
      </div>
    </div>
  )

  return popup.render(
    trigger,
    <div className="lark-select__list">
      <div
        ref={list.menuRef}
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
        {list.glideLayer}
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
                onMouseEnter={() => list.setActive(o.value)}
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
    {
      style: { maxWidth: 'var(--lark-popup-max-width, calc(100vw - 16px))' },
      onMouseDown: (e) => e.preventDefault(),
    },
  )
}
