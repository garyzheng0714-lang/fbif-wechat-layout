// 素材库引用：规则里图片写成 {{asset#素材编号}}，渲染时再换成真地址。

export interface AssetOption {
  id: string
  label: string
  /** 能直接显示的缩略图地址 */
  thumb: string
}

const ASSET_REF = /^\{\{asset#([a-z0-9_-]+)\}\}$/i

/** {{asset#id}} 里的素材编号；不是这个写法给空串。 */
export const assetIdOf = (value: unknown) => ASSET_REF.exec(String(value ?? '').trim())?.[1] ?? ''

/** 素材编号写回 {{asset#id}}；空编号给空串（不放图片）。 */
export const assetRef = (id: string) => (id ? `{{asset#${id}}}` : '')
