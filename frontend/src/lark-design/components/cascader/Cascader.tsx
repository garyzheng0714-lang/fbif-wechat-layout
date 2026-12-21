import { Check, ChevronRight } from '../../icons'
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useFieldSize } from '../form/sizeContext'
import { VirtualRows } from '../list/VirtualRows'
import { Checkbox } from '../checkbox/Checkbox'
import { iconNode } from '../icon/icon'
import { List } from '../list/List'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { clearEditable, conduct, indexTree, pickChecked, toggleCheck, type ConductNode } from '../tree/conduct'
import { highlight } from '../tree/highlight'
import { SelectorBox } from '../select/selector'

export interface CascaderOption {
  value: string
  label: ReactNode
  text?: string
  children?: CascaderOption[]
  disabled?: boolean
}

interface CascaderBase extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'> {
  options: CascaderOption[]
  placeholder?: ReactNode
  expandTrigger?: 'click' | 'hover'
  showSearch?: boolean
  allowClear?: boolean
  disabled?: boolean
  error?: boolean
  size?: 'sm' | 'md' | 'lg'
  border?: 'normal' | 'noborder' | 'underlined'
  displayRender?: (labels: ReactNode[], options: CascaderOption[]) => ReactNode
  listHeight?: number
  notFound?: ReactNode
  id?: string
  className?: string
  style?: CSSProperties
}

interface SingleProps extends CascaderBase {
  multiple?: false
  changeOnSelect?: boolean
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[], options: CascaderOption[]) => void
}

interface MultipleProps extends CascaderBase {
  multiple: true
  value?: string[][]
  defaultValue?: string[][]
  onChange?: (value: string[][]) => void
}

export type CascaderProps = SingleProps | MultipleProps

const keyOf = (path: string[]) => JSON.stringify(path)
const pathOf = (key: string) => JSON.parse(key) as string[]
const textOf = (o: CascaderOption) => o.text ?? (typeof o.label === 'string' || typeof o.label === 'number' ? String(o.label) : o.value)
const defaultDisplay = (labels: ReactNode[]) =>
  labels.every((l) => typeof l === 'string' || typeof l === 'number') ? labels.join(' / ') : labels.flatMap((l, i) => (i ? [' / ', l] : [l]))

interface Entry {
  option: CascaderOption
  path: string[]
  options: CascaderOption[]
  off: boolean
}

export function Cascader(props: CascaderProps) {
  const {
    options,
    placeholder,
    expandTrigger = 'click',
    allowClear = true,
    disabled = false,
    error = false,
    size: sizeProp,
    border = 'normal',
    displayRender = defaultDisplay,
    listHeight = 256,
    notFound = '没有匹配的选项',
    id,
    className,
    style,
  } = props
  const size = useFieldSize(sizeProp)
  const multiple = props.multiple === true
  const changeOnSelect = !multiple && (props as SingleProps).changeOnSelect === true
  const searchable = multiple || props.showSearch === true

  const entries = useMemo(() => {
    const map = new Map<string, Entry>()
    const walk = (list: CascaderOption[], path: string[], chain: CascaderOption[], off: boolean) => {
      for (const o of list) {
        const p = [...path, o.value]
        const c = [...chain, o]
        const e = { option: o, path: p, options: c, off: off || disabled || !!o.disabled }
        map.set(keyOf(p), e)
        if (o.children?.length) walk(o.children, p, c, e.off)
      }
    }
    walk(options, [], [], false)
    return map
  }, [options, disabled])
  const index = useMemo(() => {
    const toNode = (list: CascaderOption[], path: string[]): ConductNode[] =>
      list.map((o) => {
        const p = [...path, o.value]
        return { key: keyOf(p), disabled: entries.get(keyOf(p))?.off, children: o.children?.length ? toNode(o.children, p) : undefined }
      })
    return indexTree(toNode(options, []))
  }, [options, entries])

  const toPaths = (v: string[] | string[][] | undefined) => (v === undefined ? undefined : multiple ? (v as string[][]) : (v as string[]).length ? [v as string[]] : [])
  const [paths, setPaths] = useControlled<string[][]>(toPaths(props.value), toPaths(props.defaultValue) ?? [], (next) => {
    if (multiple) (props.onChange as MultipleProps['onChange'])?.(next)
    else (props.onChange as SingleProps['onChange'])?.(next[0] ?? [], next[0] ? entries.get(keyOf(next[0]))?.options ?? [] : [])
  })
  const checked = useMemo(() => (multiple ? conduct(index, paths.map(keyOf)) : null), [multiple, index, paths])

  const [search, setSearch] = useState('')
  const [focused, setFocused] = useState(false)
  const [active, setActive] = useState<string[]>(() => (!multiple && (props.open ?? props.defaultOpen) ? paths[0] ?? [] : []))
  const inputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const prevColsRef = useRef(1)
  const listId = useId()

  const popup = usePopup({
    open: props.open,
    defaultOpen: props.defaultOpen,
    onOpenChange: props.onOpenChange,
    inline: props.inline,
    container: props.container,
    disabled,
    prefix: 'lark-cascader__dropdown',
    motion: 'ud-slide-up',
    placement: 'bottomLeft',
    gap: 4,
    openClass: false,
    unmountOnExit: 'after-exit',
  })
  const open = popup.open
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setActive(multiple ? [] : paths[0] ?? [])
    else setSearch('')
  }

  const needle = search.trim().toLowerCase()
  const hits = useMemo(() => {
    if (!needle) return []
    return [...entries.values()].filter((e) => (changeOnSelect || multiple || !e.option.children?.length) && e.options.map(textOf).join(' / ').toLowerCase().includes(needle))
  }, [entries, needle, changeOnSelect, multiple])
  const [hitActive, setHitActive] = useState(0)
  const [lastNeedle, setLastNeedle] = useState(needle)
  if (lastNeedle !== needle) {
    setLastNeedle(needle)
    setHitActive(0)
  }

  const columns = useMemo(() => {
    const cols: { list: CascaderOption[]; path: string[] }[] = [{ list: options, path: [] }]
    for (let i = 0; i < active.length; i++) {
      const e = entries.get(keyOf(active.slice(0, i + 1)))
      if (!e?.option.children?.length) break
      cols.push({ list: e.option.children, path: active.slice(0, i + 1) })
    }
    return cols
  }, [options, entries, active])

  useEffect(() => {
    const prev = prevColsRef.current
    prevColsRef.current = columns.length
    if (!open || needle || columns.length <= prev) return
    const el = menuRef.current
    if (!el || el.scrollWidth <= el.clientWidth) return
    if (typeof el.scrollTo === 'function') el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' })
    else el.scrollLeft = el.scrollWidth
  }, [columns.length, open, needle])

  const selectedKey = !multiple && paths[0] ? keyOf(paths[0]) : undefined
  const onSelectedPath = (path: string[]) => !multiple && !!paths[0] && path.every((v, i) => paths[0][i] === v)

  const commitSingle = (e: Entry, close: boolean) => {
    if (selectedKey !== keyOf(e.path)) setPaths([e.path])
    if (close) popup.setOpen(false)
  }
  const toggle = (e: Entry) => {
    if (!checked || e.off) return
    const next = toggleCheck(index, checked.checked, keyOf(e.path), !checked.checked.has(keyOf(e.path)))
    setPaths(pickChecked(index, next.checked, 'parent').map(pathOf))
  }

  const choose = (e: Entry) => {
    if (e.off) return
    setActive(e.path)
    if (e.option.children?.length) {
      if (changeOnSelect) commitSingle(e, false)
      return
    }
    if (multiple) toggle(e)
    else commitSingle(e, true)
  }
  const chooseHit = (e: Entry) => {
    if (e.off) return
    if (multiple) toggle(e)
    else commitSingle(e, true)
    setSearch('')
  }

  const remove = (key: string) => {
    if (!checked || entries.get(key)?.off) return
    const next = toggleCheck(index, checked.checked, key, false)
    setPaths(pickChecked(index, next.checked, 'parent').map(pathOf))
  }

  const onKeyDown = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (!open) {
      if (ev.key === 'ArrowDown' || ev.key === 'Enter') {
        ev.preventDefault()
        popup.setOpen(true)
      } else if (ev.key === 'Backspace' && multiple && !search && paths.length) remove(keyOf(paths[paths.length - 1]))
      return
    }
    if (needle) {
      const usable = hits.map((h, i) => (h.off ? -1 : i)).filter((i) => i >= 0)
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault()
        const at = usable.indexOf(hitActive)
        const next = usable[(at + (ev.key === 'ArrowDown' ? 1 : -1) + usable.length) % usable.length]
        if (next !== undefined) setHitActive(next)
      } else if (ev.key === 'Enter') {
        ev.preventDefault()
        if (hits[hitActive]) chooseHit(hits[hitActive])
      }
      return
    }
    const col = Math.min(columns.length - 1, Math.max(0, active.length - 1))
    const column = columns[col]
    const usable = column.list.filter((o) => !entries.get(keyOf([...column.path, o.value]))?.off)
    const here = active.length ? entries.get(keyOf(active)) : undefined
    switch (ev.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        if (!usable.length) return
        const at = usable.findIndex((o) => o.value === active[col])
        const step = ev.key === 'ArrowDown' ? 1 : -1
        const next = usable[at < 0 ? (step > 0 ? 0 : usable.length - 1) : (at + step + usable.length) % usable.length]
        setActive([...column.path, next.value])
        break
      }
      case 'ArrowRight': {
        const kids = here?.option.children?.filter((o) => !entries.get(keyOf([...here.path, o.value]))?.off)
        if (!here || !kids?.length) return
        setActive([...here.path, kids[0].value])
        break
      }
      case 'ArrowLeft':
        if (active.length < 2) return
        setActive(active.slice(0, -1))
        break
      case 'Enter':
        if (!here) return
        if (multiple && here.option.children?.length) toggle(here)
        else choose(here)
        break
      case 'Backspace':
        if (multiple && !search && paths.length) remove(keyOf(paths[paths.length - 1]))
        return
      default:
        return
    }
    ev.preventDefault()
  }

  const labelsOf = (path: string[]) => entries.get(keyOf(path))?.options ?? []
  const items = paths.map((p) => {
    const opts = labelsOf(p)
    return { key: keyOf(p), label: displayRender(opts.length ? opts.map((o) => o.label) : p, opts), disabled: entries.get(keyOf(p))?.off }
  })

  const idOf = (path: string[]) => listId + '-' + encodeURIComponent(keyOf(path))
  const currentPath = needle ? hits[hitActive]?.path : active
  const trigger = (
    <SelectorBox
      root="lark-cascader"
      size={size}
      border={border}
      disabled={disabled}
      error={error}
      focused={focused}
      open={open}
      multiple={multiple}
      searchable={searchable}
      placeholder={placeholder}
      items={items}
      search={search}
      onSearch={(text) => {
        setSearch(text)
        if (!open) popup.setOpen(true)
      }}
      inputRef={inputRef}
      inputId={id}
      listId={listId}
      activeId={currentPath?.length && entries.has(keyOf(currentPath)) ? idOf(currentPath) : undefined}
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
        const next = multiple ? clearEditable(index, paths.map(keyOf)).map(pathOf) : []
        if (next.length !== paths.length) setPaths(next)
        setSearch('')
        setActive([])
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

  const rows = Math.max(1, ...columns.map((c) => c.list.length))
  const columnHeight = `min(${Math.min(listHeight, rows * 34 + 8)}px, calc(var(--lark-popup-max-height, ${listHeight + 2}px) - 2px))`

  const option = (e: Entry, opts: { isActive: boolean; label: ReactNode; inSearch: boolean; onClick: () => void; onHover?: () => void }) => {
    const { option: o, off } = e
    const key = keyOf(e.path)
    const leaf = !o.children?.length
    const isChecked = !!checked?.checked.has(key)
    const half = !isChecked && !!checked?.half.has(key)
    const selected = multiple ? isChecked : opts.inSearch ? selectedKey === key : onSelectedPath(e.path)
    return (
      <div
        key={key}
        id={idOf(e.path)}
        role="option"
        aria-selected={selected}
        aria-disabled={off || undefined}
        data-lark-active={opts.isActive || undefined}
        className={cx(
          'lark-cascader__menu__option',
          opts.isActive && 'lark-cascader__menu__option-active',
          selected && 'lark-cascader__menu__option-selected',
          leaf && 'lark-cascader__menu__option-leaf',
          off && 'lark-cascader__menu__option-disabled',
        )}
        onClick={opts.onClick}
        onMouseEnter={opts.onHover}
      >
        {multiple && (
          <span className="lark-cascader__menu__option__checkbox" onClick={(ev) => ev.stopPropagation()}>
            <Checkbox checked={isChecked} indeterminate={half} disabled={off} tabIndex={-1} aria-label={textOf(o)} onChange={() => toggle(e)} />
          </span>
        )}
        <div className="lark-cascader__menu__option__label lark-textOverflow">{opts.label}</div>
        {!opts.inSearch && !leaf ? (
          <span className="lark-cascader__menu__option__expandIcon">{iconNode(<ChevronRight />)}</span>
        ) : (
          !multiple && selectedKey === key && <span className="lark-cascader__menu__option__checker">{iconNode(<Check />)}</span>
        )}
      </div>
    )
  }

  const empty = <div className="lark-cascader__menu__empty">{notFound}</div>

  const menu = needle ? (
    <List cascaded className="lark-cascader__menu lark-cascader__menu-search" role="listbox" id={listId} aria-multiselectable={multiple || undefined}>
      <VirtualRows items={hits} activeIndex={hitActive} viewport={listHeight} empty={empty} className="lark-cascader__menu__list" style={{ maxHeight: columnHeight, overflowY: 'auto', minWidth: 160 }}>
        {(e, i) =>
          option(e, {
            isActive: i === hitActive,
            inSearch: true,
            label: highlight(e.options.map(textOf).join(' / '), needle, 'lark-cascader__menu__option__label-highlight'),
            onClick: () => chooseHit(e),
            onHover: () => !e.off && setHitActive(i),
          })}
      </VirtualRows>
    </List>
  ) : (
    <List ref={menuRef} cascaded className="lark-cascader__menu" role="listbox" id={listId} aria-multiselectable={multiple || undefined}>
      <div className="lark-cascader__menu__level__wrapper" style={{ height: columnHeight }}>
        {columns.map((c, ci) => (
          <div key={keyOf(c.path)} className="lark-cascader__menu__level">
            <VirtualRows items={c.list} activeIndex={c.list.findIndex(o => o.value === active[ci])} viewport={listHeight} empty={empty} className="lark-cascader__menu__level__list" style={{ overflowY: 'auto' }}>
              {(o) => {
                const e = entries.get(keyOf([...c.path, o.value]))!
                return option(e, {
                  isActive: active[ci] === o.value && active.length > ci,
                  inSearch: false,
                  label: o.label,
                  onClick: () => choose(e),
                  onHover: expandTrigger === 'hover' && o.children?.length && !e.off ? () => setActive(e.path) : undefined,
                })
              }}
            </VirtualRows>
          </div>
        ))}
      </div>
    </List>
  )

  return popup.render(trigger, menu, {
    style: { maxWidth: 'var(--lark-popup-max-width, calc(100vw - 16px))' },
    onMouseDown: (e) => e.preventDefault(),
  })
}
