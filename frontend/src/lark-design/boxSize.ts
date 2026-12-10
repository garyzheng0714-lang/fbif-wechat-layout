// 一个元素真实占的宽高（含内边距和边框），按浏览器排版算出来的数取，进出场动画的缩放不影响它。
// 不用 offsetWidth / offsetHeight：有的浏览器会把这两个数报小（2026-12-05 在 RoxyBrowser 里量到小约 3%，
// 弹出层因此压住触发它的框、下拉比框窄），而排版算出来的数和画出来的一致。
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

/** 从算好的样式里取宽高；取不出来（行内元素的宽高是 auto）返回 null。 */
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
