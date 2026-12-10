import type { CoverImage, Draft, Platform } from './types'

// 字数与服务端同口径：合并空白后按字符数；halfWidth（头条号）时英文字母、数字等半角字符两个算一个字
// （api/distribution_platforms.go titleLength）。
export function charCount(value: string, halfWidth = false): number {
  const chars = Array.from(String(value || '').replace(/\s+/g, ' ').trim())
  if (!halfWidth) return chars.length
  const ascii = chars.filter(ch => (ch.codePointAt(0) ?? 0) < 0x80).length
  return chars.length - ascii + Math.floor(ascii / 2)
}

export interface Counter {
  length: number
  /** 不合要求时说哪里不对。 */
  text: string
  invalid: boolean
}

export function counterState(value: string, max: number, min = 0, halfWidth = false): Counter {
  const chars = charCount(value)
  const length = charCount(value, halfWidth)
  if (max > 0 && length > max) return { length, text: `超出 ${length - max} 字`, invalid: true }
  if (min > 0 && chars > 0 && chars < min) return { length, text: `至少 ${min} 字`, invalid: true }
  if (chars === 0) return { length, text: '不能为空', invalid: true }
  return { length, text: '', invalid: false }
}

export type Field = 'title' | 'summary'

/** 摘要框只在平台收摘要、或摘要有问题时出现。 */
export function showsSummary(platform: Platform): boolean {
  return platform.summary_max > 0 || platform.summary_issue
}

export function fieldValue(platform: Platform, draft: Draft, field: Field): string {
  return draft[field] ?? platform[field] ?? ''
}

export function fieldCounter(platform: Platform, value: string, field: Field): Counter {
  return field === 'title'
    ? counterState(value, platform.title_max, platform.title_min, Boolean(platform.title_half_width))
    : counterState(value, platform.summary_max)
}

/** 现在的封面排第一，后面是可选的大图（已上传的、正文里的），同一张只列一次。 */
export function coverChoices(platform: Platform): (CoverImage & { current?: boolean })[] {
  const choices: (CoverImage & { current?: boolean })[] = []
  const seen = new Set<string>()
  if (platform.cover?.url) {
    choices.push({ ...platform.cover, current: true })
    seen.add(platform.cover.url)
  }
  for (const candidate of platform.candidates ?? []) {
    if (seen.has(candidate.url)) continue
    seen.add(candidate.url)
    choices.push(candidate)
  }
  return choices
}

export function coverTooSmall(platform: Platform, image: CoverImage): boolean {
  return Boolean(image.width && image.height && (image.width < platform.cover_min_width || image.height < platform.cover_min_height))
}

/** 封面能不能交：没有封面问题，或者人选了另一张够大的图。 */
export function coverReady(platform: Platform, selectedURL: string): boolean {
  const selected = coverChoices(platform).find(image => image.url === selectedURL)
  if (selected && coverTooSmall(platform, selected)) return false
  return !platform.cover_issue || selectedURL !== platform.cover?.url
}

export function selectedCover(platform: Platform, draft: Draft): string {
  return draft.coverURL ?? platform.cover?.url ?? ''
}

/** 页面里改过、且合乎要求的标题、摘要：上传封面时一起交；没改或不合要求的不带。 */
export function typedText(platform: Platform, draft: Draft): Partial<Record<Field, string>> {
  const out: Partial<Record<Field, string>> = {}
  const fields: Field[] = showsSummary(platform) ? ['title', 'summary'] : ['title']
  for (const field of fields) {
    const value = draft[field]
    if (value === undefined || value === (platform[field] ?? '')) continue
    if (!fieldCounter(platform, value, field).invalid) out[field] = value
  }
  return out
}

const BUSY = new Set(['排队中', '同步中', '发布中', '平台审核中'])

/** 同步、发布、平台审核还没出结果：隔一会儿再取，文章链接一出来就显示。 */
export function stillWorking(platforms: Platform[]): boolean {
  return platforms.some(platform => BUSY.has(platform.status))
}

/** 保存、换封面后这个平台现在怎样了。 */
export function outcomeText(prefix: string, platform: Platform | undefined): string {
  if (platform?.needs_fix) return `${prefix}，还要改：${platform.reason || ''}`
  if (platform?.editable) return `${prefix}，正在排队同步`
  return `${prefix}，${platform?.status || '正在同步'}`
}

export function sameTitle(a: string | undefined, b: string | undefined): boolean {
  return String(a || '').replace(/\s+/g, '') === String(b || '').replace(/\s+/g, '')
}
