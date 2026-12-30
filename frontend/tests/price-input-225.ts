import { expect } from 'vitest'
import { act, fireEvent } from '@testing-library/react'
import { flushInlineEdit } from '../src/editor/SiteBodyEditor'

export const priceEdits = ['选删重输', '先续写再选删重输', '逐字退格重输', '只追加', '选删后撤回删除', '退格后撤回删除'] as const
export const extraPrice = '是旧价，现价梨13元'

// jsdom 没有键盘默认输入。只在选区对应的原 Text 上执行按键，整页撤销由编辑器接管。
export function editPrice(p: Element, mode: typeof priceEdits[number] | '直接替换撤回', repeatOnly = false, from = 0) {
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  const strong = p.querySelector('strong')!
  const word = strong.textContent!
  const text = Array.from(strong.childNodes).find(n => /1[02]/.test(n.nodeValue || '')) as Text
  const start = text.data.indexOf('1', from)
  const digits = text.data.slice(start, start + 2)
  const selection = window.getSelection()!
  const input = (node: Text, from: number, to: number, inputType: string, data = '') => {
    const range = document.createRange()
    range.setStart(node, from)
    range.setEnd(node, to)
    if (inputType === 'historyUndo') range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
    const undo = inputType === 'historyUndo'
    const key = undo ? 'z' : data || 'Backspace'
    expect(fireEvent.keyDown(p, { key, ctrlKey: undo })).toBe(true)
    const init = { inputType, data: undo ? null : data || null }
    expect(fireEvent(p, new window.InputEvent('beforeinput', { ...init, bubbles: true, cancelable: true }))).toBe(true)
    if (data && to > from) node.replaceData(from, to - from, data)
    else if (data) node.insertData(from, data)
    else if (range.collapsed) node.deleteData(from - 1, 1)
    else range.deleteContents()
    fireEvent.input(p, init)
    selection.removeAllRanges()
  }
  const append = () => {
    const tail = strong.lastChild as Text
    for (const ch of extraPrice) input(tail, tail.length, tail.length, 'insertText', ch)
  }
  if (mode === '先续写再选删重输') append()
  if (mode === '直接替换撤回') {
    input(text, start, start + 2, 'insertText', '9')
    expect(strong.textContent).toBe(word.replace(digits, '9'))
    input(text, start, start + 1, 'historyUndo', digits)
    expect(strong.textContent).toBe(word)
  } else if (mode !== '只追加') {
    const before = text.data
    if (mode.includes('退格')) {
      for (const pos of [start + 2, start + 1]) input(text, pos, pos, 'deleteContentBackward')
    } else {
      input(text, start, start + 2, 'deleteContentBackward')
    }
    expect(text.data).toBe(before.slice(0, start) + before.slice(start + digits.length))
    if (mode.endsWith('撤回删除')) input(text, start, start, 'historyUndo', digits)
    else for (const [i, ch] of Array.from(digits).entries()) input(text, start + i, start + i, 'insertText', ch)
  }
  if (repeatOnly) return
  if (mode !== '先续写再选删重输') append()
  expect(strong.contains(text)).toBe(true)
  expect(strong.textContent).toBe(word + extraPrice)
  fireEvent.focusOut(p)
}

export const priceVisits = ['同次重输', '再次失焦', '直接切段', '按 Escape', '同步收口', '转标题', '只看未改', '原生撤销', '原稿重输'] as const

// 先提交续写，再在原节点做同文输入。撤回下一次真实修改时，保留该次输入后的原位状态。
export function revisitPrice(body: HTMLElement, visit: typeof priceVisits[number], heading: () => void) {
  const p = body.firstElementChild!
  const original = p.querySelector('strong')!.textContent!
  const first = visit === '原稿重输'
  const valid = visit === '只看未改' || visit === '原生撤销'
  if (!first) editPrice(p, visit === '同次重输' ? '先续写再选删重输' : '只追加')
  if (visit !== '同次重输') {
    const previous = p.innerHTML
    if (visit === '只看未改') fireEvent.click(p)
    else editPrice(p, visit === '原生撤销' ? '选删后撤回删除' : '选删重输', true)
    expect(p.innerHTML).toBe(previous)
    if (visit === '按 Escape') fireEvent.keyDown(p, { key: 'Escape' })
    else if (visit === '直接切段') fireEvent.click(body.children[1])
    else if (visit === '同步收口') act(() => flushInlineEdit(body))
    else if (visit === '转标题') {
      heading()
      expect(body.firstElementChild!.tagName).toBe('H3')
    } else fireEvent.focusOut(p)
    expect(p.hasAttribute('contenteditable')).toBe(false)
  }
  const suffix = first ? '' : extraPrice
  expect(body.querySelector('strong')!.textContent).toBe(original + suffix)
  if (visit !== '转标题') {
    const side = body.children[1]
    fireEvent.click(side)
    expect(side.getAttribute('contenteditable')).toBe('true')
    const tail = side.lastChild as Text
    tail.appendData('后补')
    fireEvent.input(side, { inputType: 'insertText', data: '后补' })
    fireEvent.focusOut(side)
    expect(side.textContent!.endsWith('后补')).toBe(true)
  }
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
  expect(body.firstElementChild!.tagName).toBe('P')
  expect(body.children[1].textContent!.endsWith('后补')).toBe(false)
  expect(body.querySelector('strong')!.textContent).toBe(original + suffix)
  return { valid, first, suffix }
}

export const inputPaths = ['直接替换撤回', '续写后替换撤回', '只追加', '重输后替换撤回'] as const

export function undoReplacement(body: HTMLElement, path: typeof inputPaths[number]) {
  const p = body.firstElementChild!
  const original = p.querySelector('strong')!.textContent!
  const append = path !== '直接替换撤回'
  if (append) editPrice(p, '只追加')
  if (path === '重输后替换撤回') {
    editPrice(p, '选删重输', true)
    fireEvent.focusOut(p)
  }
  if (path !== '只追加') {
    editPrice(p, '直接替换撤回', true)
    fireEvent.focusOut(p)
  }
  const suffix = append ? extraPrice : ''
  expect(p.querySelector('strong')!.textContent).toBe(original + suffix)
  const saved = body.innerHTML
  const side = body.children[1]
  fireEvent.click(side)
  expect(side.getAttribute('contenteditable')).toBe('true')
  side.append('后补')
  fireEvent.input(side, { inputType: 'insertText', data: '后补' })
  fireEvent.focusOut(side)
  expect(fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })).toBe(false)
  expect(body.innerHTML).toBe(saved)
  return { valid: path !== '重输后替换撤回', suffix }
}
