import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { useControlled } from '../../useControlled'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { Tree, type TreeNav, type TreeNodeData } from '../tree/Tree'
import { indexTree, uncheckKey, type CheckedStrategy } from '../tree/conduct'
import { SelectorBox } from './selector'

// 结构是推的，量过的后台页面里没找到实例：框照下拉选择（ud__select__selector 一族，外层多一个 ud__treeSelect），
// 弹出层是下拉选择的那层（ud__select__dropdown）外加 ud__treeSelect__overlay，里面是列表的外框 ud__select__list 套一棵树（ud__tree）。
// 飞书样式表里 .ud__treeSelect__overlay 下面选中的节点不铺蓝底，只字变蓝，右边一个对勾。

const DEFAULT_LIST_HEIGHT = 256

interface TreeSelectBase extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'inline' | 'container'> {
  treeData: TreeNodeData[]
  placeholder?: ReactNode
  /** 能在框里打字筛节点。多选、勾选时总是能打字。 */
  showSearch?: boolean
  /** 有值时鼠标移上去能一键清空，默认能。 */
  allowClear?: boolean
  disabled?: boolean
  /** 出错的红框。 */
  error?: boolean
  size?: 'sm' | 'md' | 'lg'
  border?: 'normal' | 'noborder' | 'underlined'
  /** 一打开全部展开。 */
  treeDefaultExpandAll?: boolean
  /** 一开始展开哪些节点；不给时展开选中节点的上级。 */
  treeDefaultExpandedKeys?: string[]
  /** 下拉最高多少像素，超出在树里滚动；屏幕剩下的地方更小时还会自动收窄。 */
  listHeight?: number
  /** 搜不到时的字。 */
  notFound?: ReactNode
  /** 给里面真正的输入框的 id：表单的标签点了能聚焦到它。 */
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
  /** 多选：点节点选中或取消，选中的变成框里的标签。 */
  multiple?: boolean
  /** 每个节点前面带勾选框，父子联动（多选）。 */
  treeCheckable?: boolean
  /** 勾选时交出去的值：parent 整枝勾上只给最上面那个（默认，选了整个部门就只记部门）；child 只给叶子；all 全部。 */
  showCheckedStrategy?: CheckedStrategy
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[]) => void
}

export type TreeSelectProps = SingleProps | (MultipleProps & ({ multiple: true } | { treeCheckable: true }))

const toArray = (v: string | string[] | undefined) => (v === undefined ? undefined : Array.isArray(v) ? v : v ? [v] : [])

/**
 * 树形下拉选择：点开在框下面弹出一棵树，单选点一个节点就关上；多选或勾选时选中的变成框里的标签。
 * 能打字筛（对得上的节点标蓝、上级自动展开），键盘上下走、左右收起展开、回车选中，退格删掉最后一个标签。
 */
export function TreeSelect(props: TreeSelectProps) {
  const {
    treeData,
    placeholder,
    allowClear = true,
    disabled = false,
    error = false,
    size = 'md',
    border = 'normal',
    treeDefaultExpandAll = false,
    treeDefaultExpandedKeys,
    listHeight = DEFAULT_LIST_HEIGHT,
    notFound = '没有匹配的结果',
    id,
    className,
    style,
  } = props
  const checkable = props.treeCheckable === true
  const multiple = checkable || props.multiple === true
  const strategy = (checkable && (props as MultipleProps).showCheckedStrategy) || 'parent'
  const searchable = multiple || props.showSearch === true

  const { byKey, parentOf } = useMemo(() => {
    const byKey = new Map<string, TreeNodeData>()
    const parentOf = new Map<string, string>()
    const walk = (list: TreeNodeData[], up?: string) => {
      for (const n of list) {
        byKey.set(n.key, n)
        if (up !== undefined) parentOf.set(n.key, up)
        if (n.children) walk(n.children, n.key)
      }
    }
    walk(treeData)
    return { byKey, parentOf }
  }, [treeData])

  const [values, setValues] = useControlled<string[]>(toArray(props.value), toArray(props.defaultValue) ?? [], (next) =>
    multiple ? (props.onChange as MultipleProps['onChange'])?.(next) : (props.onChange as SingleProps['onChange'])?.(next[0] ?? '', byKey.get(next[0] ?? '')),
  )

  // 展开的节点记在这里：树每次打开都是新挂上的，展开的样子要留着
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
  // 关上时清掉打的字
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (!open) setSearch('')
  }

  const checkIndex = useMemo(() => checkable ? indexTree(treeData) : undefined, [checkable, treeData])
  const locked = (key: string) => !!(byKey.get(key)?.disabled || (checkable && byKey.get(key)?.disableCheckbox))
  const remove = (key: string) => {
    if (!locked(key)) setValues(checkIndex ? uncheckKey(checkIndex, values, key, strategy) : values.filter(v => v !== key))
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault()
        popup.setOpen(true)
      } else if (e.key === 'Backspace' && multiple && !search && values.length) remove(values[values.length - 1])
      return
    }
    // 能打字时空格留给输入框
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
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        // 跨源内嵌框架、后台窗口里点开时浏览器会补发一次窗口级失焦，焦点其实还在框上，不收起（和下拉选择一样）
        if (!e.relatedTarget && document.activeElement === e.currentTarget) return
        if (popup.contains(e.relatedTarget)) return
        setFocused(false)
        popup.setOpen(false)
      }}
      onRemove={remove}
      allowClear={allowClear}
      onClear={() => {
        setValues([])
        setSearch('')
      }}
      onMouseDown={(e) => {
        // 点框里任何地方都把焦点给输入框；点着已经拿焦点的框不让它先失焦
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
      notFound={notFound}
      height={`min(${listHeight}px, calc(var(--lark-popup-max-height, ${listHeight + 6}px) - 6px))`}
      {...(checkable
        ? {
            checkable: true,
            checkedKeys: values,
            checkedStrategy: strategy,
            // 勾完一项清掉搜的字，和点选一样（接着搜下一个）
            onCheck: (keys: string[]) => {
              setValues(keys)
              setSearch('')
            },
          }
        : {
            selectable: true,
            multiple,
            selectedKeys: values,
            showSelectedMark: !multiple,
            onSelect: (_keys: string[], { node, selected }: { node: TreeNodeData; selected: boolean }) => {
              if (multiple) setValues(selected ? [...values, node.key] : values.filter((v) => v !== node.key))
              else {
                // 单选点已经选中的那个也只是关上，不取消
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
      // 在列表上按下鼠标时焦点留在框里
      onMouseDown: (e) => e.preventDefault(),
    },
  )
}
