import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Button, Icons, openToast } from 'lark-design'

// FoodTalks 预览区轻编辑浮层（所有浮层经 Portal 挂到 document.body，绝不污染 #contentArea DOM 或复制结果）：
//   - 静态 99% 时间零虚线框、零常驻按钮，保持官网文章页纯净外观；
//   - 点击正文段落/小标题/图注可原地改字，粘贴只保留纯文本；选中文字上方轻浮极小行内格式泡（加粗、上标、下标）；
//   - 鼠标移到图片/色块/段落上时右上角轻浮单颗删除图标按钮，一键删除并提示支持 ⌘Z / Ctrl+Z 撤销。

const TEXT_SELECTOR = 'p, h2, h3, h4, li, figcaption p'
const BLOCK_SELECTOR = 'figure.image, figure, p, h2, h3, h4, ul, ol, table, section, blockquote'

const FOOTER_MARKER = 'fbif-preview-footer'

function isInsideFooter(el: HTMLElement, root: HTMLElement): boolean {
  if (el.closest('[data-block-id], .ft-footer')) return true
  for (const child of Array.from(root.childNodes)) {
    const isBoundary =
      (child.nodeType === 8 && child.nodeValue === FOOTER_MARKER) ||
      (child.nodeType === 1 && (child as HTMLElement).tagName === 'P' && ((child as HTMLElement).textContent || '').trim() === '提示：')
    if (isBoundary) {
      if (child === el) return true
      return !!(child.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    }
  }
  return false
}

function isBlankSpacer(el: HTMLElement): boolean {
  if (el.tagName !== 'P') return false
  return !(el.textContent || '').trim() && !el.querySelector('img, table, iframe')
}

const OPENING_ATTRIBUTION_RE = /原创|转载|来源|出处|授权发布/

/** 保护正文开头的斜体来源/版权声明段，避免鼠标悬停误点删除。 */
function isOpeningAttribution(el: HTMLElement, root: HTMLElement): boolean {
  if (el.classList.contains('ft-source') || el.getAttribute('data-role') === 'author') return true
  if (el.tagName !== 'P') return false
  const text = (el.textContent || '').trim()
  if (!text || !OPENING_ATTRIBUTION_RE.test(text)) return false
  // 找到正文里第一个非空内容块
  let firstContent: HTMLElement | null = null
  for (const child of Array.from(root.children)) {
    const node = child as HTMLElement
    if (!isBlankSpacer(node)) {
      firstContent = node
      break
    }
  }
  if (firstContent !== el) return false
  if (el.querySelector('em, i')) return true
  try {
    return getComputedStyle(el).fontStyle === 'italic'
  } catch {
    return false
  }
}

function findEditableText(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  const el = target instanceof HTMLElement ? target : (target as Node | null)?.parentElement
  if (!el || !root.contains(el)) return null
  if (el.closest('a, img, table')) return null
  const block = el.closest<HTMLElement>(TEXT_SELECTOR)
  if (!block || !root.contains(block) || isInsideFooter(block, root) || isBlankSpacer(block)) return null
  return block
}

function findHoverBlock(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  const el = target instanceof HTMLElement ? target : (target as Node | null)?.parentElement
  if (!el || !root.contains(el)) return null
  const fig = el.closest<HTMLElement>('figure.image, figure')
  if (fig && root.contains(fig) && !isInsideFooter(fig, root)) return fig
  const tbl = el.closest<HTMLElement>('table')
  if (tbl && root.contains(tbl) && !isInsideFooter(tbl, root)) return tbl
  const list = el.closest<HTMLElement>('ul, ol')
  if (list && root.contains(list) && !isInsideFooter(list, root)) return list
  const block = el.closest<HTMLElement>(BLOCK_SELECTOR)
  if (!block || !root.contains(block) || block === root || isInsideFooter(block, root) || isBlankSpacer(block) || isOpeningAttribution(block, root)) return null
  return block
}

function toggleInlineTag(tagName: 'strong' | 'sup' | 'sub', activeEl: HTMLElement) {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return
  const range = sel.getRangeAt(0)
  if (!activeEl.contains(range.commonAncestorContainer)) return

  const upper = tagName.toUpperCase()
  const ancestor = (
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as HTMLElement)
      : range.commonAncestorContainer.parentElement
  )?.closest(tagName)

  if (ancestor && activeEl.contains(ancestor)) {
    const parent = ancestor.parentNode
    if (!parent) return
    const nextRange = document.createRange()
    nextRange.selectNodeContents(ancestor)
    const frag = document.createDocumentFragment()
    while (ancestor.firstChild) frag.appendChild(ancestor.firstChild)
    parent.replaceChild(frag, ancestor)
    sel.removeAllRanges()
    return
  }

  if (tagName === 'strong') {
    document.execCommand('bold', false)
    // 统一把浏览器生成的 <b> 归一为 <strong>
    activeEl.querySelectorAll('b').forEach(b => {
      const strong = document.createElement('strong')
      while (b.firstChild) strong.appendChild(b.firstChild)
      b.replaceWith(strong)
    })
    return
  }

  const wrapper = document.createElement(tagName)
  try {
    const extracted = range.extractContents()
    // 若选区内已有同标签先展开，避免 <sup><sup>7</sup></sup> 嵌套
    extracted.querySelectorAll(tagName).forEach(nested => {
      while (nested.firstChild) nested.parentNode?.insertBefore(nested.firstChild, nested)
      nested.remove()
    })
    wrapper.appendChild(extracted)
    range.insertNode(wrapper)
    const after = document.createRange()
    after.selectNodeContents(wrapper)
    sel.removeAllRanges()
    sel.addRange(after)
  } catch {
    if (upper === 'SUP') document.execCommand('superscript', false)
    else if (upper === 'SUB') document.execCommand('subscript', false)
  }
}

export function SiteBodyEditor({
  enabled,
  contentRef,
  scrollRef,
  onRecordEdit,
}: {
  enabled: boolean
  contentRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement | null>
  onRecordEdit: (prevHtml: string, kind: 'text' | 'delete') => void
}) {
  const activeElRef = useRef<HTMLElement | null>(null)
  const beforeEditHtmlRef = useRef<string>('')
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const deleteBtnRef = useRef<HTMLDivElement | null>(null)
  const hoverTargetRef = useRef<HTMLElement | null>(null)

  const [bubblePos, setBubblePos] = useState<{ top: number; left: number } | null>(null)
  const [deletePos, setDeletePos] = useState<{ top: number; left: number } | null>(null)

  useEffect(() => {
    const contentEl = contentRef.current
    const scrollEl = scrollRef.current
    if (!enabled || !contentEl) {
      setBubblePos(null)
      setDeletePos(null)
      return
    }

    const commitActive = () => {
      const el = activeElRef.current
      if (!el) return
      el.contentEditable = 'false'
      el.classList.remove('ed-inline-editing')
      activeElRef.current = null
      setBubblePos(null)
      const prev = beforeEditHtmlRef.current
      beforeEditHtmlRef.current = ''
      if (prev && contentEl.innerHTML !== prev) {
        onRecordEdit(prev, 'text')
      }
    }

    const updateSelectionBubble = () => {
      const activeEl = activeElRef.current
      if (!activeEl) {
        setBubblePos(null)
        return
      }
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !sel.toString().trim()) {
        setBubblePos(null)
        return
      }
      const range = sel.getRangeAt(0)
      if (!activeEl.contains(range.commonAncestorContainer)) {
        setBubblePos(null)
        return
      }
      const rect = range.getBoundingClientRect()
      if (!rect.width && !rect.height) {
        setBubblePos(null)
        return
      }
      const left = Math.max(16, Math.min(window.innerWidth - 160, rect.left + rect.width / 2))
      const top = Math.max(56, rect.top - 40)
      setBubblePos({ top, left })
    }

    const onClick = (event: MouseEvent) => {
      const editable = findEditableText(event.target, contentEl)
      if (!editable) return
      if (activeElRef.current && activeElRef.current !== editable) {
        commitActive()
      }
      if (activeElRef.current === editable) return
      beforeEditHtmlRef.current = contentEl.innerHTML
      editable.contentEditable = 'true'
      editable.classList.add('ed-inline-editing')
      activeElRef.current = editable
      setDeletePos(null)
      editable.focus()
    }

    const onFocusOut = (event: FocusEvent) => {
      const activeEl = activeElRef.current
      if (!activeEl) return
      const next = event.relatedTarget as Node | null
      if (next && (activeEl.contains(next) || bubbleRef.current?.contains(next))) return
      commitActive()
    }

    const onPaste = (event: ClipboardEvent) => {
      const activeEl = activeElRef.current
      if (!activeEl || !activeEl.contains(event.target as Node)) return
      const plain = event.clipboardData?.getData('text/plain')
      if (plain == null) return
      event.preventDefault()
      event.stopPropagation()
      document.execCommand('insertText', false, plain)
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const activeEl = activeElRef.current
      if (!activeEl || !activeEl.contains(event.target as Node)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        activeEl.blur()
      }
    }

    const updateDeletePosition = (block: HTMLElement | null) => {
      if (!block || activeElRef.current) {
        hoverTargetRef.current = null
        setDeletePos(null)
        return
      }
      const rect = block.getBoundingClientRect()
      if (rect.width < 12 || rect.height < 12) {
        hoverTargetRef.current = null
        setDeletePos(null)
        return
      }
      hoverTargetRef.current = block
      setDeletePos({
        top: Math.max(56, rect.top + 4),
        left: Math.min(window.innerWidth - 36, rect.right - 28),
      })
    }

    const onMouseMove = (event: MouseEvent) => {
      if (activeElRef.current) return
      const block = findHoverBlock(event.target, contentEl)
      if (block === hoverTargetRef.current) return
      updateDeletePosition(block)
    }

    const onMouseLeave = (event: MouseEvent) => {
      const next = event.relatedTarget as Node | null
      if (next && deleteBtnRef.current?.contains(next)) return
      hoverTargetRef.current = null
      setDeletePos(null)
    }

    const onScroll = () => {
      setDeletePos(null)
      hoverTargetRef.current = null
      if (activeElRef.current) updateSelectionBubble()
    }

    contentEl.addEventListener('click', onClick)
    contentEl.addEventListener('focusout', onFocusOut)
    contentEl.addEventListener('paste', onPaste)
    contentEl.addEventListener('keydown', onKeyDown)
    contentEl.addEventListener('mousemove', onMouseMove)
    contentEl.addEventListener('mouseleave', onMouseLeave)
    document.addEventListener('selectionchange', updateSelectionBubble)
    scrollEl?.addEventListener('scroll', onScroll, { passive: true })

    return () => {
      commitActive()
      contentEl.removeEventListener('click', onClick)
      contentEl.removeEventListener('focusout', onFocusOut)
      contentEl.removeEventListener('paste', onPaste)
      contentEl.removeEventListener('keydown', onKeyDown)
      contentEl.removeEventListener('mousemove', onMouseMove)
      contentEl.removeEventListener('mouseleave', onMouseLeave)
      document.removeEventListener('selectionchange', updateSelectionBubble)
      scrollEl?.removeEventListener('scroll', onScroll)
    }
  }, [enabled, contentRef, scrollRef, onRecordEdit])

  if (!enabled) return null

  const applyFormat = (tag: 'strong' | 'sup' | 'sub') => {
    const activeEl = activeElRef.current
    if (!activeEl) return
    toggleInlineTag(tag, activeEl)
  }

  const deleteHoveredBlock = () => {
    const contentEl = contentRef.current
    const block = hoverTargetRef.current
    if (!contentEl || !block || !contentEl.contains(block)) return
    const prevHtml = contentEl.innerHTML
    block.remove()
    hoverTargetRef.current = null
    setDeletePos(null)
    onRecordEdit(prevHtml, 'delete')
    openToast('已删除该内容块，按 ⌘Z 可撤销', { type: 'info' })
  }

  return (
    <>
      {bubblePos &&
        createPortal(
          <div
            ref={bubbleRef}
            className="ed-inline-bubble"
            role="toolbar"
            aria-label="行内格式"
            style={{ top: bubblePos.top, left: bubblePos.left }}
            onMouseDown={e => e.preventDefault()}
          >
            <Button size="xs" variant="outlined" onClick={() => applyFormat('strong')}>
              加粗
            </Button>
            <Button size="xs" variant="outlined" onClick={() => applyFormat('sup')}>
              上标
            </Button>
            <Button size="xs" variant="outlined" onClick={() => applyFormat('sub')}>
              下标
            </Button>
          </div>,
          document.body,
        )}
      {deletePos &&
        createPortal(
          <div
            ref={deleteBtnRef}
            className="ed-block-delete"
            style={{ top: deletePos.top, left: deletePos.left }}
            onMouseLeave={() => {
              hoverTargetRef.current = null
              setDeletePos(null)
            }}
          >
            <Button
              size="xs"
              variant="outlined"
              color="danger"
              shape="square"
              icon={<Icons.Trash />}
              aria-label="删除此块"
              onClick={deleteHoveredBlock}
            />
          </div>,
          document.body,
        )}
    </>
  )
}
