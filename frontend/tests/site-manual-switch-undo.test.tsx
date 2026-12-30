import { createRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, assert, it, vi } from 'vitest'
import type { CurrentUser } from '../src/lib/auth'
import { SiteBodyEditor, flushInlineEdit } from '../src/editor/SiteBodyEditor'
import type { EditorController, EditorState } from '../src/editor/controller'
import { useSitePublish, type SitePublishController } from '../src/editor/site-publish'

vi.mock('../src/lib/auth', () => ({ authFetch: async () => ({ ok: false }) }))

afterEach(cleanup)

function manualEditor() {
  const contentRef = createRef<HTMLDivElement>()
  const scrollRef = createRef<HTMLDivElement>()
  const user = { capabilities: { foodtalks_publish: true } } as CurrentUser
  let articleId = 1
  const bodyChanges: boolean[] = []
  const ctl = {
    articleSession: () => ({ articleId }),
    currentArticleUrl: () => '',
    ftCheckActions: () => null,
    site: () => ({ setBodyEdited: (edited: boolean) => bodyChanges.push(edited) }),
  } as unknown as EditorController
  let publish!: SitePublishController
  function Page({ active }: { active: boolean }) {
    const state = { articleId, chrome: { view: 'article' } } as EditorState
    publish = useSitePublish({ channel: 'ft', user, ctl, state, contentRef, scrollRef, toast: () => {} })
    return (
      <div ref={scrollRef} hidden={!active}>
        <div ref={contentRef} />
        {active && <SiteBodyEditor enabled={publish.canInlineEdit} contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={publish.recordInlineEdit} />}
      </div>
    )
  }
  const view = render(<Page active />)
  const root = contentRef.current!
  root.innerHTML = '<p>甲稿</p>'
  return {
    root,
    bodyChanges,
    get publish() { return publish },
    edit(text: string) {
      const p = root.querySelector('p')!
      fireEvent.click(p)
      assert.equal(p.getAttribute('contenteditable'), 'true')
      p.textContent = text
    },
    replace() {
      // 下一篇排版完成，直接替换正文。旧编辑节点未先触发 focusout。
      root.innerHTML = '<p>乙稿</p>'
      articleId++
      view.rerender(<Page active />)
    },
    show: (active: boolean) => view.rerender(<Page active={active} />),
    flush: () => act(() => flushInlineEdit(root)),
    undo: () => !fireEvent.keyDown(document, { key: 'z', ctrlKey: true }),
  }
}

it('新稿替换正在编辑的段落后，保存收口不能把旧稿压回撤销栈', () => {
  const editor = manualEditor()
  editor.edit('甲稿改字')
  editor.replace()
  editor.flush()
  const { canUndo, hasBodyEdited } = editor.publish
  assert.deepEqual([canUndo, hasBodyEdited, editor.undo(), editor.root.innerHTML], [false, false, false, '<p>乙稿</p>'])
  assert.deepEqual(editor.bodyChanges, [])
  editor.edit('乙稿改字')
  editor.flush()
  assert.equal(editor.undo(), true)
  assert.equal(editor.root.innerHTML, '<p>乙稿</p>')
  assert.deepEqual(editor.bodyChanges, [true, false])
  assert.equal(editor.undo(), false)
})

it('暂离编辑页时全局撤销不改隐藏的稿件，回来仍能撤销这一步', () => {
  const editor = manualEditor()
  editor.edit('甲稿改字')
  editor.flush()
  assert.equal(editor.publish.canUndo, true)
  editor.show(false)
  assert.deepEqual([editor.undo(), editor.root.innerHTML], [false, '<p>甲稿改字</p>'])
  editor.show(true)
  assert.equal(editor.undo(), true)
  assert.equal(editor.root.innerHTML, '<p>甲稿</p>')
  assert.equal(editor.undo(), false)
})
