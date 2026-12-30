import { createRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, assert, it, vi } from 'vitest'
import type { CurrentUser } from '../src/lib/auth'
import type { EditorController, EditorState } from '../src/editor/controller'
import { SiteBodyEditor } from '../src/editor/SiteBodyEditor'
import { useSitePublish, type SitePublishController } from '../src/editor/site-publish'

vi.mock('../src/lib/auth', () => ({ authFetch: async () => ({ ok: false }) }))

const rect = Object.getOwnPropertyDescriptor(window.Range.prototype, 'getBoundingClientRect')
afterEach(() => {
  cleanup()
  if (rect) Object.defineProperty(window.Range.prototype, 'getBoundingClientRect', rect)
  else Reflect.deleteProperty(window.Range.prototype, 'getBoundingClientRect')
})

function manualEditor() {
  const contentRef = createRef<HTMLDivElement>()
  const scrollRef = createRef<HTMLDivElement>()
  const user = { capabilities: { foodtalks_publish: true } } as CurrentUser
  const state = { articleId: 1, chrome: { view: 'article' } } as EditorState
  const ctl = {
    articleSession: () => ({ articleId: 1 }),
    currentArticleUrl: () => '',
    ftCheckActions: () => null,
    site: () => ({ setBodyEdited() {} }),
  } as unknown as EditorController
  let publish!: SitePublishController
  function Page() {
    publish = useSitePublish({ channel: 'ft', user, ctl, state, contentRef, scrollRef, toast: () => {} })
    return (
      <div ref={scrollRef}>
        <div ref={contentRef} />
        <SiteBodyEditor enabled={publish.canInlineEdit} contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={publish.recordInlineEdit} />
      </div>
    )
  }
  render(<Page />)
  const root = contentRef.current!
  root.innerHTML = '<p>甲旧</p><p>乙旧</p>'
  return {
    root,
    get publish() { return publish },
    edit(index: number, text?: string) {
      const p = root.querySelectorAll('p')[index]!
      fireEvent.click(p)
      assert.equal(document.activeElement, p)
      if (text !== undefined) {
        p.textContent = text
        fireEvent.input(p)
      }
      return p
    },
  }
}

function selectText(p: HTMLElement) {
  const range = document.createRange()
  range.selectNodeContents(p)
  window.Range.prototype.getBoundingClientRect = () => ({ top: 180, bottom: 202, left: 80, right: 160, width: 80, height: 22 }) as DOMRect
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  fireEvent(document, new Event('selectionchange'))
  const bar = document.querySelector<HTMLElement>('[role="toolbar"]')!
  assert.ok(bar)
  return bar
}

function focusToolbar(p: HTMLElement) {
  const button = selectText(p).querySelector('button')!
  act(() => button.focus())
  assert.equal(document.activeElement, button)
  assert.equal(p.getAttribute('contenteditable'), 'true')
  return button
}

const blur = (el: HTMLElement) => act(() => el.blur())
const undo = (meta = false) => !fireEvent.keyDown(document.activeElement!, { key: 'z', ctrlKey: !meta, metaKey: meta })

for (const viaToolbar of [false, true]) {
  it('正文替换后旧段不得经下一次点击进入撤销栈，经过浮条=' + viaToolbar, () => {
    const editor = manualEditor()
    const old = editor.edit(1, '修改旧段')
    if (viaToolbar) focusToolbar(old)
    // 隔离组件边界。预览已换掉节点，外层仍使用同一个记录回调。
    const next = '<p>新稿</p><p>乙旧</p>'
    editor.root.innerHTML = next
    assert.equal(old.isConnected, false)
    blur(editor.edit(1))
    assert.deepEqual([editor.publish.canUndo, undo(true), editor.root.innerHTML], [false, false, next])
    blur(editor.edit(1, '新改'))
    assert.equal(undo(true), true)
    assert.equal(editor.root.innerHTML, next)
    assert.equal(undo(), false)
  })
}

for (const dismiss of ['blur', 'collapse']) {
  it('浮条焦点回到页面时按段落倒序撤销，退出方式=' + dismiss, () => {
    const editor = manualEditor()
    blur(editor.edit(0, '甲改'))
    const button = focusToolbar(editor.edit(1, '乙改'))
    if (dismiss === 'blur') blur(button)
    else {
      window.getSelection()!.removeAllRanges()
      fireEvent(document, new Event('selectionchange'))
    }
    assert.equal(document.activeElement, document.body)
    assert.equal(undo(), true)
    assert.equal(editor.root.innerHTML, '<p>甲改</p><p>乙旧</p>')
    assert.equal(undo(), true)
    assert.equal(editor.root.innerHTML, '<p>甲旧</p><p>乙旧</p>')
    blur(editor.edit(0))
    assert.equal(undo(true), false)
  })
}

it('没有更早的历史时，浮条上的 Cmd+Z 一次撤销当前改字', () => {
  const editor = manualEditor()
  focusToolbar(editor.edit(1, '乙改'))
  assert.equal(undo(true), true)
  assert.equal(editor.root.innerHTML, '<p>甲旧</p><p>乙旧</p>')
  assert.equal(undo(), false)
})

it('行内输入自己处理撤销，浮条仍可给选区加下标，失焦后只记录一步', () => {
  const editor = manualEditor()
  blur(editor.edit(0, '甲改'))
  const p = editor.edit(1, '乙改')
  assert.equal(undo(), false)
  assert.equal(p.getAttribute('contenteditable'), 'true')
  const sub = selectText(p).querySelector<HTMLButtonElement>('button[aria-label="下标"]')!
  fireEvent.mouseDown(sub)
  fireEvent.click(sub)
  assert.equal(p.querySelector('sub')?.textContent, '乙改')
  blur(p)
  assert.equal(undo(true), true)
  assert.equal(editor.root.innerHTML, '<p>甲改</p><p>乙旧</p>')
  assert.equal(undo(), true)
  assert.equal(undo(), false)
})

it('浮条转到输入框或切到隐藏页时不抢撤销，不提前提交段落', () => {
  const editor = manualEditor()
  blur(editor.edit(0, '甲改'))
  const p = editor.edit(1, '乙改')
  const button = focusToolbar(p)
  assert.equal(fireEvent.keyDown(button, { ctrlKey: true, shiftKey: true, key: 'z' }), true)
  const input = document.createElement('input')
  editor.root.after(input)
  act(() => input.focus())
  assert.equal(undo(), false)
  assert.equal(p.getAttribute('contenteditable'), 'true')
  blur(input)
  editor.root.hidden = true
  assert.equal(undo(true), false)
  assert.equal(p.getAttribute('contenteditable'), 'true')
  editor.root.hidden = false
  assert.equal(undo(), true)
  assert.equal(editor.root.innerHTML, '<p>甲改</p><p>乙旧</p>')
})
