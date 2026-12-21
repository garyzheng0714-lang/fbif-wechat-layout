const normalizeSearchText = (value: unknown): string =>
  (Array.isArray(value) ? value.join(' ') : String(value ?? '')).toLowerCase()

export function createSearchMatcher(query: string | null | undefined): ((value: unknown) => boolean) | null {
  const needle = String(query ?? '').trim().toLowerCase()
  if (!needle) return null
  const parts = needle.split(/\s+/)
  return (value: unknown) => {
    const hay = normalizeSearchText(value)
    return parts.every((part) => hay.includes(part))
  }
}
