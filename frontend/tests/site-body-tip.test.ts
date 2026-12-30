import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, assert, it, vi } from 'vitest'
import type { CurrentUser } from '../src/lib/auth'
import type { EditorController, EditorState, ExternalArticleSnapshot } from '../src/editor/controller'
import { extractBlocksFromSiteContent } from '../src/editor/channel-handoff'
import { useSitePublish } from '../src/editor/site-publish'

vi.mock('../src/lib/auth', () => ({ authFetch: async () => ({ ok: false }) }))
afterEach(cleanup)

const blocks = (...lines: string[]) => lines.map(text => ({ k: 'txt', runs: [{ type: 'txt', text }] }))
const complete = blocks('前文', '提示：', '后文')
const body = '<p>前文</p><p>提示：</p><p>后文</p>'

function editedBody() {
  const root = document.createElement('div')
  const contentRef = { current: root }
  const scrollRef = { current: null }
  const state = { articleId: 1, chrome: { view: 'article', bodyOnly: true } } as EditorState
  let provide!: () => ExternalArticleSnapshot
  const ctl = {
    store: { get: () => state },
    articleSession: () => ({ articleId: 1, input: { bodyOnly: state.chrome!.bodyOnly } }),
    currentArticleUrl: () => '',
    ftCheckActions: () => null,
    site: () => null,
    setExternalArticleSource: (read: typeof provide) => { provide = read },
  } as unknown as EditorController
  const user = { capabilities: { foodtalks_publish: true } } as CurrentUser
  const view = renderHook(() => useSitePublish({
    channel: 'ft', user, ctl, state, contentRef, scrollRef, toast() {},
  }))
  root.innerHTML = '<p>前文</p><p>原文</p><p>后文</p><!--fbif-preview-footer-->'
  const before = root.innerHTML
  root.querySelectorAll('p')[1].textContent = '提示：'
  act(() => view.result.current.recordInlineEdit(before, 'text'))
  return { root, state, view, transfer: () => provide().buildInput()?.rawUrlBlocks }
}

it('纯正文手改出独立提示段，同站换版和跨渠道交接都保留后文', () => {
  const { root, transfer } = editedBody()
  assert.deepEqual([extractBlocksFromSiteContent(root), transfer()], [complete, complete])
})

it('嵌套正文也保留提示段，复用容器或卸载后恢复旧稿拖尾判断', () => {
  const { root, state, view } = editedBody()
  root.innerHTML = '<section>' + body + '</section>'
  assert.deepEqual(extractBlocksFromSiteContent(root), complete)
  state.chrome!.bodyOnly = false
  assert.deepEqual(extractBlocksFromSiteContent(root), blocks('前文'))
  state.chrome!.bodyOnly = true
  view.unmount()
  assert.deepEqual(extractBlocksFromSiteContent(root), blocks('前文'))
})

it('纯正文也在显式拖尾处停止', () => {
  const { root } = editedBody()
  for (const marker of [
    '<!--fbif-preview-footer-->', '<!--fbif-site-footer-start-->',
    '<div class="ft-footer"></div>', '<div data-block-id="1"></div>',
  ]) {
    root.innerHTML = body + marker + '<p>拖尾</p>'
    assert.deepEqual(extractBlocksFromSiteContent(root), complete)
  }
})

it('混合稿仍识别旧式拖尾，网站标记优先，预览标记后不取块', () => {
  const root = document.createElement('div')
  root.innerHTML = body + '<!--fbif-preview-footer-->'
  assert.deepEqual(extractBlocksFromSiteContent(root), blocks('前文'))
  root.innerHTML = body + '<!--fbif-site-footer-start--><p>拖尾</p>'
  assert.deepEqual(extractBlocksFromSiteContent(root), complete)
  root.innerHTML = '<p>前文</p><!--fbif-preview-footer--><p>拖尾</p>'
  assert.deepEqual(extractBlocksFromSiteContent(root), blocks('前文'))
})
