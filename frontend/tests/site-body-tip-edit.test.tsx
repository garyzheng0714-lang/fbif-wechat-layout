import { createRef } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, assert, it } from 'vitest'
import { bindSiteBodyOnly } from '../src/editor/channel-handoff'
import { SiteBodyEditor } from '../src/editor/SiteBodyEditor'

afterEach(cleanup)

function editor(read = () => true) {
  const contentRef = createRef<HTMLDivElement>()
  const scrollRef = createRef<HTMLDivElement>()
  const edits: string[] = []
  render(
    <div ref={scrollRef}>
      <div ref={contentRef} />
      <SiteBodyEditor enabled contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={(_, kind) => edits.push(kind)} />
    </div>,
  )
  const root = contentRef.current!
  const unbind = bindSiteBodyOnly(root, read)
  return { root, edits, unbind }
}

function edit(p: HTMLElement, text: string) {
  fireEvent.click(p)
  assert.equal(p.getAttribute('contenteditable'), 'true')
  p.textContent = text
  fireEvent.input(p)
  act(() => p.blur())
}

it('纯正文手改为提示段后，后文和提示段本身仍可点改', () => {
  const { root, edits, unbind } = editor()
  root.innerHTML = '<p>前文</p><p>原文</p><p>后文</p><!--fbif-preview-footer-->'
  const ps = root.querySelectorAll('p')
  edit(ps[1]!, '提示：')
  edit(ps[2]!, '后文改')
  edit(ps[1]!, '提示改')
  assert.equal(root.textContent, '前文提示改后文改')
  assert.deepEqual(edits, ['text', 'text', 'text'])
  unbind()
})

it('显式页尾始终受保护，复用容器切回混合稿仍识别旧提示段', () => {
  let bodyOnly = true
  const { root, unbind } = editor(() => bodyOnly)
  for (const marker of [
    '<!--fbif-preview-footer-->', '<!--fbif-site-footer-start-->',
    '<div class="ft-footer"></div>', '<div data-block-id="1"></div>',
  ]) {
    const html = '<p>提示：</p><p>后文</p>' + marker + '<p>拖尾</p>'
    for (const content of [html, '<section>' + html + '</section>']) {
      root.innerHTML = content
      fireEvent.click(root.querySelectorAll('p')[2]!)
      assert.equal(root.querySelector('[contenteditable]'), null)
    }
  }
  bodyOnly = false
  root.innerHTML = '<p>提示：</p><p>拖尾</p>'
  fireEvent.click(root.lastElementChild!)
  assert.equal(root.querySelector('[contenteditable]'), null)
  unbind()
})
