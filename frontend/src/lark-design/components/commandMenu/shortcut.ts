// 快捷键的写法：'mod+k'、'mod+shift+f' 这种（mod 在苹果电脑上是 ⌘，别的系统是 Ctrl），也认现成的符号写法 '⌘K'。
// 解析、判断一次按键是不是它、按系统画成键帽上的字、给读屏念的写法，照老组件库 command-menu.tsx 的同名函数移过来。

export interface ParsedShortcut {
  mod: boolean
  meta: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  /** 主键，照 KeyboardEvent.key 的写法、小写；没写主键是空串。 */
  key: string
}

type Modifier = 'mod' | 'meta' | 'ctrl' | 'alt' | 'shift'

const MODIFIERS: Record<string, Modifier> = {
  mod: 'mod',
  cmd: 'meta',
  command: 'meta',
  meta: 'meta',
  win: 'meta',
  super: 'meta',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  shift: 'shift',
}

const KEY_ALIASES: Record<string, string> = {
  esc: 'escape',
  return: 'enter',
  space: ' ',
  spacebar: ' ',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  del: 'delete',
  plus: '+',
}

/** 按 + 拆开；'mod++' 末尾那个 + 是主键本身。 */
function tokens(shortcut: string): string[] {
  const out: string[] = []
  shortcut
    .trim()
    .split('+')
    .map((t) => t.trim())
    .forEach((t, i) => {
      if (t !== '') out.push(t)
      else if (i > 0 && out.at(-1) !== '+') out.push('+')
    })
  return out
}

export function parseShortcut(shortcut: string): ParsedShortcut {
  const parsed: ParsedShortcut = { mod: false, meta: false, ctrl: false, alt: false, shift: false, key: '' }
  for (const token of tokens(shortcut)) {
    const lower = token.toLowerCase()
    const modifier = MODIFIERS[lower]
    if (modifier) parsed[modifier] = true
    else parsed.key = KEY_ALIASES[lower] ?? lower
  }
  return parsed
}

/**
 * 这次按键是不是这个组合。主键先看 key；key 不是拉丁字母、数字（俄文、希腊文键盘）或按着 Alt 时（苹果电脑上 ⌥ 会把字母变成符号），
 * 改看物理键位 code。没按 Alt 时拉丁字母照字面算，换了键位布局的键盘上打出 t 的那个键不会被当成 K。
 */
export function matchesShortcut(e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>, parsed: ParsedShortcut): boolean {
  if (parsed.key === '') return false
  const byCode =
    parsed.key.length === 1 &&
    /[a-z0-9]/.test(parsed.key) &&
    (e.altKey || !/^[a-z0-9]$/i.test(e.key)) &&
    e.code.toLowerCase() === (/[a-z]/.test(parsed.key) ? `key${parsed.key}` : `digit${parsed.key}`)
  if (e.key.toLowerCase() !== parsed.key && !byCode) return false
  if (parsed.mod) {
    if (!e.metaKey && !e.ctrlKey) return false
  } else if (e.metaKey !== parsed.meta || e.ctrlKey !== parsed.ctrl) return false
  if (e.altKey !== parsed.alt) return false
  // Shift 会被大写字母、上档符号带出来，组合里写了才查
  return !parsed.shift || e.shiftKey
}

/** 组合里有没有修饰键：有的在输入框里打字时也能用，光一个键的不抢输入框里的字。 */
export function hasModifier(parsed: ParsedShortcut): boolean {
  return parsed.mod || parsed.meta || parsed.ctrl || parsed.alt
}

/** 同一个组合的统一写法（'mod+k'、'Mod+K' 是一个键），几个快捷搜索面板抢同一个组合时拿它比。 */
export function comboKey(parsed: ParsedShortcut): string {
  return [parsed.mod && 'mod', parsed.meta && 'meta', parsed.ctrl && 'ctrl', parsed.alt && 'alt', parsed.shift && 'shift', parsed.key].filter(Boolean).join('+')
}

// 键帽上的字（苹果电脑画符号，别的系统写英文）和读屏念的名字（aria-keyshortcuts 的写法）
const KEYS: Record<string, { mac: string; other: string; aria: string }> = {
  mod: { mac: '⌘', other: 'Ctrl', aria: '' },
  meta: { mac: '⌘', other: 'Win', aria: 'Meta' },
  ctrl: { mac: '⌃', other: 'Ctrl', aria: 'Control' },
  alt: { mac: '⌥', other: 'Alt', aria: 'Alt' },
  shift: { mac: '⇧', other: 'Shift', aria: 'Shift' },
  enter: { mac: '↵', other: 'Enter', aria: 'Enter' },
  escape: { mac: 'Esc', other: 'Esc', aria: 'Escape' },
  backspace: { mac: '⌫', other: 'Backspace', aria: 'Backspace' },
  delete: { mac: '⌦', other: 'Del', aria: 'Delete' },
  tab: { mac: '⇥', other: 'Tab', aria: 'Tab' },
  ' ': { mac: 'Space', other: 'Space', aria: 'Space' },
  arrowup: { mac: '↑', other: '↑', aria: 'ArrowUp' },
  arrowdown: { mac: '↓', other: '↓', aria: 'ArrowDown' },
  arrowleft: { mac: '←', other: '←', aria: 'ArrowLeft' },
  arrowright: { mac: '→', other: '→', aria: 'ArrowRight' },
}
const GLYPHS: Record<string, string> = { '⌘': 'meta', '⌃': 'ctrl', '⌥': 'alt', '⇧': 'shift', '↵': 'enter', '⌫': 'backspace', '⌦': 'delete', '⇥': 'tab', '↑': 'arrowup', '↓': 'arrowdown', '←': 'arrowleft', '→': 'arrowright' }
const PREFORMATTED = /^[⌘⌃⌥⇧↵⌫⌦⇥↑↓←→]+[A-Za-z0-9]?$/

/** 拆成一个个键的名字（mod、shift、k……），现成的符号写法 '⌘K' 一个字一个键。 */
function names(shortcut: string): string[] {
  return tokens(shortcut).flatMap((token) => {
    if (PREFORMATTED.test(token)) return Array.from(token, (ch) => GLYPHS[ch] ?? ch.toLowerCase())
    const lower = token.toLowerCase()
    return [MODIFIERS[lower] ?? KEY_ALIASES[lower] ?? lower]
  })
}

const capitalize = (s: string) => (s.length === 1 ? s.toUpperCase() : s.charAt(0).toUpperCase() + s.slice(1))

/** 一个键帽一个字，按顺序：苹果电脑上修饰键画成符号，别的系统写成英文；字母大写，有名字的键写名字。 */
export function formatShortcut(shortcut: string, mac: boolean): string[] {
  return names(shortcut).map((n) => (KEYS[n] ? (mac ? KEYS[n].mac : KEYS[n].other) : capitalize(n)))
}

/** aria-keyshortcuts 的写法：'mod+shift+f' 在苹果电脑上是 'Meta+Shift+F'，别的系统 'Control+Shift+F'。 */
export function ariaShortcut(shortcut: string, mac: boolean): string {
  return names(shortcut)
    .map((n) => (n === 'mod' ? (mac ? 'Meta' : 'Control') : (KEYS[n]?.aria ?? capitalize(n))))
    .join('+')
}

let mac: boolean | undefined
/** 是不是苹果系统（画 ⌘、⌥ 的那种）；系统不会变，读一次记住。 */
export function isMac(): boolean {
  if (mac === undefined) {
    const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { userAgentData?: { platform?: string } })
    mac = /mac|iphone|ipad|ipod/i.test(nav?.userAgentData?.platform ?? nav?.platform ?? '')
  }
  return mac
}
