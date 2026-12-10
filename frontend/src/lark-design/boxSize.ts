type Styles = Pick<
  CSSStyleDeclaration,
  | 'width'
  | 'height'
  | 'boxSizing'
  | 'paddingTop'
  | 'paddingRight'
  | 'paddingBottom'
  | 'paddingLeft'
  | 'borderTopWidth'
  | 'borderRightWidth'
  | 'borderBottomWidth'
  | 'borderLeftWidth'
>

export function sizeFromStyles(cs: Styles): { width: number; height: number } | null {
  const width = parseFloat(cs.width)
  const height = parseFloat(cs.height)
  if (Number.isNaN(width) || Number.isNaN(height)) return null
  if (cs.boxSizing === 'border-box') return { width, height }
  const px = (...values: string[]) => values.reduce((sum, v) => sum + (parseFloat(v) || 0), 0)
  return {
    width: width + px(cs.paddingLeft, cs.paddingRight, cs.borderLeftWidth, cs.borderRightWidth),
    height: height + px(cs.paddingTop, cs.paddingBottom, cs.borderTopWidth, cs.borderBottomWidth),
  }
}

export function boxSize(el: Element): { width: number; height: number } {
  const size = sizeFromStyles(getComputedStyle(el))
  if (size) return size
  const rect = el.getBoundingClientRect()
  return { width: rect.width, height: rect.height }
}

export function shownScale(shown: number, real: number): number {
  if (!(shown > 0) || !(real > 0)) return 1
  const scale = shown / real
  return Math.abs(scale - 1) < 0.001 ? 1 : scale
}
