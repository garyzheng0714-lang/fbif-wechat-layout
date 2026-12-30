import { expect } from 'vitest'
import { fireEvent } from '@testing-library/react'

export const priceEdits = ['选删重输', '先续写再选删重输', '逐字退格重输', '只追加', '选删后撤回删除', '退格后撤回删除'] as const
export const extraPrice = '是旧价，现价梨13元'

// jsdom 没有键盘默认输入。只在选区对应的原 Text 上执行按键，整页撤销由编辑器接管。
export function editPrice(p: Element, mode: typeof priceEdits[number]) {
  fireEvent.click(p)
  expect(p.getAttribute('contenteditable')).toBe('true')
  const strong = p.querySelector('strong')!
  const word = strong.textContent!
  const text = Array.from(strong.childNodes).find(n => /1[02]/.test(n.nodeValue || '')) as Text
  const start = text.data.indexOf('1')
  const digits = text.data.slice(start, start + 2)
  const selection = window.getSelection()!
  const input = (node: Text, from: number, to: number, inputType: string, data = '') => {
    const range = document.createRange()
    range.setStart(node, from)
    range.setEnd(node, to)
    selection.removeAllRanges()
    selection.addRange(range)
    const undo = inputType === 'historyUndo'
    const key = undo ? 'z' : data || 'Backspace'
    expect(fireEvent.keyDown(p, { key, ctrlKey: undo })).toBe(true)
    const init = { inputType, data: undo ? null : data || null }
    expect(fireEvent(p, new window.InputEvent('beforeinput', { ...init, bubbles: true, cancelable: true }))).toBe(true)
    if (data) node.insertData(from, data)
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
  if (mode !== '只追加') {
    if (mode.includes('退格')) {
      for (const pos of [start + 2, start + 1]) input(text, pos, pos, 'deleteContentBackward')
    } else {
      input(text, start, start + 2, 'deleteContentBackward')
    }
    expect(text.data.includes(digits)).toBe(false)
    if (mode.endsWith('撤回删除')) input(text, start, start, 'historyUndo', digits)
    else for (const [i, ch] of Array.from(digits).entries()) input(text, start + i, start + i, 'insertText', ch)
  }
  if (mode !== '先续写再选删重输') append()
  expect(strong.contains(text)).toBe(true)
  expect(strong.textContent).toBe(word + extraPrice)
  fireEvent.focusOut(p)
}
