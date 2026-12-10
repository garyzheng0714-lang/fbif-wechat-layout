import { Search, X } from 'lucide-react'
import { useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useGlide } from '../../useGlide'
import { useMediaQuery } from '../../useMediaQuery'
import { Avatar } from '../avatar/Avatar'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { Input } from '../input/Input'
import { Radio, RadioGroup } from '../radio/Radio'
import { PaneTabs } from '../tabs/PaneTabs'
import { indexTree, uncheckKey, type CheckedStrategy } from '../tree/conduct'
import { Tree, type TreeNodeData } from '../tree/Tree'

export interface TransferItem extends TreeNodeData {
  /** 副说明（如部门、职务、分组标签）。 */
  subtitle?: ReactNode
  /** 真实头像地址（选人场景必传）。 */
  avatar?: string
  /** 右侧已选列表中显示的短标签（如「分组」「外部」）。 */
  badge?: ReactNode
  children?: TransferItem[]
}

export interface TransferPickerProps {
  /** 可选树形或平铺数据。 */
  items: TransferItem[]
  /** 已选中的节点 key 列表。 */
  value?: string[]
  defaultValue?: string[]
  onChange?: (keys: string[], items: TransferItem[]) => void
  /** 是否开启顶部「全部 / 部分」范围切换（参考飞书权限范围与席位分配弹窗）。 */
  scopeToggle?: {
    allLabel?: ReactNode
    partialLabel?: ReactNode
    scope?: 'all' | 'partial'
    defaultScope?: 'all' | 'partial'
    onScopeChange?: (scope: 'all' | 'partial') => void
  }
  /** 顶部提示条（如剩余席位提示）。 */
  notice?: ReactNode
  searchPlaceholder?: string
  /** 已选计数文案，默认「已选：N 项」。 */
  selectedSummary?: (count: number) => ReactNode
  emptyText?: ReactNode
  /** 勾选回传策略：child 仅叶子（选人常用）、parent 整枝合并（选部门/用户组常用）、all 全部。默认 parent。 */
  checkedStrategy?: CheckedStrategy
  /** 双栏区域高度，默认 368（对照飞书 .auc__admin-transfer 实测值）。 */
  height?: number
  disabled?: boolean
  className?: string
  style?: CSSProperties
}

const MOBILE = '(max-width: 639.98px)'

function flattenItems(list: TransferItem[], map: Map<string, TransferItem>) {
  for (const item of list) {
    map.set(item.key, item)
    if (item.children?.length) flattenItems(item.children, map)
  }
}

function decorateTree(list: TransferItem[]): TreeNodeData[] {
  return list.map((item) => {
    const labelText = item.text ?? (typeof item.title === 'string' ? item.title : undefined)
    const visual =
      item.avatar !== undefined ? (
        <Avatar size={24} src={item.avatar}>
          {labelText?.slice(0, 1)}
        </Avatar>
      ) : (
        item.icon
      )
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

/** 飞书双栏穿梭 / 组织范围选择器：宽屏照 .auc__admin-transfer 50/50 并排，手机（<= 639.98px）自动切为「待选 / 已选」双页签单栏。 */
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

  const itemMap = useMemo(() => {
    const m = new Map<string, TransferItem>()
    flattenItems(items, m)
    return m
  }, [items])

  const checkIndex = useMemo(() => indexTree(items), [items])
  const treeData = useMemo(() => decorateTree(items), [items])

  const protectedKeys = keys.filter((key) => {
    const item = itemMap.get(key)
    return !item || item.disabled || item.disableCheckbox
  })

  const emitChange = (requested: string[]) => {
    // 当前批次没加载到的选项和已锁定项都不能被左树或右侧的批量操作移除。
    const nextKeys = [...new Set([...requested, ...protectedKeys])]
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

  const showDual = !scopeToggle || scope === 'partial'

  const panelProps = (key: 'source' | 'selected') => mobile ? {
    role: 'tabpanel',
    id: `${id}-${key}`,
    'aria-labelledby': `${id}-tab-${key}`,
    hidden: mobileTab !== key,
  } : {}

  const leftPane = (
    <div {...panelProps('source')} onFocusCapture={() => setMobileTab('source')} className="lark-transfer__pane lark-transfer__pane--left">
      <div className="lark-transfer__search">
        <Input value={query} onChange={setQuery} prefix={<Search />} placeholder={searchPlaceholder} allowClear disabled={disabled} />
      </div>
      <div className="lark-transfer__tree">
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
    <div {...panelProps('selected')} onFocusCapture={() => setMobileTab('selected')} className="lark-transfer__pane lark-transfer__pane--right">
      <div className="lark-transfer__right-head">
        <span className="lark-transfer__summary">
          {selectedSummary ? selectedSummary(selectedItems.length) : `已选：${selectedItems.length} 项`}
        </span>
        {selectedItems.some((item) => !item.disabled && !item.disableCheckbox) && !disabled && (
          <Button variant="text" color="primary" size="sm" onClick={() => emitChange([])}>
            清空
          </Button>
        )}
      </div>
      <div ref={pickedGlide.ref} className="lark-transfer__selected">
        {pickedGlide.layer}
        {selectedItems.length === 0 ? (
          <div className="lark-transfer__empty">{emptyText}</div>
        ) : (
          selectedItems.map((it) => {
            const text = it.text ?? (typeof it.title === 'string' ? it.title : undefined)
            return (
              <div key={it.key} className="lark-transfer__picked" data-glide="">
                <div className="lark-transfer__picked-main">
                  {it.avatar !== undefined ? (
                    <Avatar size={28} src={it.avatar}>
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
                  <button
                    type="button"
                    className="lark-transfer__remove"
                    aria-label={`移除 ${text ?? it.key}`}
                    onClick={() => emitChange(uncheckKey(checkIndex, keys, it.key, checkedStrategy))}
                  >
                    {iconNode(<X />)}
                  </button>
                )}
              </div>
            )
          })
        )}
      </div>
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
