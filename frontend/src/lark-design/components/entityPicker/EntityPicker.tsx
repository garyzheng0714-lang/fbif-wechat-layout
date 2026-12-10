import { Check, ChevronDown, CircleX, Users } from 'lucide-react'
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { LIST_GLIDE, useGlide } from '../../useGlide'
import { canUnmountLabel, moveKey, scrollIntoContainer, usePopupListRef, type PopupListMemory } from '../../useListNav'
import { spacerStyle, useVirtual } from '../../useVirtual'
import { Avatar, type AvatarProps } from '../avatar/Avatar'
import { iconNode } from '../icon/icon'
import { Loading } from '../loading/Loading'
import { Overflow } from '../overflow/Overflow'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Tag, type TagColor } from '../tag/Tag'

// 飞书选人 / 选群组件：把文字摆到最低位，所有人员和群聊展示/选择统一带真实头像、辅助元信息与圆角头像胶囊。
// 复用库内 Avatar、Tag(variant="avatar" shape="round")、Overflow、usePopup、useGlide 与 useVirtual；颜色全部走 --lark-* 变量。

const C = 'lark-entity-picker'
const GLIDE = { ...LIST_GLIDE, tag: 'div' } as const
const DEFAULT_LIST_HEIGHT = 300

export type EntityKind = 'person' | 'chat'

export interface EntityItem {
  value: string
  name: string
  /** 真实头像地址（飞书用户 avatar_72 或群聊 avatar）。 */
  avatar?: string
  /** 没有头像时的底色，默认 blue。 */
  color?: AvatarProps['color']
  /** 没有头像时的占位图标；kind="chat" 默认用群图标，kind="person" 默认取名称首字。 */
  fallbackIcon?: ReactNode
  /** 第二行说明（如部门/职务或群简介）。 */
  description?: string
  /** 名称右侧的小标签（如「外部群」「我」「14 人」）。 */
  tag?: { label: string; color?: TagColor }
  /** 额外搜索关键词（如花名、英文名、拼音、部门等）。 */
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

/** 从姓名里取头像回退首字：带空格的中英文名（如 "Zoe 周宁"）取最后一段的头一字，纯中文取姓氏。 */
export function entityInitial(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '?'
  const last = trimmed.split(/\s+/).pop() ?? trimmed
  return [...last][0] ?? '?'
}

function renderEntityAvatar(
  item: Pick<EntityItem, 'name' | 'avatar' | 'color' | 'fallbackIcon'>,
  kind: EntityKind,
  size: number,
) {
  const fallbackIcon = item.fallbackIcon ?? (kind === 'chat' ? <Users /> : undefined)
  const color = item.color ?? (kind === 'chat' ? 'wathet' : 'blue')
  return (
    <Avatar src={item.avatar || undefined} size={size} shape="circle" color={color} icon={fallbackIcon} aria-hidden>
      {fallbackIcon == null ? entityInitial(item.name) : undefined}
    </Avatar>
  )
}

const TAG_AVATAR_SIZE = { sm: 16, md: 20, lg: 24 } as const

/** 飞书原生圆角头像胶囊：只读展示人/群以及多选框里的已选胶囊共用这一套。 */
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
  /** 实体类型：person 选人（默认）、chat 选群。 */
  kind?: EntityKind
  /** 没选时的灰字提示。 */
  placeholder?: string
  /** 搜不到或列表为空时的提示文字。 */
  emptyText?: string
  /** 单选时允许点右侧小叉清空，用于可选字段（如不发群通知、不指定带教）。 */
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

const searchHaystack = (item: EntityItem) => [item.name, item.description, item.tag?.label, item.keywords].filter(Boolean).join(' ').toLowerCase()

const SINGLE_AVATAR_SIZE = { sm: 16, md: 20, lg: 24 } as const

/**
 * 飞书标准人员 / 群聊选择器。
 * 下拉项展示 32px 真实头像 + 名称 + 右侧小标签 + 部门/职务或群简介，支持实时搜索；
 * 单选框内直接展示真实头像和名称（可一键清空），多选框内展示飞书原生圆角头像胶囊。
 */
export function EntityPicker(props: EntityPickerProps) {
  const {
    items,
    kind = 'person',
    placeholder = kind === 'chat' ? '搜索或选择飞书群' : '搜索或选择人员',
    emptyText = kind === 'chat' ? '没有匹配的飞书群' : '没有匹配的人员',
    allowClear = false,
    size = 'md',
    disabled = false,
    error = false,
    loading = false,
    autoFocus = false,
    listHeight = DEFAULT_LIST_HEIGHT,
    className,
    style,
  } = props
  const multiple = props.multiple === true
  const [values, setValues] = useControlled<string[]>(toArray(props.value), toArray(props.defaultValue) ?? [], (next) =>
    multiple ? (props.onChange as MultiEntityPickerProps['onChange'])?.(next) : (props.onChange as SingleEntityPickerProps['onChange'])?.(next[0] ?? ''),
  )
  const [search, setSearch] = useState('')
  const [frozen, setFrozen] = useState('')
  const [focused, setFocused] = useState(autoFocus && !disabled)
  const firstActive = () => values[0] ?? items.find((item) => !item.disabled)?.value
  const [active, setActive] = useState<string | undefined>(() => ((props.open ?? props.defaultOpen) && !disabled ? firstActive() : undefined))
  const inputRef = useRef<HTMLInputElement>(null)

  const release = useMemo(() => items.every((item) => canUnmountLabel(item.name)), [items])
  const memory = useRef<PopupListMemory>({})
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
    const needle = query.trim().toLowerCase()
    if (!needle) return items
    const parts = needle.split(/\s+/).filter(Boolean)
    return items.filter((item) => {
      const hay = searchHaystack(item)
      return parts.every((part) => hay.includes(part))
    })
  }, [items, query])

  const byValue = useMemo(() => new Map(items.map((item) => [item.value, item])), [items])
  const selected = values.map((v) => byValue.get(v)).filter((item): item is EntityItem => item !== undefined)
  const selectedSet = useMemo(() => new Set(values), [values])
  const nav = useMemo(() => shown.map((item) => ({ key: item.value, disabled: item.disabled })), [shown])
  const hasDescriptions = useMemo(() => items.some((item) => Boolean(item.description)), [items])
  const rowHeight = hasDescriptions ? 52 : 42
  const win = useVirtual(shown.length, rowHeight, { gap: 2, height: listHeight })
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
  const activeIndex = useMemo(() => shown.findIndex((item) => item.value === active), [active, shown])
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
    if (filtered && shown.length && !shown.some((item) => item.value === active)) {
      const next = shown.find((item) => !item.disabled)?.value
      if (next !== undefined) setActive(next)
    }
    if (win.enabled) {
      if (win.ready && (filtered || memory.current.top === undefined)) reveal(Math.max(0, activeIndex))
      return
    }
    const target = pendingScroll.current ?? (filtered || (justOpened && memory.current.top === undefined) ? active : undefined)
    pendingScroll.current = undefined
    if (target === undefined || !menuEl.current) return
    const idx = shown.findIndex((item) => item.value === target)
    if (idx < 0) return
    scrollIntoContainer(menuEl.current, menuEl.current.querySelectorAll<HTMLElement>(`.${C}__option`)[idx] ?? null)
  }, [open, search, shown, active, activeIndex, win.ready, win.enabled, reveal])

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

  const clear = (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (disabled) return
    setValues([])
    setSearch('')
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) return popup.setOpen(true)
      const next = moveKey(nav, active, e.key === 'ArrowDown' ? 'next' : 'prev')
      if (next !== undefined) {
        setActive(next)
        if (win.enabled) reveal(shown.findIndex((item) => item.value === next))
        else pendingScroll.current = next
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = shown.find((x) => x.value === active && !x.disabled)
      if (open && item) pick(item)
      else popup.setOpen(!open)
    } else if (e.key === 'Backspace' && !search && values.length) {
      if (multiple) setValues(values.slice(0, -1))
      else if (allowClear) setValues([])
    }
  }

  const singleItem = selected[0]
  const showClear = !multiple && allowClear && !disabled && Boolean(singleItem)

  const input = (
    <input
      id={props.id}
      ref={inputRef}
      className={cx('lark-native-input', `${C}__input`, focused && (multiple || !singleItem || search) && `${C}__input--typing`)}
      type="search"
      role="combobox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open && activeIndex >= win.start && activeIndex < win.end ? `${listId}-${activeIndex}` : undefined}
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
        if (!e.relatedTarget && document.activeElement === e.currentTarget) return
        setFocused(false)
        popup.setOpen(false)
      }}
    />
  )

  const measureRef = useRef<HTMLSpanElement>(null)
  const [inputWidth, setInputWidth] = useState(6)
  useLayoutEffect(() => {
    if (!multiple || !measureRef.current) return
    setInputWidth(Math.ceil(measureRef.current.getBoundingClientRect().width) + 2)
  }, [multiple, search])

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
              color={item.color}
              fallbackIcon={item.fallbackIcon}
              size={size === 'sm' ? 'sm' : 'md'}
              closable={!disabled}
              disabled={disabled}
              className={`${C}__multi-tag`}
              onMouseDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
              }}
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
          if (e.target !== inputRef.current) e.preventDefault()
          inputRef.current?.focus()
          popup.setOpen(true)
        }}
      >
        <div className={`${C}__content`}>{content}</div>
        {showClear && (
          <span
            role="button"
            tabIndex={0}
            aria-label="清空"
            className={`${C}__clear`}
            onMouseDown={clear}
            onClick={(e) => {
              e.stopPropagation()
              if (!disabled) {
                setValues([])
                setSearch('')
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                e.stopPropagation()
                if (!disabled) {
                  setValues([])
                  setSearch('')
                  inputRef.current?.focus()
                }
              }
            }}
          >
            {iconNode(<CircleX />)}
          </span>
        )}
        <div className={`${C}__arrow`}>{iconNode(<ChevronDown />)}</div>
      </div>
    </div>
  )

  return popup.render(
    trigger,
    <div className={`${C}__panel`}>
      <div
        ref={menuRef}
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
        {glide.layer}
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
                onMouseEnter={() => setActive(item.value)}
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
