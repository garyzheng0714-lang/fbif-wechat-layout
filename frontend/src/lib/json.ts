import type { Json } from './kernel-bridge'

// 规则、页脚、素材这类纯 JSON 数据的两个小工具，各页共用这一份。

/** 普通对象（不是数组、不是 null）。 */
export const isObj = (value: unknown): value is Record<string, Json> => !!value && typeof value === 'object' && !Array.isArray(value)

/** 深拷贝一份 JSON 数据；undefined 当 null。 */
export const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value ?? null))
