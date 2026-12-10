import { createRef } from 'react'
import { expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Preview } from '../src/editor/Preview'
import type { EditorController, EditorState } from '../src/editor/controller'

// 回归：深色模式下预览白纸上的空状态字用了深色主题的浅字，几乎看不见。
// 预览整块按浅色主题画（红线 1 白纸），公众号、FoodTalks 共用这一块。
it.each(['mp', 'ft'] as const)('%s 预览在深色模式下仍按浅色主题画', channel => {
  document.documentElement.setAttribute('data-lark-theme', 'dark')
  const state = { chrome: { view: 'empty', formats: ['.docx'], bodyOnly: false }, account: null } as unknown as EditorState
  const ctl = { uploadFiles: vi.fn() } as unknown as EditorController
  render(<Preview state={state} channel={channel} contentRef={createRef()} scrollRef={createRef()} ctl={ctl} />)
  const empty = screen.getByText('暂无内容')
  expect(empty.closest('[data-lark-theme]')?.getAttribute('data-lark-theme')).toBe('light')
  document.documentElement.removeAttribute('data-lark-theme')
})
