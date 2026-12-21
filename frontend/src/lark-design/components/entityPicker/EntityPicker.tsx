import { useTypedWidth } from '../../useInputWidth'
import { Check, ChevronDown, Users } from '../../icons'
import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { createSearchMatcher } from '../../searchMatch'
import { useControlled } from '../../useControlled'
import { canUnmountLabel } from '../../useListNav'
import { usePickList } from '../../usePickList'
import { spacerStyle } from '../../useVirtual'
import { Avatar, type AvatarProps } from '../avatar/Avatar'
import { useFieldSize } from '../form/sizeContext'
import { iconNode } from '../icon/icon'
import { ClearIcon } from '../input/clearIcon'
import { Loading } from '../loading/Loading'
import { Overflow } from '../overflow/Overflow'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Tag, type TagColor } from '../tag/Tag'

const C = 'lark-entity-picker'
const DEFAULT_LIST_HEIGHT = 300

export type EntityKind = 'person' | 'chat'

export interface EntityItem {
  value: string
  name: string
  avatar?: string
  color?: AvatarProps['color']
  fallbackIcon?: ReactNode
  description?: string
  tag?: { label: string; color?: TagColor }
  keywords?: string
  disabled?: boolean
}

export interface EntityTagProps {
  name: string
  avatar?: string
  kind?: EntityKind
  color?: AvatarProps['color']
  fallbackIcon?: ReactNode
  size?: 'sm' | 'md' | 'lg'
  closable?: boolean
  disabled?: boolean
  onClose?: (event: MouseEvent) => void
  onMouseDown?: (event: MouseEvent) => void
  className?: string
  style?: CSSProperties
  title?: string
}

export function entityInitial(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  const last = trimmed.split(/\s+/).pop() ?? trimmed
  return [...last][0] ?? '?'
}

const PERSON_AVATAR_COLORS: NonNullable<AvatarProps['color']>[] = ['blue', 'wathet', 'turquoise', 'green', 'orange', 'purple', 'indigo', 'violet']

function pickAvatarColor(seed: string, kind: EntityKind): NonNullable<AvatarProps['color']> {
  if (kind === 'chat') return 'wathet'
  let hash = 0
  for (const ch of seed) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return PERSON_AVATAR_COLORS[hash % PERSON_AVATAR_COLORS.length]
}

function renderEntityAvatar(
  item: Pick<EntityItem, 'name' | 'avatar' | 'color' | 'fallbackIcon'> & { value?: string },
  kind: EntityKind,
  size: number,
) {
  const fallbackIcon = item.fallbackIcon ?? (kind === 'chat' ? <Users /> : undefined)
  const color = item.color ?? pickAvatarColor(item.value ?? item.name, kind)
  return (
    <Avatar src={item.avatar || undefined} size={size} shape="circle" color={color} icon={fallbackIcon} aria-hidden>
      {fallbackIcon == null ? entityInitial(item.name) : undefined}
    </Avatar>
  )
}

const TAG_AVATAR_SIZE = { sm: 16, md: 20, lg: 24 } as const

export function EntityTag({
  name,
  avatar,
  kind = 'person',
  color,
  fallbackIcon,
  size = 'md',
  closable,
  disabled,
  onClose,
  onMouseDown,
  className,
  style,
  title,
}: EntityTagProps) {
  return (
    <Tag
      variant="avatar"
      shape="round"
      size={size}
      icon={renderEntityAvatar({ name, avatar, color, fallbackIcon }, kind, TAG_AVATAR_SIZE[size])}
      closable={closable}
      disabled={disabled}
      onClose={onClose}
      onMouseDown={onMouseDown}
      title={title ?? name}
      className={cx(`${C}__tag`, className)}
      style={style}
    >
      {name}
    </Tag>
  )
}

interface EntityPickerBase extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'> {
  items: EntityItem[]
  kind?: EntityKind
  placeholder?: string
  emptyText?: string
  allowClear?: boolean
  size?: 'sm' | 'md' | 'lg'
  disabled?: boolean
  error?: boolean
  loading?: boolean
  autoFocus?: boolean
  listHeight?: number
  id?: string
  className?: string
  style?: CSSProperties
}

interface SingleEntityPickerProps extends EntityPickerBase {
  multiple?: false
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
}

interface MultiEntityPickerProps extends EntityPickerBase {
  multiple: true
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[]) => void
}

export type EntityPickerProps = SingleEntityPickerProps | MultiEntityPickerProps

const toArray = (v: string | string[] | undefined) => (v === undefined ? undefined : Array.isArray(v) ? v : v ? [v] : [])

const searchHaystack = (item: EntityItem) => [item.name, item.description, item.tag?.label, item.keywords].filter(Boolean).join(' ')

const filterItems = (items: readonly EntityItem[], query: string) => {
  const match = createSearchMatcher(query)
  if (!match) return items
  return items.filter((item) => match(searchHaystack(item)))
}

const SINGLE_AVATAR_SIZE = { sm: 16, md: 20, lg: 24 } as const

export function EntityPicker(props: EntityPickerProps) {
  const {
    items,
    kind = 'person',
    placeholder = kind === 'chat' ? '搜索或选择飞书群' : '搜索或选择人员',
    emptyText = kind === 'chat' ? '没有匹配的飞书群' : '没有匹配的人员',
    allowClear = false,
    size: sizeProp,
    disabled = false,
    error = false,
    loading = false,
    autoFocus = false,
    listHeight = DEFAULT_LIST_HEIGHT,
    className,
    style,
  } = props
  const size = useFieldSize(sizeProp)
  const multiple = props.multiple === true
  const [values, setValues] = useControlled<string[]>(toArray(props.value), toArray(props.defaultValue) ?? [], (next) =>
    multiple ? (props.onChange as MultiEntityPickerProps['onChange'])?.(next) : (props.onChange as SingleEntityPickerProps['onChange'])?.(next[0] ?? ''),
  )
  const [focused, setFocused] = useState(autoFocus && !disabled)
  const inputRef = useRef<HTMLInputElement>(null)

  const release = useMemo(() => items.every((item) => canUnmountLabel(item.name)), [items])
  const popup = usePopup({
    unmountOnExit: release && 'after-exit',
    open: props.open,
    defaultOpen: props.defaultOpen,
    onOpenChange: props.onOpenChange,
    inline: props.inline,
    container: props.container,
    disabled,
    prefix: `${C}__dropdown`,
    motion: 'ud-slide-up',
    placement: 'bottomLeft',
    gap: 4,
    matchWidth: true,
    openClass: false,
  })
  const open = popup.open
  const hasDescriptions = useMemo(() => items.some((item) => Boolean(item.description)), [items])
  const list = usePickList({
    items,
    open,
    setOpen: popup.setOpen,
    filter: filterItems,
    preferred: values[0],
    rowHeight: hasDescriptions ? 52 : 42,
    gap: 4,
    listHeight,
    rowSelector: `.${C}__option`,
    onPick: (item) => pick(item),
  })
  const { search, setSearch, shown, active, activeIndex, win, listId } = list
  const byValue = useMemo(() => new Map(items.map((item) => [item.value, item])), [items])
  const selected = values.map((v) => byValue.get(v)).filter((item): item is EntityItem => item !== undefined)
  const selectedSet = useMemo(() => new Set(values), [values])

  const pick = (item: EntityItem) => {
    if (item.disabled) return
    if (multiple) {
      setValues(values.includes(item.value) ? values.filter((v) => v !== item.value) : [...values, item.value])
      setSearch('')
    } else {
      if (values[0] !== item.value) setValues([item.value])
      popup.setOpen(false)
    }
  }

  const clear = (e: MouseEvent | KeyboardEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (disabled) return
    setValues([])
    setSearch('')
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (list.onKeyDown(e) || e.key !== 'Backspace' || search || !values.length) return
    if (multiple) setValues(values.slice(0, -1))
    else if (allowClear) setValues([])
  }

  const singleItem = selected[0]
  const showClear = allowClear && !disabled && selected.length > 0

  const input = (
    <input
      id={props.id}
      ref={inputRef}
      className={cx('lark-native-input', `${C}__input`, focused && `${C}__input--typing`)}
      type="search"
      role="combobox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open && activeIndex >= win.start && activeIndex < win.end ? `${listId}-${activeIndex}` : undefined}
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
      {!selected.length && !search && <div className={`${C}__placeholder lark-textOverflow`}>{placeholder}</div>}
      <Overflow
        className={`${C}__multi`}
        items={selected}
        itemKey={(item) => item.value}
        renderItem={(item) => (
          <div>
            <EntityTag
              name={item.name}
              avatar={item.avatar}
              kind={kind}
              color={item.color ?? pickAvatarColor(item.value, kind)}
              fallbackIcon={item.fallbackIcon}
              size={size === 'sm' ? 'sm' : 'md'}
              closable={!disabled}
              disabled={disabled}
              className={`${C}__multi-tag`}
              onClose={(e) => {
                e.stopPropagation()
                setValues(values.filter((v) => v !== item.value))
              }}
            />
          </div>
        )}
        suffixClassName={`${C}__multi-suffix`}
        suffixStyle={{ maxWidth: '100%' }}
        suffix={
          <span className={`${C}__input-wrap`} style={{ width: inputWidth }}>
            {input}
            <span ref={measureRef} className={`${C}__measure`} aria-hidden="true">
              {search || '\u00a0'}
            </span>
          </span>
        }
      />
    </>
  ) : (
    <>
      {singleItem && !search ? (
        <div className={cx(`${C}__single`, focused && `${C}__single--typing`)}>
          {renderEntityAvatar(singleItem, kind, SINGLE_AVATAR_SIZE[size])}
          <span className={`${C}__single-name lark-textOverflow`}>{singleItem.name}</span>
          {singleItem.tag ? (
            <Tag color={singleItem.tag.color ?? 'neutral'} size="xs" className={`${C}__single-tag`}>
              {singleItem.tag.label}
            </Tag>
          ) : null}
        </div>
      ) : (
        !singleItem && !search && <div className={`${C}__placeholder lark-textOverflow`}>{placeholder}</div>
      )}
      <div className={`${C}__search-layer`}>{input}</div>
    </>
  )

  const trigger = (
    <div className={cx(C, focused && `${C}--focus`, className)} style={style}>
      <div
        className={cx(
          `${C}__selector`,
          `${C}__selector--${size}`,
          multiple && `${C}__selector--multiple`,
          selected.length > 0 && `${C}__selector--filled`,
          showClear && `${C}__selector--clearable`,
          focused && `${C}__selector--focus`,
          open && `${C}__selector--open`,
          disabled && `${C}__selector--disabled`,
          error && `${C}__selector--error`,
        )}
        style={multiple ? { maxHeight: 188 } : undefined}
        onMouseDown={(e) => {
          if (disabled) return
          if ((e.target as HTMLElement).closest('.lark-tag__close-icon')) {
            e.preventDefault()
            return
          }
          if (e.target !== inputRef.current) e.preventDefault()
          inputRef.current?.focus()
          popup.setOpen(true)
        }}
      >
        <div className={`${C}__content`}>{content}</div>
        <div className={`${C}__suffix`}>
          <div className={`${C}__arrow`}>{iconNode(<ChevronDown />)}</div>
          {showClear && (
            <span
              role="button"
              tabIndex={0}
              aria-label="清空"
              className={`${C}__clear`}
              onMouseDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
              }}
              onClick={clear}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  clear(e)
                  inputRef.current?.focus()
                }
              }}
            >
              {iconNode(<ClearIcon />)}
            </span>
          )}
        </div>
      </div>
    </div>
  )

  return popup.render(
    trigger,
    <div className={`${C}__panel`}>
      <div
        ref={list.menuRef}
        id={listId}
        role="listbox"
        aria-multiselectable={multiple || undefined}
        className={`${C}__list`}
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
        {loading && !shown.length ? (
          <div className={`${C}__loading`}>
            <Loading size="sm" />
          </div>
        ) : shown.length ? (
          shown.slice(win.start, win.end).map((item, i) => {
            const isSelected = selectedSet.has(item.value)
            const isActive = active === item.value
            return (
              <div
                key={item.value}
                data-lark-index={win.enabled ? win.start + i : undefined}
                id={`${listId}-${win.start + i}`}
                role="option"
                aria-posinset={win.start + i + 1}
                aria-setsize={shown.length}
                aria-selected={isSelected}
                aria-disabled={item.disabled}
                className={cx(
                  `${C}__option`,
                  item.description && `${C}__option--rich`,
                  isSelected && `${C}__option--selected`,
                  isActive && `${C}__option--active`,
                  item.disabled && `${C}__option--disabled`,
                )}
                data-glide={isActive && !item.disabled ? 'hover' : undefined}
                onMouseEnter={() => list.setActive(item.value)}
                onClick={() => pick(item)}
              >
                <div className={`${C}__option-avatar`}>{renderEntityAvatar(item, kind, 32)}</div>
                <div className={`${C}__option-body`}>
                  <div className={`${C}__option-title-row`}>
                    <span className={`${C}__option-name lark-textOverflow`}>{item.name}</span>
                    {item.tag ? (
                      <Tag color={item.tag.color ?? 'neutral'} size="xs" className={`${C}__option-tag`}>
                        {item.tag.label}
                      </Tag>
                    ) : null}
                  </div>
                  {item.description ? <div className={`${C}__option-desc lark-textOverflow`}>{item.description}</div> : null}
                </div>
                <div className={`${C}__option-check`}>{isSelected && iconNode(<Check />)}</div>
              </div>
            )
          })
        ) : (
          <div className={`${C}__empty`}>{emptyText}</div>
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
