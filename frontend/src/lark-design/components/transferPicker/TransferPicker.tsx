import { Close, Search } from '../../icons'
import { useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useGlide } from '../../useGlide'
import { useMediaQuery } from '../../useMediaQuery'
import { Avatar, type AvatarProps } from '../avatar/Avatar'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { VirtualRows } from '../list/VirtualRows'
import { Input } from '../input/Input'
import { Radio, RadioGroup } from '../radio/Radio'
import { PaneTabs, panePanelProps } from '../tabs/PaneTabs'
import { Tooltip } from '../tooltip/Tooltip'
import { clearEditable, indexTree, uncheckKey, type CheckedStrategy } from '../tree/conduct'
import { Tree, type TreeNodeData } from '../tree/Tree'

export interface TransferItem extends TreeNodeData {
  subtitle?: ReactNode
  avatar?: string
  badge?: ReactNode
  children?: TransferItem[]
}

export interface TransferPickerProps {
  items: TransferItem[]
  value?: string[]
  defaultValue?: string[]
  onChange?: (keys: string[], items: TransferItem[]) => void
  scopeToggle?: {
    allLabel?: ReactNode
    partialLabel?: ReactNode
    scope?: 'all' | 'partial'
    defaultScope?: 'all' | 'partial'
    onScopeChange?: (scope: 'all' | 'partial') => void
  }
  notice?: ReactNode
  searchPlaceholder?: string
  selectedSummary?: (count: number) => ReactNode
  emptyText?: ReactNode
  checkedStrategy?: CheckedStrategy
  height?: number
  disabled?: boolean
  className?: string
  style?: CSSProperties
}

const MOBILE = '(max-width: 639.98px)'
const isInteractiveItem = (item: TransferItem) =>
  (typeof item.title === 'object' && item.title != null) ||
  (typeof item.subtitle === 'object' && item.subtitle != null) ||
  (typeof item.badge === 'object' && item.badge != null)

const AVATAR_COLORS: NonNullable<AvatarProps['color']>[] = ['blue', 'wathet', 'turquoise', 'green', 'orange', 'purple', 'indigo', 'violet']

function avatarColorOf(key: string): NonNullable<AvatarProps['color']> {
  let hash = 0
  for (const ch of key) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return AVATAR_COLORS[hash % AVATAR_COLORS.length]
}

function decorateTree(list: TransferItem[]): TreeNodeData[] {
  return list.map((item) => {
    const labelText = item.text ?? (typeof item.title === 'string' ? item.title : undefined)
    const visual =
      item.avatar !== undefined ? (
        <Avatar size={24} src={item.avatar || undefined} color={avatarColorOf(item.key)}>
          {labelText?.slice(0, 1)}
        </Avatar>
      ) : item.icon != null ? (
        <span className="lark-transfer__node-icon">{item.icon}</span>
      ) : undefined
    return {
      key: item.key,
      text: labelText,
      disabled: item.disabled,
      disableCheckbox: item.disableCheckbox,
      icon: visual,
      title: (
        <span className="lark-transfer__node">
          <span className="lark-transfer__node-title">{item.title}</span>
          {item.badge != null && <span className="lark-transfer__node-badge">{item.badge}</span>}
          {item.subtitle != null && <span className="lark-transfer__node-sub">{item.subtitle}</span>}
        </span>
      ),
      children: item.children?.length ? decorateTree(item.children) : undefined,
    }
  })
}

export function TransferPicker({
  items,
  value,
  defaultValue = [],
  onChange,
  scopeToggle,
  notice,
  searchPlaceholder = '搜索名称',
  selectedSummary,
  emptyText = '尚未选择任何项',
  checkedStrategy = 'parent',
  height = 368,
  disabled = false,
  className,
  style,
}: TransferPickerProps) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [mobileTab, setMobileTab] = useState<'source' | 'selected'>('source')
  const mobile = useMediaQuery(MOBILE)
  const pickedGlide = useGlide({ cls: 'lark-transfer__glide', tag: 'div' })
  const [keys, setKeys] = useControlled<string[]>(value, defaultValue)
  const [scope, setScope] = useControlled<'all' | 'partial'>(
    scopeToggle?.scope,
    scopeToggle?.defaultScope ?? 'partial',
    scopeToggle?.onScopeChange,
  )

  const checkIndex = useMemo(() => indexTree(items), [items])
  const itemMap = checkIndex.nodes
  const isFlat = useMemo(() => !items.some((item) => Boolean(item.children?.length)), [items])
  const treeData = useMemo(() => decorateTree(items), [items])

  const emitChange = (nextKeys: string[]) => {
    setKeys(nextKeys)
    onChange?.(
      nextKeys,
      nextKeys.map((k) => itemMap.get(k)).filter((x): x is TransferItem => x != null),
    )
  }

  const selectedItems = useMemo(
    () => keys.map((k) => itemMap.get(k)).filter((x): x is TransferItem => x != null),
    [keys, itemMap],
  )

  const selectedKeys = useMemo(() => selectedItems.map(item => item.key), [selectedItems])
  const showDual = !scopeToggle || scope === 'partial'

  const leftPane = (
    <div {...panePanelProps(id, 'source', mobileTab, mobile)} onFocusCapture={() => setMobileTab('source')} className="lark-transfer__pane lark-transfer__pane--left">
      <div className="lark-transfer__search">
        <Input value={query} onChange={setQuery} prefix={<Search />} placeholder={searchPlaceholder} allowClear disabled={disabled} />
      </div>
      <div className={cx('lark-transfer__tree', isFlat && 'lark-transfer__tree--flat')}>
        <Tree
          treeData={treeData}
          checkable
          defaultExpandAll
          checkedKeys={keys}
          checkedStrategy={checkedStrategy}
          searchValue={query}
          disabled={disabled}
          onCheck={(next) => emitChange(next)}
        />
      </div>
    </div>
  )

  const rightPane = (
    <div {...panePanelProps(id, 'selected', mobileTab, mobile)} onFocusCapture={() => setMobileTab('selected')} className="lark-transfer__pane lark-transfer__pane--right">
      <div className="lark-transfer__right-head">
        <span className="lark-transfer__summary">
          {selectedSummary ? selectedSummary(selectedItems.length) : `已选：${selectedItems.length} 项`}
        </span>
        {selectedItems.some((item) => !item.disabled && !item.disableCheckbox) && !disabled && (
          <Button variant="text" color="primary" size="sm" onClick={() => emitChange(clearEditable(checkIndex, keys))}>
            清空
          </Button>
        )}
      </div>
      <VirtualRows
        items={selectedItems} rowKeys={selectedKeys} viewport={height} estimate={42} gap={2} retain={isInteractiveItem}
        ref={pickedGlide.ref} className="lark-transfer__selected" leading={pickedGlide.layer}
        empty={<div className="lark-transfer__empty">{emptyText}</div>}
      >
        {(it) => {
          const text = it.text ?? (typeof it.title === 'string' ? it.title : undefined)
          const removeLabel = `移除 ${text ?? it.key}`
          return (
            <div key={it.key} className="lark-transfer__picked" data-glide="">
              <div className="lark-transfer__picked-main">
                {it.avatar !== undefined ? (
                  <Avatar size={28} src={it.avatar || undefined} color={avatarColorOf(it.key)}>
                    {text?.slice(0, 1)}
                  </Avatar>
                ) : (
                  it.icon != null && <span className="lark-transfer__picked-icon">{it.icon}</span>
                )}
                <div className="lark-transfer__picked-text">
                  <div className="lark-transfer__picked-name">
                    <span>{it.title}</span>
                    {it.badge != null && <span className="lark-transfer__node-badge">{it.badge}</span>}
                  </div>
                  {it.subtitle != null && <div className="lark-transfer__picked-sub">{it.subtitle}</div>}
                </div>
              </div>
              {!disabled && !it.disabled && !it.disableCheckbox && (
                <Tooltip title={removeLabel}>
                  <button
                    type="button"
                    className="lark-transfer__remove"
                    aria-label={removeLabel}
                    onClick={() => emitChange(uncheckKey(checkIndex, keys, it.key, checkedStrategy))}
                  >
                    {iconNode(<Close />)}
                  </button>
                </Tooltip>
              )}
            </div>
          )
        }}
      </VirtualRows>
    </div>
  )

  return (
    <div className={cx('lark-transfer', mobile && 'lark-transfer--mobile', disabled && 'lark-transfer--disabled', className)} style={style}>
      {notice != null && <div className="lark-transfer__notice">{notice}</div>}
      {scopeToggle && (
        <div className="lark-transfer__scope">
          <RadioGroup value={scope} onChange={(v) => setScope(v as 'all' | 'partial')} disabled={disabled}>
            <Radio value="all">{scopeToggle.allLabel ?? '全部'}</Radio>
            <Radio value="partial">{scopeToggle.partialLabel ?? '部分范围'}</Radio>
          </RadioGroup>
        </div>
      )}
      {showDual && (
        <div className="lark-transfer__box" style={{ height: mobile ? undefined : height }}>
          {mobile && (
            <PaneTabs<'source' | 'selected'>
              id={id} label="选择范围切换"
              items={[{ key: 'source', label: '待选' }, { key: 'selected', label: `已选 (${selectedItems.length})` }]}
              active={mobileTab} onChange={setMobileTab}
              className="lark-transfer__mobile-tabs" tabClassName="lark-transfer__mobile-tab"
            />
          )}
          <div className={mobile ? 'lark-transfer__mobile-body' : 'lark-transfer__panes'} style={mobile ? { height: Math.min(height, 340) } : undefined}>
            {leftPane}
            {rightPane}
          </div>
        </div>
      )}
    </div>
  )
}
