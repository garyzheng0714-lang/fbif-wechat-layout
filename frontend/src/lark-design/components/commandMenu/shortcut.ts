export interface ParsedShortcut {
  mod: boolean
  meta: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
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
  return !parsed.shift || e.shiftKey
}

export function hasModifier(parsed: ParsedShortcut): boolean {
  return parsed.mod || parsed.meta || parsed.ctrl || parsed.alt
}

export function comboKey(parsed: ParsedShortcut): string {
  return [parsed.mod && 'mod', parsed.meta && 'meta', parsed.ctrl && 'ctrl', parsed.alt && 'alt', parsed.shift && 'shift', parsed.key].filter(Boolean).join('+')
}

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

function names(shortcut: string): string[] {
  return tokens(shortcut).flatMap((token) => {
    if (PREFORMATTED.test(token)) return Array.from(token, (ch) => GLYPHS[ch] ?? ch.toLowerCase())
    const lower = token.toLowerCase()
    return [MODIFIERS[lower] ?? KEY_ALIASES[lower] ?? lower]
  })
}

const capitalize = (s: string) => (s.length === 1 ? s.toUpperCase() : s.charAt(0).toUpperCase() + s.slice(1))

export function formatShortcut(shortcut: string, mac: boolean): string[] {
  return names(shortcut).map((n) => (KEYS[n] ? (mac ? KEYS[n].mac : KEYS[n].other) : capitalize(n)))
}

export function ariaShortcut(shortcut: string, mac: boolean): string {
  return names(shortcut)
    .map((n) => (n === 'mod' ? (mac ? 'Meta' : 'Control') : (KEYS[n]?.aria ?? capitalize(n))))
    .join('+')
}

let mac: boolean | undefined
export function isMac(): boolean {
  if (mac === undefined) {
    const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { userAgentData?: { platform?: string } })
    mac = /mac|iphone|ipad|ipod/i.test(nav?.userAgentData?.platform ?? nav?.platform ?? '')
  }
  return mac
}
