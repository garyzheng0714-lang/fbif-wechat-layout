import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { useControlled } from '../../useControlled'
import { useFieldSize } from '../form/sizeContext'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Tree, type TreeNav, type TreeNodeData } from '../tree/Tree'
import { clearEditable, indexTree, uncheckKey, type CheckedStrategy } from '../tree/conduct'
import { SelectorBox } from '../select/selector'

const DEFAULT_LIST_HEIGHT = 256

interface TreeSelectBase extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'> {
  treeData: TreeNodeData[]
  placeholder?: ReactNode
  showSearch?: boolean
  allowClear?: boolean
  disabled?: boolean
  error?: boolean
  size?: 'sm' | 'md' | 'lg'
  border?: 'normal' | 'noborder' | 'underlined'
  treeDefaultExpandAll?: boolean
  treeDefaultExpandedKeys?: string[]
  listHeight?: number
  notFound?: ReactNode
  id?: string
  className?: string
  style?: CSSProperties
}

interface SingleProps extends TreeSelectBase {
  multiple?: false
  treeCheckable?: false
  value?: string
  defaultValue?: string
  onChange?: (value: string, node: TreeNodeData | undefined) => void
}

interface MultipleProps extends TreeSelectBase {
  multiple?: boolean
  treeCheckable?: boolean
  showCheckedStrategy?: CheckedStrategy
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[]) => void
}

export type TreeSelectProps = SingleProps | (MultipleProps & ({ multiple: true } | { treeCheckable: true }))

const toArray = (v: string | string[] | undefined) => (v === undefined ? undefined : Array.isArray(v) ? v : v ? [v] : [])

export function TreeSelect(props: TreeSelectProps) {
  const {
    treeData,
    placeholder,
    allowClear = true,
    disabled = false,
    error = false,
    size: sizeProp,
    border = 'normal',
    treeDefaultExpandAll = false,
    treeDefaultExpandedKeys,
    listHeight = DEFAULT_LIST_HEIGHT,
    notFound = '没有匹配的结果',
    id,
    className,
    style,
  } = props
  const size = useFieldSize(sizeProp)
  const checkable = props.treeCheckable === true
  const multiple = checkable || props.multiple === true
  const strategy = (checkable && (props as MultipleProps).showCheckedStrategy) || 'parent'
  const searchable = multiple || props.showSearch === true

  const index = useMemo(() => indexTree(treeData), [treeData])
  const { nodes: byKey, parent: parentOf } = index

  const [values, setValues] = useControlled<string[]>(toArray(props.value), toArray(props.defaultValue) ?? [], (next) =>
    multiple ? (props.onChange as MultipleProps['onChange'])?.(next) : (props.onChange as SingleProps['onChange'])?.(next[0] ?? '', byKey.get(next[0] ?? '')),
  )

  const [expanded, setExpanded] = useState<string[]>(() => {
    if (treeDefaultExpandedKeys) return treeDefaultExpandedKeys
    if (treeDefaultExpandAll) return [...byKey.values()].filter((n) => n.children?.length).map((n) => n.key)
    const up = new Set<string>()
    for (const v of values) for (let p = parentOf.get(v); p !== undefined; p = parentOf.get(p)) up.add(p)
    return [...up]
  })

  const [search, setSearch] = useState('')
  const [focused, setFocused] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const [activeId, setActiveId] = useState<string>()
  const nav = useRef<TreeNav>(null)
  const listId = useId()

  const popup = usePopup({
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
    unmountOnExit: 'after-exit',
  })
  const open = popup.open
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (!open) setSearch('')
  }

  const locked = (key: string) => !!(byKey.get(key)?.disabled || (checkable && byKey.get(key)?.disableCheckbox))
  const remove = (key: string) => {
    if (!locked(key)) setValues(checkable ? uncheckKey(index, values, key, strategy) : values.filter(v => v !== key))
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault()
        popup.setOpen(true)
      } else if (e.key === 'Backspace' && multiple && !search && values.length) remove(values[values.length - 1])
      return
    }
    if (e.key === ' ' && searchable) return
    if (nav.current?.key(e)) return
    if (e.key === 'Backspace' && multiple && !search && values.length) remove(values[values.length - 1])
  }

  const items = values.map((v) => ({ key: v, label: byKey.get(v)?.title ?? v, disabled: locked(v) }))

  const trigger = (
    <SelectorBox
      root="lark-treeSelect"
      size={size}
      border={border}
      disabled={disabled}
      error={error}
      focused={focused}
      open={open}
      multiple={multiple}
      searchable={searchable}
      placeholder={placeholder}
      items={multiple ? items : items.slice(0, 1)}
      search={search}
      onSearch={(text) => {
        setSearch(text)
        if (!open) popup.setOpen(true)
      }}
      inputRef={inputRef}
      inputId={id}
      listId={listId}
      activeId={activeId}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.relatedTarget && document.activeElement === e.currentTarget) return
        if (popup.contains(e.relatedTarget)) return
        setFocused(false)
        popup.setOpen(false)
      }}
      onRemove={remove}
      allowClear={allowClear}
      onClear={() => {
        const next = multiple ? clearEditable(index, values, checkable) : []
        if (next.length !== values.length) setValues(next)
        setSearch('')
      }}
      onMouseDown={(e) => {
        if (e.target !== inputRef.current) e.preventDefault()
        inputRef.current?.focus()
        popup.setOpen(searchable ? true : !open)
      }}
      className={className}
      style={style}
    />
  )

  const tree = (
    <Tree
      treeData={treeData}
      expandedKeys={expanded}
      onExpand={setExpanded}
      searchValue={search}
      focusable={false}
      navRef={nav}
      onActiveIdChange={setActiveId}
      notFound={notFound}
      height={`min(${listHeight}px, calc(var(--lark-popup-max-height, ${listHeight + 6}px) - 6px))`}
      {...(checkable
        ? {
            checkable: true,
            checkedKeys: values,
            checkedStrategy: strategy,
            onCheck: (keys: string[]) => {
              setValues(keys)
              setSearch('')
            },
          }
        : {
            selectable: true,
            multiple,
            selectedKeys: values,
            showSelectedMark: true,
            onSelect: (_keys: string[], { node, selected }: { node: TreeNodeData; selected: boolean }) => {
              if (multiple) setValues(selected ? [...values, node.key] : values.filter((v) => v !== node.key))
              else {
                if (values[0] !== node.key) setValues([node.key])
                popup.setOpen(false)
              }
              setSearch('')
            },
          })}
    />
  )

  return popup.render(
    trigger,
    <div className="lark-select__list" id={listId}>
      {tree}
    </div>,
    {
      className: 'lark-treeSelect__overlay',
      style: { maxWidth: 'var(--lark-popup-max-width, calc(100vw - 16px))' },
      onMouseDown: (e) => e.preventDefault(),
    },
  )
}
