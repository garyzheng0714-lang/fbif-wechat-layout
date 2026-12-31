import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Button, Icons, openToast } from 'lark-design'

// FoodTalks 预览区轻编辑浮层（所有浮层经 Portal 挂到 document.body，绝不污染 #contentArea DOM 或复制结果）：
//   - 静态 99% 时间零虚线框、零常驻按钮，保持官网文章页纯净外观；
//   - 点击正文段落/小标题/图注可原地改字，粘贴只保留纯文本；
//   - 选中文字上方轻浮格式条：正文/标题段落可切大标题（h2）、小标题（h3）、还原正文（p）及加粗、上标、下标；图注与列表只露行内格式；
//   - 删空图注文字后失焦/再次退格自动清掉空 <p> 与空 <figcaption> 外壳，保留图片与正文正常间距；
//   - 鼠标移到图片/色块/段落上时右上角轻浮单颗删除图标按钮，一键删除并提示支持 ⌘Z / Ctrl+Z 撤销。

export type BlockLevel = 'p' | 'h2' | 'h3'

const TEXT_SELECTOR = 'p, h2, h3, h4, li, figcaption'
const BLOCK_SELECTOR = 'figure.image, figure, p, h2, h3, h4, ul, ol, table, section, blockquote'
const MEDIA_SELECTOR = 'img, video, audio, iframe, table, hr, svg'
const FOOTER_MARKER = 'fbif-preview-footer'
const SITE_FOOTER_START_MARKER = 'fbif-site-footer-start'
const FLUSH_INLINE_EDIT_EVENT = 'fbif:flush-inline-edit'
export const RECHECK_INLINE_TEXT_EVENT = 'fbif:recheck-inline-text'
const OPENING_ATTRIBUTION_RE = /原创|转载|来源|出处|授权发布/
const INVISIBLE_TEXT_RE = /[\s\u00a0\u200b\u200c\u200d\ufeff]+/g

function hasExplicitSiteFooterMarker(root: HTMLElement): boolean {
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 8 && child.nodeValue === SITE_FOOTER_START_MARKER) return true
  }
  return false
}

function isInsideFooter(el: HTMLElement, root: HTMLElement): boolean {
  if (el.closest('[data-block-id], .ft-footer')) return true
  const hasExplicit = hasExplicitSiteFooterMarker(root)
  for (const child of Array.from(root.childNodes)) {
    const isBoundary =
      (child.nodeType === 8 && (child.nodeValue === SITE_FOOTER_START_MARKER || child.nodeValue === FOOTER_MARKER)) ||
      (!hasExplicit &&
        child.nodeType === 1 &&
        (child as HTMLElement).tagName === 'P' &&
        ((child as HTMLElement).textContent || '').trim() === '提示：')
    if (isBoundary) {
      if (child === el) return true
      return !!(child.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    }
  }
  return false
}

function isFooterBoundaryNode(node: Node | null, root: HTMLElement): boolean {
  if (!node) return false
  if (node.nodeType === 8 && (node.nodeValue === SITE_FOOTER_START_MARKER || node.nodeValue === FOOTER_MARKER)) return true
  if (node.nodeType === 1) return isInsideFooter(node as HTMLElement, root)
  return false
}

export function isEmptyContent(el: HTMLElement): boolean {
  if (el.querySelector(MEDIA_SELECTOR)) return false
  return !(el.textContent || '').replace(INVISIBLE_TEXT_RE, '')
}

function isBlankSpacer(el: HTMLElement): boolean {
  if (el.tagName !== 'P') return false
  return isEmptyContent(el)
}

function isHeadingTag(el: HTMLElement | null): boolean {
  return !!el && (el.tagName === 'H2' || el.tagName === 'H3' || el.tagName === 'H4')
}

/** 保护正文开头的斜体来源/版权声明段，避免鼠标悬停误点删除或误转标题。 */
function isOpeningAttribution(el: HTMLElement | null, root: HTMLElement): boolean {
  if (!el) return false
  if (el.classList.contains('ft-source') || el.getAttribute('data-role') === 'author') return true
  if (el.tagName !== 'P') return false
  const text = (el.textContent || '').trim()
  if (!text || !OPENING_ATTRIBUTION_RE.test(text)) return false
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
  if (/font-style\s*:\s*italic/i.test(el.getAttribute('style') || '')) return true
  try {
    return getComputedStyle(el).fontStyle === 'italic'
  } catch {
    return false
  }
}

function documentUsesJustify(root: HTMLElement, currentEl?: HTMLElement | null): boolean {
  if (currentEl?.style.textAlign === 'justify') return true
  for (const node of Array.from(root.querySelectorAll<HTMLElement>('p, h2, h3'))) {
    if (node.closest('figcaption') || isInsideFooter(node, root)) continue
    if (node.style.textAlign === 'justify') return true
  }
  return false
}

function createBlankLine(justify: boolean): HTMLParagraphElement {
  const p = document.createElement('p')
  if (justify) p.style.textAlign = 'justify'
  p.appendChild(document.createElement('br'))
  return p
}

function normalizeCaptionSpacerAfter(anchor: HTMLElement | null, root: HTMLElement) {
  const after = anchor?.nextElementSibling as HTMLElement | null
  if (!after || !isBlankSpacer(after) || isInsideFooter(after, root)) return
  if (after.style.textAlign === 'center') {
    if (documentUsesJustify(root)) {
      after.style.textAlign = 'justify'
    } else {
      after.style.removeProperty('text-align')
      if (!after.getAttribute('style')) after.removeAttribute('style')
    }
  }
}

function nextSiblingBeforeFooter(el: HTMLElement, root: HTMLElement): HTMLElement | null {
  let cursor: Node | null = el.nextSibling
  while (cursor) {
    if (isFooterBoundaryNode(cursor, root)) return null
    if (cursor.nodeType === 1) return cursor as HTMLElement
    cursor = cursor.nextSibling
  }
  return null
}

function findEditableText(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  const el = target instanceof HTMLElement ? target : (target as Node | null)?.parentElement
  if (!el || !root.contains(el)) return null
  if (el.closest('a, img, table')) return null
  let block = el.closest<HTMLElement>(TEXT_SELECTOR)
  if (!block || !root.contains(block)) return null
  if (block.tagName === 'FIGCAPTION') {
    const innerP = Array.from(block.querySelectorAll<HTMLElement>('p')).find(p => !isBlankSpacer(p))
    if (innerP) block = innerP
    else if (block.querySelector('p')) return null
  }
  if (isInsideFooter(block, root) || isBlankSpacer(block)) return null
  if (block.tagName === 'FIGCAPTION' && isEmptyContent(block)) return null
  return block
}

function findCandidateBlock(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  const el = target instanceof HTMLElement ? target : (target as Node | null)?.parentElement
  if (!el || !root.contains(el)) return null
  const fig = el.closest<HTMLElement>('figure.image, figure')
  if (fig && root.contains(fig)) return fig
  const tbl = el.closest<HTMLElement>('table')
  if (tbl && root.contains(tbl)) return tbl
  const list = el.closest<HTMLElement>('ul, ol')
  if (list && root.contains(list)) return list
  const block = el.closest<HTMLElement>(BLOCK_SELECTOR)
  if (!block || !root.contains(block) || block === root) return null
  return block
}

function isDeletableBlock(block: HTMLElement, root: HTMLElement): boolean {
  if (isInsideFooter(block, root)) return false
  if (block.tagName === 'FIGURE' || block.tagName === 'TABLE' || block.tagName === 'UL' || block.tagName === 'OL') return true
  if (isBlankSpacer(block) || isOpeningAttribution(block, root)) return false
  return true
}

/** 只有普通正文段落或标题（p/h2/h3/h4）可切换段落级别，图注、图片、页脚、列表、表格、引用与开头出处一律不开放。 */
export function canChangeBlockLevel(el: HTMLElement, root: HTMLElement): boolean {
  if (!root.contains(el)) return false
  const tag = el.tagName
  if (tag !== 'P' && tag !== 'H2' && tag !== 'H3' && tag !== 'H4') return false
  if (el.closest('figure, figcaption, li, ul, ol, table, blockquote')) return false
  if (el.querySelector(MEDIA_SELECTOR)) return false
  if (isInsideFooter(el, root) || isBlankSpacer(el) || isOpeningAttribution(el, root)) return false
  return true
}

export function blockLevelOf(el: HTMLElement): BlockLevel | null {
  if (el.tagName === 'H2') return 'h2'
  if (el.tagName === 'H3') return 'h3'
  if (el.tagName === 'P') return 'p'
  return null
}

/**
 * 切换当前段落的块级标签（大标题 h2 / 小标题 h3 / 正文 p），完整保留文字、链接与行内样式，
 * 去掉旧 mctoc_* 锚点以便发布组装重算目录，并按 FoodTalks 规范维护紧邻单个空行。
 */
export function convertBlockLevel(el: HTMLElement, target: BlockLevel, root: HTMLElement): HTMLElement | null {
  if (!canChangeBlockLevel(el, root)) return null
  if (el.tagName.toLowerCase() === target) return el

  const justify = documentUsesJustify(root, el)
  const nextEl = document.createElement(target)
  if (justify) nextEl.style.textAlign = 'justify'
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase()
    if (name === 'style' || name === 'class' || name === 'contenteditable') continue
    if (name === 'id' && /^mctoc_/i.test(attr.value)) continue
    nextEl.setAttribute(attr.name, attr.value)
  }
  while (el.firstChild) nextEl.appendChild(el.firstChild)
  el.replaceWith(nextEl)

  const prev = nextEl.previousElementSibling as HTMLElement | null
  const next = nextSiblingBeforeFooter(nextEl, root)

  if (target === 'h2') {
    // 一级标题前保留 1 个空行，紧贴后文首段（不叠加多余空行）
    if (prev && !isBlankSpacer(prev) && !isHeadingTag(prev)) {
      nextEl.parentNode?.insertBefore(createBlankLine(justify), nextEl)
    }
    if (next && isBlankSpacer(next) && nextSiblingBeforeFooter(next, root)) {
      next.remove()
    }
  } else if (target === 'h3') {
    // 二级标题段前、段后紧贴（保留开头署名后的分隔空行）
    if (prev && isBlankSpacer(prev) && !isOpeningAttribution(prev.previousElementSibling as HTMLElement | null, root)) {
      prev.remove()
    }
    if (next && isBlankSpacer(next) && nextSiblingBeforeFooter(next, root)) {
      next.remove()
    }
  } else {
    // 还原正文：恢复与其他正文块之间的 1 个标准空行（紧贴标题或已有空行时不重复插入）
    if (prev && !isBlankSpacer(prev) && !isHeadingTag(prev)) {
      nextEl.parentNode?.insertBefore(createBlankLine(justify), nextEl)
    }
    if (next && !isBlankSpacer(next) && next.tagName !== 'H3' && next.tagName !== 'H4') {
      nextEl.parentNode?.insertBefore(createBlankLine(justify), next)
    }
  }

  return nextEl
}

/**
 * 清理已被整段清空的块：
 *   - 图注（figcaption 内的 p 或 figcaption 本身）：删掉空 p，若 figcaption 已无内容则连空壳一并移除，保留图片本身与原有段距；
 *   - 列表项（li）：删掉空项，若列表已空则移除空 ul/ol；
 *   - 独立图注或普通段落/标题：删掉被清空的节点，并仅合并这次删除导致的相邻重复空行，不触碰稿件别处的有意空行。
 */
export function cleanupEmptiedBlock(el: HTMLElement, root: HTMLElement): boolean {
  if (!el.isConnected || !root.contains(el) || !isEmptyContent(el)) return false

  const figcaption = el.tagName === 'FIGCAPTION' ? el : el.closest<HTMLElement>('figcaption')
  if (figcaption && root.contains(figcaption)) {
    const figure = figcaption.closest<HTMLElement>('figure')
    if (el !== figcaption) el.remove()
    if (figcaption.isConnected && isEmptyContent(figcaption)) {
      figcaption.remove()
      normalizeCaptionSpacerAfter(figure, root)
    }
    return true
  }

  if (el.tagName === 'LI') {
    const list = el.parentElement
    el.remove()
    if (list && (list.tagName === 'UL' || list.tagName === 'OL') && !list.querySelector('li')) {
      const prev = list.previousElementSibling as HTMLElement | null
      const next = nextSiblingBeforeFooter(list, root)
      list.remove()
      if (prev && next && isBlankSpacer(prev) && isBlankSpacer(next)) next.remove()
    }
    return true
  }

  const prev = el.previousElementSibling as HTMLElement | null
  const next = nextSiblingBeforeFooter(el, root)
  el.remove()

  if (prev && next && isBlankSpacer(prev) && isBlankSpacer(next)) {
    next.remove()
  } else if (!prev && next && isBlankSpacer(next)) {
    next.remove()
  } else if (prev && (prev.tagName === 'FIGURE' || prev.querySelector('img, video'))) {
    normalizeCaptionSpacerAfter(prev, root)
  }
  return true
}

/** 同步收口正在行内编辑的节点（供复制、保存草稿、发布预检与跨渠道切换调用，防止带出脏属性或未清理的空图注）。 */
export function flushInlineEdit(contentEl: HTMLElement | null | undefined) {
  if (!contentEl) return
  contentEl.dispatchEvent(new CustomEvent(FLUSH_INLINE_EDIT_EVENT))
  const residual = contentEl.querySelector<HTMLElement>('.ed-inline-editing')
  if (residual) {
    residual.blur()
    restoreEditAttrs(residual, null)
    cleanupEmptiedBlock(residual, contentEl)
  }
}

function activeInlineFormats(activeEl: HTMLElement, range: Range) {
  const container =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as HTMLElement)
      : range.commonAncestorContainer.parentElement
  const inside = (sel: string) => {
    const hit = container?.closest(sel)
    return !!hit && activeEl.contains(hit)
  }
  return {
    strong: inside('strong, b'),
    sup: inside('sup'),
    sub: inside('sub'),
  }
}

function toggleInlineTag(tagName: 'strong' | 'sup' | 'sub', activeEl: HTMLElement) {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return
  const range = sel.getRangeAt(0)
  if (!activeEl.contains(range.commonAncestorContainer)) return

  const upper = tagName.toUpperCase()
  const selector = tagName === 'strong' ? 'strong, b' : tagName
  const ancestor = (
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as HTMLElement)
      : range.commonAncestorContainer.parentElement
  )?.closest(selector)

  if (ancestor && activeEl.contains(ancestor)) {
    const parent = ancestor.parentNode
    if (!parent) return
    const first = ancestor.firstChild
    const last = ancestor.lastChild
    const frag = document.createDocumentFragment()
    while (ancestor.firstChild) frag.appendChild(ancestor.firstChild)
    parent.replaceChild(frag, ancestor)
    if (first && last) {
      const nextRange = document.createRange()
      nextRange.setStartBefore(first)
      nextRange.setEndAfter(last)
      sel.removeAllRanges()
      sel.addRange(nextRange)
    } else {
      sel.removeAllRanges()
    }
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

interface AnchorRect {
  top: number
  bottom: number
  left: number
  width: number
}

interface BubbleState {
  top: number
  left: number
  maxWidth: number
  anchor: AnchorRect
  allowBlockLevel: boolean
  blockLevel: BlockLevel | null
  formats: { strong: boolean; sup: boolean; sub: boolean }
}

const BUBBLE_DESKTOP_GAP = 12
const BUBBLE_COMPACT_GAP = 8
const BUBBLE_OVERLAY_TRACK_GAP = 12
const BUBBLE_TOP_SAFE = 56
const BUBBLE_VERTICAL_GAP = 10

/**
 * 计算选字格式浮条的水平/垂直定位与最大宽度：
 * - 水平方向严格限制在正文预览滚动区（scrollEl）的可见内侧，不硬编码左栏宽度，避免遮挡左栏滚动条或预览区右侧滚动条；
 * - 经典滚动条由 clientLeft / clientWidth 自动扣出，覆盖式滚动条（可纵向滚动且不占 clientWidth）额外预留右侧轨道空隙；
 * - 手机或预览区宽度不足时自动下调 maxWidth 让浮条折行，绝不溢出视口。
 */
export function clampBubblePosition(
  anchor: AnchorRect,
  width: number,
  height: number,
  scrollEl?: HTMLElement | null,
): { top: number; left: number; maxWidth: number } {
  const vw = Math.max(window.innerWidth || document.documentElement?.clientWidth || 0, 160)
  const vh = Math.max(window.innerHeight || document.documentElement?.clientHeight || 0, 160)

  let visibleLeft = 0
  let visibleRight = vw
  let hasOverlayRightTrack = false
  let minTop = BUBBLE_TOP_SAFE
  let maxBottom = vh - BUBBLE_VERTICAL_GAP

  if (scrollEl) {
    const rect = scrollEl.getBoundingClientRect()
    if (rect.width > 0) {
      const clientLeft = Math.max(0, scrollEl.clientLeft || 0)
      const innerLeft = rect.left + clientLeft
      const rawClientWidth = scrollEl.clientWidth || 0
      const hasClientWidth = rawClientWidth > 0 && rawClientWidth <= rect.width + 1
      const innerRight = hasClientWidth ? Math.min(rect.right, innerLeft + rawClientWidth) : rect.right
      const clippedLeft = Math.max(0, innerLeft)
      const clippedRight = Math.min(vw, innerRight)
      if (clippedRight - clippedLeft >= 80) {
        visibleLeft = clippedLeft
        visibleRight = clippedRight
        const classicRightTrack = hasClientWidth ? Math.max(0, rect.right - innerRight) : 0
        const isVerticallyScrollable = scrollEl.clientHeight > 0 && scrollEl.scrollHeight > scrollEl.clientHeight + 1
        // 仅当预览区右内侧仍在视口内时，为覆盖式纵向滚动条轨道预留额外空隙
        hasOverlayRightTrack = isVerticallyScrollable && classicRightTrack < 4 && clientLeft < 4 && innerRight <= vw + 1
      }
    }
    if (rect.height > 0) {
      const clientTop = Math.max(0, scrollEl.clientTop || 0)
      const innerTop = rect.top + clientTop
      const rawClientHeight = scrollEl.clientHeight || 0
      const hasClientHeight = rawClientHeight > 0 && rawClientHeight <= rect.height + 1
      const innerBottom = hasClientHeight ? Math.min(rect.bottom, innerTop + rawClientHeight) : rect.bottom
      const nextMinTop = Math.max(BUBBLE_TOP_SAFE, Math.ceil(innerTop) + 4)
      const nextMaxBottom = Math.min(vh - BUBBLE_VERTICAL_GAP, Math.floor(innerBottom) - BUBBLE_VERTICAL_GAP)
      if (nextMaxBottom - nextMinTop >= 40) {
        minTop = nextMinTop
        maxBottom = nextMaxBottom
      }
    }
  }

  const visibleSpan = Math.max(0, visibleRight - visibleLeft)
  const baseGap = visibleSpan >= 420 ? BUBBLE_DESKTOP_GAP : BUBBLE_COMPACT_GAP
  const edgeGap = Math.min(baseGap, Math.max(0, Math.floor(visibleSpan / 6)))
  const overlayReserve = hasOverlayRightTrack
    ? Math.min(BUBBLE_OVERLAY_TRACK_GAP, Math.max(0, Math.floor((visibleSpan - edgeGap * 2) / 5)))
    : 0

  const minLeft = Math.ceil(visibleLeft + edgeGap)
  const maxRight = Math.max(minLeft, Math.floor(visibleRight - edgeGap - overlayReserve))
  const maxWidth = Math.max(0, maxRight - minLeft)

  const bw = maxWidth > 0 ? Math.min(Math.ceil(width), maxWidth) : Math.ceil(width)
  const bh = Math.max(Math.ceil(height), 32)
  const maxLeft = Math.max(minLeft, maxRight - bw)
  const rawLeft = anchor.left + anchor.width / 2 - bw / 2
  const left = Math.max(minLeft, Math.min(maxLeft, Math.round(rawLeft)))

  const maxTop = Math.max(minTop, maxBottom - bh)
  const preferTop = anchor.top - bh - BUBBLE_VERTICAL_GAP
  const top =
    preferTop >= minTop
      ? Math.min(maxTop, Math.round(preferTop))
      : Math.min(maxTop, Math.max(minTop, Math.round(anchor.bottom + BUBBLE_VERTICAL_GAP)))

  return { top, left, maxWidth }
}

interface ActiveSnapshot {
  fullHtml: string
  elHtml: string
  prevContentEditable: string | null
  hadInput?: boolean
}

// 选删再重输可以得到完全一样的 HTML。仅通知校对器复核原位，不产生整页撤销记录。
function recheckInlineText(el: HTMLElement, snap: ActiveSnapshot | null) {
  if (snap?.hadInput) el.dispatchEvent(new Event(RECHECK_INLINE_TEXT_EVENT, { bubbles: true }))
}

const INLINE_EDIT_CLASS = 'ed-inline-editing'

function enterEdit(el: HTMLElement) {
  el.setAttribute('contenteditable', 'true')
  el.contentEditable = 'true'
  // 校对高亮从末尾独立移除。编辑标记放在开头，保留原有空白及空 class 与无 class 的区别。
  const classes = el.getAttribute('class')
  el.setAttribute('class', classes === null ? INLINE_EDIT_CLASS : INLINE_EDIT_CLASS + ' ' + classes)
}

function restoreEditAttrs(el: HTMLElement, snap: ActiveSnapshot | null) {
  if (snap?.prevContentEditable === null || snap?.prevContentEditable === undefined) {
    el.contentEditable = 'inherit'
    el.removeAttribute('contenteditable')
  } else {
    el.setAttribute('contenteditable', snap.prevContentEditable)
    el.contentEditable = snap.prevContentEditable
  }
  const classes = el.getAttribute('class')
  if (classes === INLINE_EDIT_CLASS) el.removeAttribute('class')
  else if (classes?.startsWith(INLINE_EDIT_CLASS + ' ')) el.setAttribute('class', classes.slice(INLINE_EDIT_CLASS.length + 1))
  else if (classes) el.classList.remove(INLINE_EDIT_CLASS)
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
  const activeSnapshotRef = useRef<ActiveSnapshot | null>(null)
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const deleteBtnRef = useRef<HTMLDivElement | null>(null)
  const hoverTargetRef = useRef<HTMLElement | null>(null)
  const lastCandidateRef = useRef<HTMLElement | null>(null)
  const updateBubbleRef = useRef<() => void>(() => {})

  const [bubble, setBubble] = useState<BubbleState | null>(null)
  const [deletePos, setDeletePos] = useState<{ top: number; left: number } | null>(null)

  useEffect(() => {
    const contentEl = contentRef.current
    const scrollEl = scrollRef.current
    if (!enabled || !contentEl) {
      setBubble(null)
      setDeletePos(null)
      return
    }

    const onInput = (event: Event) => {
      const snap = activeSnapshotRef.current
      if (snap && activeElRef.current?.contains(event.target as Node)) snap.hadInput = true
    }

    const commitActive = () => {
      const el = activeElRef.current
      const snap = activeSnapshotRef.current
      if (!el) return
      activeElRef.current = null
      activeSnapshotRef.current = null
      setBubble(null)
      // 换稿和重排会直接换掉整篇正文，正在编辑的旧段落收不到失焦。它的快照是旧稿，不能记成新稿的一步。
      if (!contentEl.contains(el)) return
      restoreEditAttrs(el, snap)
      const removed = cleanupEmptiedBlock(el, contentEl)
      if (removed) {
        if (snap) onRecordEdit(snap.fullHtml, 'delete')
        return
      }
      if (snap && el.innerHTML !== snap.elHtml) {
        onRecordEdit(snap.fullHtml, 'text')
      } else {
        recheckInlineText(el, snap)
      }
    }

    const updateSelectionBubble = () => {
      const activeEl = activeElRef.current
      if (!activeEl || !contentEl.contains(activeEl)) {
        setBubble(null)
        return
      }
      const sel = window.getSelection()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !sel.toString().trim()) {
        setBubble(null)
        return
      }
      const range = sel.getRangeAt(0)
      if (!activeEl.contains(range.commonAncestorContainer)) {
        setBubble(null)
        return
      }
      const rect = range.getBoundingClientRect()
      if (!rect.width && !rect.height) {
        setBubble(null)
        return
      }
      const allowBlockLevel = canChangeBlockLevel(activeEl, contentEl)
      const anchor: AnchorRect = {
        top: rect.top,
        bottom: rect.bottom || rect.top + rect.height,
        left: rect.left,
        width: rect.width,
      }
      const measured = bubbleRef.current?.getBoundingClientRect()
      const estWidth = measured && measured.width > 0 ? measured.width : allowBlockLevel ? 276 : 104
      const estHeight = measured && measured.height > 0 ? measured.height : 36
      const pos = clampBubblePosition(anchor, estWidth, estHeight, scrollRef.current)
      setBubble({
        top: pos.top,
        left: pos.left,
        maxWidth: pos.maxWidth,
        anchor,
        allowBlockLevel,
        blockLevel: allowBlockLevel ? blockLevelOf(activeEl) : null,
        formats: activeInlineFormats(activeEl, range),
      })
    }
    updateBubbleRef.current = updateSelectionBubble

    const onClick = (event: MouseEvent) => {
      const editable = findEditableText(event.target, contentEl)
      if (!editable) return
      if (activeElRef.current && activeElRef.current !== editable) {
        commitActive()
      }
      if (activeElRef.current === editable) return
      activeSnapshotRef.current = {
        fullHtml: contentEl.innerHTML,
        elHtml: editable.innerHTML,
        prevContentEditable: editable.getAttribute('contenteditable'),
      }
      enterEdit(editable)
      activeElRef.current = editable
      lastCandidateRef.current = null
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
        return
      }
      // 整段已删空后再次按退格或删除：立刻收口并移除空块/空图注壳，不再残留不可删的空行。
      if ((event.key === 'Backspace' || event.key === 'Delete') && !event.isComposing && isEmptyContent(activeEl)) {
        event.preventDefault()
        commitActive()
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
      const candidate = findCandidateBlock(event.target, contentEl)
      if (candidate === lastCandidateRef.current) return
      lastCandidateRef.current = candidate
      const block = candidate && isDeletableBlock(candidate, contentEl) ? candidate : null
      if (block === hoverTargetRef.current) return
      updateDeletePosition(block)
    }

    const onMouseLeave = (event: MouseEvent) => {
      const next = event.relatedTarget as Node | null
      if (next && deleteBtnRef.current?.contains(next)) return
      lastCandidateRef.current = null
      hoverTargetRef.current = null
      setDeletePos(null)
    }

    const onScroll = () => {
      lastCandidateRef.current = null
      setDeletePos(null)
      hoverTargetRef.current = null
      if (activeElRef.current) updateSelectionBubble()
    }

    const onFlush = () => commitActive()

    contentEl.addEventListener('click', onClick)
    contentEl.addEventListener('focusout', onFocusOut)
    contentEl.addEventListener('input', onInput)
    contentEl.addEventListener('paste', onPaste)
    contentEl.addEventListener('keydown', onKeyDown)
    contentEl.addEventListener('mousemove', onMouseMove)
    contentEl.addEventListener('mouseleave', onMouseLeave)
    contentEl.addEventListener(FLUSH_INLINE_EDIT_EVENT, onFlush)
    document.addEventListener('selectionchange', updateSelectionBubble)
    window.addEventListener('resize', updateSelectionBubble)
    window.visualViewport?.addEventListener('resize', updateSelectionBubble)
    scrollEl?.addEventListener('scroll', onScroll, { passive: true })
    let resizeObserver: ResizeObserver | null = null
    if (scrollEl && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        if (activeElRef.current) updateSelectionBubble()
      })
      resizeObserver.observe(scrollEl)
    }

    return () => {
      commitActive()
      contentEl.removeEventListener('click', onClick)
      contentEl.removeEventListener('focusout', onFocusOut)
      contentEl.removeEventListener('input', onInput)
      contentEl.removeEventListener('paste', onPaste)
      contentEl.removeEventListener('keydown', onKeyDown)
      contentEl.removeEventListener('mousemove', onMouseMove)
      contentEl.removeEventListener('mouseleave', onMouseLeave)
      contentEl.removeEventListener(FLUSH_INLINE_EDIT_EVENT, onFlush)
      document.removeEventListener('selectionchange', updateSelectionBubble)
      window.removeEventListener('resize', updateSelectionBubble)
      window.visualViewport?.removeEventListener('resize', updateSelectionBubble)
      scrollEl?.removeEventListener('scroll', onScroll)
      resizeObserver?.disconnect()
    }
  }, [enabled, contentRef, scrollRef, onRecordEdit])

  // 浮条真实渲染后按实际宽高与预览滚动区可见内侧微调位置，确保左右不压栏边或滚动条、窄屏自动折行且顶部不压顶栏。
  useLayoutEffect(() => {
    if (!bubble || !bubbleRef.current) return
    const rect = bubbleRef.current.getBoundingClientRect()
    if (!rect.width && !rect.height) return
    const next = clampBubblePosition(bubble.anchor, rect.width, rect.height, scrollRef.current)
    if (
      Math.abs(next.left - bubble.left) > 1 ||
      Math.abs(next.top - bubble.top) > 1 ||
      next.maxWidth !== bubble.maxWidth
    ) {
      setBubble(prev => (prev ? { ...prev, left: next.left, top: next.top, maxWidth: next.maxWidth } : prev))
    }
  }, [bubble, scrollRef])

  if (!enabled) return null

  const applyFormat = (tag: 'strong' | 'sup' | 'sub') => {
    const activeEl = activeElRef.current
    if (!activeEl) return
    toggleInlineTag(tag, activeEl)
    updateBubbleRef.current()
  }

  const applyBlockLevel = (target: BlockLevel) => {
    const contentEl = contentRef.current
    const activeEl = activeElRef.current
    const snap = activeSnapshotRef.current
    if (!contentEl || !activeEl || !canChangeBlockLevel(activeEl, contentEl)) return
    if (activeEl.tagName.toLowerCase() === target) return

    const sel = window.getSelection()
    const savedRange =
      sel && sel.rangeCount > 0 && activeEl.contains(sel.getRangeAt(0).commonAncestorContainer)
        ? {
            startContainer: sel.getRangeAt(0).startContainer,
            startOffset: sel.getRangeAt(0).startOffset,
            endContainer: sel.getRangeAt(0).endContainer,
            endOffset: sel.getRangeAt(0).endOffset,
          }
        : null

    // 先还原编辑态属性再取撤销前快照，避免撤销栈或持久化 HTML 混入 contenteditable / ed-inline-editing。
    restoreEditAttrs(activeEl, snap)
    const beforeConvertHtml = contentEl.innerHTML
    // 校对历史按回调当时的 DOM 记录位置。换标签会增删空行，先在原段提交未失焦的输入。
    const inputHtml = activeEl.innerHTML
    if (snap && inputHtml !== snap.elHtml) {
      activeSnapshotRef.current = { ...snap, fullHtml: beforeConvertHtml, elHtml: inputHtml }
      onRecordEdit(snap.fullHtml, 'text')
    } else {
      recheckInlineText(activeEl, snap)
    }
    const converted = convertBlockLevel(activeEl, target, contentEl)
    if (!converted) {
      enterEdit(activeEl)
      return
    }
    const cleanAfterHtml = contentEl.innerHTML
    onRecordEdit(beforeConvertHtml, 'text')

    activeSnapshotRef.current = {
      fullHtml: cleanAfterHtml,
      elHtml: converted.innerHTML,
      prevContentEditable: converted.getAttribute('contenteditable'),
    }
    enterEdit(converted)
    activeElRef.current = converted
    converted.focus({ preventScroll: true })

    if (sel && savedRange) {
      try {
        const nextRange = document.createRange()
        const startNode = savedRange.startContainer === activeEl ? converted : savedRange.startContainer
        const endNode = savedRange.endContainer === activeEl ? converted : savedRange.endContainer
        nextRange.setStart(startNode, savedRange.startOffset)
        nextRange.setEnd(endNode, savedRange.endOffset)
        sel.removeAllRanges()
        sel.addRange(nextRange)
      } catch {
        // 选区恢复失败时保持聚焦即可
      }
    }
    updateBubbleRef.current()
  }

  const deleteHoveredBlock = () => {
    const contentEl = contentRef.current
    const block = hoverTargetRef.current
    if (!contentEl || !block || !contentEl.contains(block)) return
    const prevHtml = contentEl.innerHTML
    const prev = block.previousElementSibling as HTMLElement | null
    const next = nextSiblingBeforeFooter(block, contentEl)
    block.remove()
    if (prev && next && isBlankSpacer(prev) && isBlankSpacer(next)) {
      next.remove()
    } else if (!prev && next && isBlankSpacer(next)) {
      next.remove()
    }
    lastCandidateRef.current = null
    hoverTargetRef.current = null
    setDeletePos(null)
    onRecordEdit(prevHtml, 'delete')
    openToast('已删除该内容块，按 ⌘Z 可撤销', { type: 'info' })
  }

  const showHoverTip =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(hover: hover)').matches
      : true

  return (
    <>
      {bubble &&
        createPortal(
          <div
            ref={bubbleRef}
            className="ed-inline-bubble"
            role="toolbar"
            aria-label="文本格式"
            style={{
              top: bubble.top,
              left: bubble.left,
              maxWidth: bubble.maxWidth > 0 ? bubble.maxWidth : undefined,
            }}
            onMouseDown={e => e.preventDefault()}
          >
            {bubble.allowBlockLevel && (
              <>
                <Button
                  size="sm"
                  variant={bubble.blockLevel === 'h2' ? 'filled' : 'outlined'}
                  color={bubble.blockLevel === 'h2' ? 'primary' : 'default'}
                  className="ed-inline-bubble-btn"
                  aria-pressed={bubble.blockLevel === 'h2'}
                  onClick={() => applyBlockLevel('h2')}
                >
                  大标题
                </Button>
                <Button
                  size="sm"
                  variant={bubble.blockLevel === 'h3' ? 'filled' : 'outlined'}
                  color={bubble.blockLevel === 'h3' ? 'primary' : 'default'}
                  className="ed-inline-bubble-btn"
                  aria-pressed={bubble.blockLevel === 'h3'}
                  onClick={() => applyBlockLevel('h3')}
                >
                  小标题
                </Button>
                <Button
                  size="sm"
                  variant={bubble.blockLevel === 'p' ? 'filled' : 'outlined'}
                  color={bubble.blockLevel === 'p' ? 'primary' : 'default'}
                  className="ed-inline-bubble-btn"
                  aria-pressed={bubble.blockLevel === 'p'}
                  onClick={() => applyBlockLevel('p')}
                >
                  正文
                </Button>
                <span className="ed-inline-bubble-sep" aria-hidden="true" />
              </>
            )}
            <Button
              size="sm"
              variant={bubble.formats.strong ? 'filled' : 'outlined'}
              color={bubble.formats.strong ? 'primary' : 'default'}
              className="ed-inline-bubble-btn ed-inline-bubble-btn--mark"
              aria-label="加粗"
              aria-pressed={bubble.formats.strong}
              tooltip={showHoverTip ? '加粗' : false}
              onClick={() => applyFormat('strong')}
            >
              <span className="ed-inline-mark-bold" aria-hidden="true">
                B
              </span>
            </Button>
            <Button
              size="sm"
              variant={bubble.formats.sup ? 'filled' : 'outlined'}
              color={bubble.formats.sup ? 'primary' : 'default'}
              className="ed-inline-bubble-btn ed-inline-bubble-btn--mark"
              aria-label="上标"
              aria-pressed={bubble.formats.sup}
              tooltip={showHoverTip ? '上标' : false}
              onClick={() => applyFormat('sup')}
            >
              <span className="ed-inline-mark-script" aria-hidden="true">
                X<sup>2</sup>
              </span>
            </Button>
            <Button
              size="sm"
              variant={bubble.formats.sub ? 'filled' : 'outlined'}
              color={bubble.formats.sub ? 'primary' : 'default'}
              className="ed-inline-bubble-btn ed-inline-bubble-btn--mark"
              aria-label="下标"
              aria-pressed={bubble.formats.sub}
              tooltip={showHoverTip ? '下标' : false}
              onClick={() => applyFormat('sub')}
            >
              <span className="ed-inline-mark-script" aria-hidden="true">
                X<sub>2</sub>
              </span>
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
