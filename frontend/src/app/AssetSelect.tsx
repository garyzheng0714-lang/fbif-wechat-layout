import type { ReactNode } from 'react'
import { Button, Select, Tooltip } from 'lark-design'
import { ImageOff, RotateCcw } from 'lucide-react'
import { assetIdOf, assetRef, type AssetOption } from '../lib/assets'
import './asset-select.css'

// 从素材库选图（红线 10 不手填网址）：规则后台、公众号底部区域、FoodTalks 拖尾共用这一个。
// 值是 {{asset#id}}（空串是不放图片）；值是别的网址时下拉显示占位字。

export function AssetSelect({
  value,
  thumb,
  assets,
  onChange,
  emptyLabel = '不放图片',
  placeholder = '从素材库选图',
  onReset,
  disabled,
  extra,
}: {
  value: string
  /** 当前图的缩略图地址，空就画占位图标 */
  thumb: string
  assets: AssetOption[]
  onChange: (value: string) => void
  /** 空选项的字；false 不给空选项 */
  emptyLabel?: string | false
  placeholder?: string
  /** 给了就在后面放一个恢复默认的图标按钮 */
  onReset?: () => void
  disabled?: boolean
  /** 末尾再放的东西（规则后台放上传按钮） */
  extra?: ReactNode
}) {
  const current = assetIdOf(value)
  const options = assets.map(asset => ({
    value: asset.id,
    text: asset.label,
    label: (
      <span className="asset-select-option">
        <img src={asset.thumb} alt="" />
        <span>{asset.label}</span>
      </span>
    ),
  }))
  return (
    <div className="asset-select">
      <span className="asset-select-thumb">{thumb ? <img src={thumb} alt="" /> : <ImageOff aria-hidden />}</span>
      <Select
        showSearch
        disabled={disabled}
        placeholder={placeholder}
        value={current || (value || emptyLabel === false ? undefined : '')}
        onChange={id => (id || emptyLabel !== false) && onChange(assetRef(id))}
        options={emptyLabel === false ? options : [{ value: '', label: emptyLabel }, ...options]}
      />
      {onReset && (
        <Tooltip title="恢复默认">
          <Button variant="icon" icon={<RotateCcw />} aria-label="恢复默认" disabled={disabled} onClick={onReset} />
        </Tooltip>
      )}
      {extra}
    </div>
  )
}
