import { createRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, assert, it, vi } from 'vitest'
import type { CurrentUser } from '../src/lib/auth'
import { SiteBodyEditor, flushInlineEdit } from '../src/editor/SiteBodyEditor'
import type { EditorController, EditorState } from '../src/editor/controller'
import { useSitePublish, type SitePublishController } from '../src/editor/site-publish'

vi.mock('../src/lib/auth', () => ({ authFetch: async () => ({ ok: false }) }))

afterEach(cleanup)

// 真的正文编辑和撤销记录。引擎先换掉正文和会话（swap），页面晚一拍才重画（redraw），和线上一样分两步。
function manualEditor(html: string) {
  const contentRef = createRef<HTMLDivElement>()
  const scrollRef = createRef<HTMLDivElement>()
  const user = { capabilities: { foodtalks_publish: true } } as CurrentUser
  let articleId = 1
  let transfer!: (now: EditorState) => { hasBodyEdited: boolean }
  let publish!: SitePublishController
  const ctl = {
    articleSession: () => (articleId ? { articleId } : null),
    currentArticleUrl: () => '',
    ftCheckActions: () => null,
    setExternalArticleSource: (provide: typeof transfer) => { transfer = provide },
    site: () => ({ setBodyEdited() {} }),
  } as unknown as EditorController
  function Page() {
    const state = { articleId, chrome: { view: articleId ? 'article' : 'empty' } } as EditorState
    publish = useSitePublish({ channel: 'ft', user, ctl, state, contentRef, scrollRef, toast: () => {} })
    return (
      <div ref={scrollRef}>
        <div ref={contentRef} />
        <SiteBodyEditor enabled={publish.canInlineEdit} contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={publish.recordInlineEdit} />
      </div>
    )
  }
  const view = render(<Page />)
  const root = contentRef.current!
  root.innerHTML = html
  const flush = () => act(() => flushInlineEdit(root))
  // 点进第一段改字，光标还在里面。
  const type = (text: string) => {
    const p = root.querySelector('p')!
    fireEvent.click(p)
    assert.equal(p.getAttribute('contenteditable'), 'true')
    p.textContent = text
  }
  return {
    root,
    type,
    flush,
    edit(text: string) { type(text); flush() },
    swap(next: string, id: number) { root.innerHTML = next; articleId = id },
    redraw: () => view.rerender(<Page />),
    // 按钮和快捷键各撤一次。
    undo() {
      act(() => { publish.undoInlineEdit() })
      fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    },
    state: () => ({
      html: root.innerHTML, canUndo: publish.canUndo, removed: publish.blocksRemovedCount,
      edited: publish.hasBodyEdited, transferEdited: transfer({} as EditorState).hasBodyEdited,
    }),
    remove: () => act(() => publish.recordInlineEdit(root.innerHTML, 'delete')),
  }
}

const clean = (html: string) => ({ html, canUndo: false, removed: 0, edited: false, transferEdited: false })

it('清稿以后撤销不能把废稿写回来，撤销记录、删除计数和手改标记都归零', () => {
  const editor = manualEditor('<p>甲稿</p>')
  editor.edit('甲稿改字')
  editor.remove()
  assert.deepEqual(editor.state(), { html: '<p>甲稿改字</p>', canUndo: true, removed: 1, edited: true, transferEdited: true })
  editor.swap('', 0)
  editor.undo()
  assert.equal(editor.root.innerHTML, '', '页面还没跟上时就按撤销')
  editor.redraw()
  assert.deepEqual(editor.state(), clean(''))
  editor.undo()
  assert.deepEqual(editor.state(), clean(''))
  // 清完再导入一篇，只能撤销这一篇的改动。
  editor.swap('<p>乙稿</p>', 2)
  editor.redraw()
  editor.edit('乙稿改字')
  editor.undo()
  assert.deepEqual(editor.state(), clean('<p>乙稿</p>'))
})

it('换上新稿的那一刻按撤销，不能把旧稿写进新稿', () => {
  const editor = manualEditor('<p>甲稿</p>')
  editor.edit('甲稿改字')
  editor.swap('<p>乙稿</p>', 2)
  editor.undo()
  assert.equal(editor.root.innerHTML, '<p>乙稿</p>')
  editor.redraw()
  assert.deepEqual(editor.state(), clean('<p>乙稿</p>'))
})

for (const [name, id] of [['换了一篇稿', 2], ['同一篇重排', 1]] as const) {
  it('光标还在旧段落里，正文就整篇换掉（' + name + '），旧段落不能记成新正文的一步', () => {
    const editor = manualEditor('<p>甲稿</p>')
    editor.type('甲稿改字')
    editor.swap('<p>新正文</p>', id)
    editor.redraw()
    editor.flush()
    assert.deepEqual(editor.state(), clean('<p>新正文</p>'))
    editor.edit('新正文改字')
    editor.undo()
    assert.deepEqual(editor.state(), clean('<p>新正文</p>'))
  })
}
