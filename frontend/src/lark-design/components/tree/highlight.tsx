import type { ReactNode } from 'react'

/** 把一段字里和关键词一样的部分（不分大小写）包进带 className 的 span，没有关键词或对不上就原样返回。树、级联选择搜索时共用。 */
export function highlight(text: string, needle: string, className: string): ReactNode {
  const q = needle.trim().toLowerCase()
  if (!q) return text
  const lower = text.toLowerCase()
  const parts: ReactNode[] = []
  let from = 0
  for (let at = lower.indexOf(q); at >= 0; at = lower.indexOf(q, from)) {
    if (at > from) parts.push(text.slice(from, at))
    parts.push(
      <span key={at} className={className}>
        {text.slice(at, at + q.length)}
      </span>,
    )
    from = at + q.length
  }
  if (!parts.length) return text
  if (from < text.length) parts.push(text.slice(from))
  return parts
}
