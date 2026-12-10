import { Check, ChevronRight } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { scrollIntoContainer } from '../../useListNav'
import { Checkbox } from '../checkbox/Checkbox'
import { iconNode } from '../icon/icon'
import { List } from '../list/List'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { conduct, indexTree, pickChecked, toggleCheck, type ConductNode } from '../tree/conduct'
import { highlight } from '../tree/highlight'
import { SelectorBox } from '../treeSelect/selector'

// 结构是照飞书样式表的选择器推的，量过的后台页面里没找到实例：
// 框照下拉选择（ud__select__selector 一族，外层多一个 ud__cascader）。
// 弹出层 div.ud__cascader__dropdown（透明、不接鼠标）> div.ud__list__box.ud__list__box-cascaded.ud__cascader__menu（白底外框，接鼠标）
//   > div.ud__cascader__menu__level__wrapper > div.ud__cascader__menu__level（每列 160 宽，第二列起左边一条竖线）
//     > div.ud__cascader__menu__level__list > div.ud__cascader__menu__option（勾选框、文字、右边的箭头或对勾）。
// 搜索时换成一整列：ud__cascader__menu 加 -search，里面 div.ud__cascader__menu__list 一行一条完整路径，关键词标蓝。

export interface CascaderOption {
  value: string
  label: ReactNode
  /** label 不是纯文字时给：搜索按它比、标签和框里按它显示。 */
  text?: string
  children?: CascaderOption[]
  disabled?: boolean
}

interface CascaderBase extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'> {
  options: CascaderOption[]
  placeholder?: ReactNode
  /** 鼠标移上去就展开下一列（默认点了才展开）。 */
  expandTrigger?: 'click' | 'hover'
  /** 能在框里打字，按整条路径搜。多选时总是能搜。 */
  showSearch?: boolean
  /** 有值时鼠标移上去能一键清空，默认能。 */
  allowClear?: boolean
  disabled?: boolean
  error?: boolean
  size?: 'sm' | 'md' | 'lg'
  border?: 'normal' | 'noborder' | 'underlined'
  /** 一条路径在框里怎么写，默认各级文字用 “ / ” 连起来。 */
  displayRender?: (labels: ReactNode[], options: CascaderOption[]) => ReactNode
  /** 每列最高多少像素，超出在列里滚动；屏幕剩下的地方更小时还会自动收窄。 */
  listHeight?: number
  /** 搜不到、没有选项时的字。 */
  notFound?: ReactNode
  id?: string
  className?: string
  style?: CSSProperties
}

interface SingleProps extends CascaderBase {
  multiple?: false
  /** 点中间哪一级都算选上（默认只有点到最后一级才算）。 */
  changeOnSelect?: boolean
  /** 选中的那条路径（各级的 value）。 */
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[], options: CascaderOption[]) => void
}

interface MultipleProps extends CascaderBase {
  /** 多选：每项前面带勾选框，父子联动；整枝勾上时框里只出一个标签（最上面那级）。 */
  multiple: true
  value?: string[][]
  defaultValue?: string[][]
  onChange?: (value: string[][]) => void
}

export type CascaderProps = SingleProps | MultipleProps

// 一条路径当一个键用：各级 value 用一个不会出现在 value 里的字符连起来
const SEP = '\u001f'
const keyOf = (path: string[]) => path.join(SEP)
const textOf = (o: CascaderOption) => o.text ?? (typeof o.label === 'string' || typeof o.label === 'number' ? String(o.label) : o.value)
const defaultDisplay = (labels: ReactNode[]) =>
  labels.every((l) => typeof l === 'string' || typeof l === 'number') ? labels.join(' / ') : labels.flatMap((l, i) => (i ? [' / ', l] : [l]))

interface Entry {
  option: CascaderOption
  path: string[]
  options: CascaderOption[]
  /** 自己或某一级上级禁用了。 */
  off: boolean
}

/**
 * 级联选择：一列一列往下选（省、市、区那种），点到最后一级选上、关上。
 * 能打字按整条路径搜，多选时每项带勾选框、父子联动。键盘上下走、右进下一列、左回上一列、回车选中，退出键关上。
 */
export function Cascader(props: CascaderProps) {
  const {
    options,
    placeholder,
    expandTrigger = 'click',
    allowClear = true,
    disabled = false,
    error = false,
    size = 'md',
    border = 'normal',
    displayRender = defaultDisplay,
    listHeight = 256,
    notFound = '没有匹配的选项',
    id,
    className,
    style,
  } = props
  const multiple = props.multiple === true
  const changeOnSelect = !multiple && (props as SingleProps).changeOnSelect === true
  const searchable = multiple || props.showSearch === true

  // 每条路径一项，先根后子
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

  // 单选：一条路径；多选：好几条。统一按路径数组记
  const toPaths = (v: string[] | string[][] | undefined) => (v === undefined ? undefined : multiple ? (v as string[][]) : (v as string[]).length ? [v as string[]] : [])
  const [paths, setPaths] = useControlled<string[][]>(toPaths(props.value), toPaths(props.defaultValue) ?? [], (next) => {
    if (multiple) (props.onChange as MultipleProps['onChange'])?.(next)
    else (props.onChange as SingleProps['onChange'])?.(next[0] ?? [], next[0] ? entries.get(keyOf(next[0]))?.options ?? [] : [])
  })
  const checked = useMemo(() => (multiple ? conduct(index, paths.map(keyOf)) : null), [multiple, index, paths])

  const [search, setSearch] = useState('')
  const [focused, setFocused] = useState(false)
  // 正展开着的那条路径（最后一项是键盘、鼠标停着的那项），各列跟着它出
  const [active, setActive] = useState<string[]>(() => (!multiple && (props.open ?? props.defaultOpen) ? paths[0] ?? [] : []))
  const inputRef = useRef<HTMLInputElement>(null)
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
  // 打开时展开到选中的那条路径；关上时清掉打的字
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setActive(multiple ? [] : paths[0] ?? [])
    else setSearch('')
  }

  const needle = search.trim().toLowerCase()
  // 搜索结果：每条能选的路径（单选默认只到最后一级，changeOnSelect、多选时每一级都算），整条路径的字里有关键词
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

  // 各列：第一列是最上面一级，之后每一列是 active 里那一项的孩子
  const columns = useMemo(() => {
    const cols: { list: CascaderOption[]; path: string[] }[] = [{ list: options, path: [] }]
    for (let i = 0; i < active.length; i++) {
      const e = entries.get(keyOf(active.slice(0, i + 1)))
      if (!e?.option.children?.length) break
      cols.push({ list: e.option.children, path: active.slice(0, i + 1) })
    }
    return cols
  }, [options, entries, active])

  const selectedKey = !multiple && paths[0] ? keyOf(paths[0]) : undefined
  const onSelectedPath = (path: string[]) => !multiple && !!paths[0] && path.every((v, i) => paths[0][i] === v)

  const commitSingle = (e: Entry, close: boolean) => {
    if (selectedKey !== keyOf(e.path)) setPaths([e.path])
    if (close) popup.setOpen(false)
  }
  const toggle = (e: Entry) => {
    if (!checked || e.off) return
    const next = toggleCheck(index, checked.checked, keyOf(e.path), !checked.checked.has(keyOf(e.path)))
    setPaths(pickChecked(index, next.checked, 'parent').map((k) => entries.get(k)!.path))
  }

  // 点一项：有下一级就展开（单选 changeOnSelect 时顺带选上）；最后一级单选选上并关上，多选勾上或去掉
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
    setPaths(pickChecked(index, next.checked, 'parent').map((k) => entries.get(k)!.path))
  }

  // 键盘走到哪一项时把它滚进那一列看得见的地方
  const menuRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!open || !menu) return
    const lists = menu.classList.contains('lark-cascader__menu__list') ? [menu] : Array.from(menu.querySelectorAll<HTMLElement>('.lark-cascader__menu__level__list'))
    for (const list of lists) {
      scrollIntoContainer(list, list.querySelector<HTMLElement>('[data-lark-active]'))
    }
  }, [open, active, hitActive, needle])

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
    return { key: keyOf(p), label: displayRender(opts.map((o) => o.label), opts), disabled: entries.get(keyOf(p))?.off }
  })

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
        setPaths([])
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

  // 一列的高度：各列一样高，按最长那列算，最高 listHeight，屏幕剩下的更少时跟着收窄（每项 32 高，上下各留 2）
  const rows = Math.max(1, ...columns.map((c) => c.list.length))
  const columnHeight = `min(${Math.min(listHeight, rows * 32 + 4)}px, calc(var(--lark-popup-max-height, ${listHeight + 2}px) - 2px))`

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
      <div ref={menuRef} className="lark-cascader__menu__list" style={{ maxHeight: columnHeight, overflowY: 'auto', minWidth: 160 }}>
        {hits.length
          ? hits.map((e, i) =>
              option(e, {
                isActive: i === hitActive,
                inSearch: true,
                label: highlight(e.options.map(textOf).join(' / '), needle, 'lark-cascader__menu__option__label-highlight'),
                onClick: () => chooseHit(e),
                onHover: () => !e.off && setHitActive(i),
              }),
            )
          : empty}
      </div>
    </List>
  ) : (
    <List cascaded className="lark-cascader__menu" role="listbox" id={listId} aria-multiselectable={multiple || undefined}>
      <div ref={menuRef} className="lark-cascader__menu__level__wrapper" style={{ height: columnHeight }}>
        {columns.map((c, ci) => (
          <div key={keyOf(c.path)} className="lark-cascader__menu__level">
            <div className="lark-cascader__menu__level__list" style={{ overflowY: 'auto' }}>
              {c.list.length
                ? c.list.map((o) => {
                    const e = entries.get(keyOf([...c.path, o.value]))!
                    return option(e, {
                      isActive: active[ci] === o.value && active.length > ci,
                      inSearch: false,
                      label: o.label,
                      onClick: () => choose(e),
                      onHover: expandTrigger === 'hover' && o.children?.length && !e.off ? () => setActive(e.path) : undefined,
                    })
                  })
                : empty}
            </div>
          </div>
        ))}
      </div>
    </List>
  )

  return popup.render(trigger, menu, {
    style: { maxWidth: 'var(--lark-popup-max-width, calc(100vw - 16px))' },
    // 在列表上按下鼠标时焦点留在框里
    onMouseDown: (e) => e.preventDefault(),
  })
}
