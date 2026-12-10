export interface RGB {
  r: number
  g: number
  b: number
}
export interface HSV {
  h: number
  s: number
  v: number
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

export function normalizeHex(input: string): string | null {
  const text = input.trim().toLowerCase()
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(text)
  if (rgb) return rgbToHex({ r: +rgb[1], g: +rgb[2], b: +rgb[3] })
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)
  if (!m) return null
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1]
  return `#${hex}`
}

export function hexToRgb(hex: string): RGB {
  const n = parseInt(hex.slice(1), 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

export const rgbToHex = ({ r, g, b }: RGB) => `#${[r, g, b].map((x) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0')).join('')}`

export function rgbToHsv({ r, g, b }: RGB): HSV {
  const [R, G, B] = [r / 255, g / 255, b / 255]
  const max = Math.max(R, G, B)
  const d = max - Math.min(R, G, B)
  let h = 0
  if (d) {
    if (max === R) h = ((G - B) / d) % 6
    else if (max === G) h = (B - R) / d + 2
    else h = (R - G) / d + 4
    h = (h * 60 + 360) % 360
  }
  return { h, s: max ? d / max : 0, v: max }
}

export function hsvToRgb({ h, s, v }: HSV): RGB {
  const f = (n: number) => {
    const k = (n + h / 60) % 6
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255
  }
  return { r: Math.round(f(5)), g: Math.round(f(3)), b: Math.round(f(1)) }
}

export const hsvToHex = (hsv: HSV) => rgbToHex(hsvToRgb(hsv))
export const hexToHsv = (hex: string) => rgbToHsv(hexToRgb(hex))

export function lightness(hex: string) {
  const { r, g, b } = hexToRgb(hex)
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255
}

export const hueColor = (h: number) => `hsl(${Math.round(h)} 100% 50%)`
export const HUE_GRADIENT = `linear-gradient(to right, ${[0, 60, 120, 180, 240, 300, 360].map(hueColor).join(', ')})`

export function resolveColor(color: string, scope?: Element): string | null {
  const name = /^var\((--[\w-]+)\)$/.exec(color.trim())?.[1] ?? (color.trim().startsWith('--') ? color.trim() : null)
  if (!name) return normalizeHex(color)
  if (typeof document === 'undefined') return null
  const element = scope?.closest('[data-lark-theme]') ?? scope?.ownerDocument.documentElement ?? document.documentElement
  const raw = element.ownerDocument.defaultView?.getComputedStyle(element).getPropertyValue(name).trim()
  return raw ? normalizeHex(raw) : null
}

export const paintOf = (color: string) => (color.trim().startsWith('--') ? `var(${color.trim()})` : color)

const HUES = ['R', 'O', 'Y', 'L', 'G', 'T', 'W', 'B', 'P', 'C']
export const FEISHU_SWATCHES: string[][] = [
  ['N00', 'N200', 'N300', 'N400', 'N500', 'N600', 'N700', 'N800', 'N900', 'N950'].map((n) => `--lark-${n}`),
  ...[100, 300, 500, 700].map((level) => HUES.map((h) => `--lark-${h}${level}`)),
]
