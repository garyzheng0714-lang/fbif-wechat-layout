import type { Json } from '../lib/kernel-bridge'
import type { Channel, ChromeState, ImportLink } from './kernel'

// 跨渠道（公众号 <-> FoodTalks）切换账号时的内存交接与 DOM 回提工具：
//   - 在 SPA 内切换账号不走整页刷新，内存交接可直接保留大体积 DOCX、blob: 图与未消费的原块列表；
//   - 单次消费且核对目标渠道与账号，避免过期交接串到无关页面（红线 25）；
//   - 自动转载定稿或 FoodTalks 预览经过轻编辑后，可从实时 DOM 提取干净中立 Block[] 交给目标渠道重排。

export interface ArticleInputSnapshot {
  kind: 'blocks' | 'docx' | 'md'
  payload: Json
  isRepost?: boolean
  manualStrategy?: string
  title?: string
  displayName?: string
  sourceIsDocx?: boolean
  bodyOnly?: boolean
  textFixes?: { wrong: string; correct: string; evidence: string }[]
}

export interface TransferredSiteMeta {
  title: string
  author: string
  summary: string
  tags: string[]
  dirty: {
    title: boolean
    author: boolean
    summary: boolean
    tags: boolean
  }
}

export interface ArticleChannelHandoff {
  kind: 'article'
  targetChannel: Channel
  targetAccountId: string
  input: ArticleInputSnapshot
  /** 未被 FoodTalks 摘要提取消费的原始正文块（mp <-> ft 往返切换不丢导语段）。 */
  rawUrlBlocks?: Json[] | null
  sourceUrl?: string
  inputText?: string
  inputLinks?: ImportLink[]
  file?: ChromeState['file']
  /** 从 FoodTalks 切到公众号时，保证落回「文章」载体而非上次留下的「贴图」。 */
  ensureArticle?: boolean
  /** 保留 FoodTalks 顶部元信息（作者、标签、摘要、标题），跨公众号切回 FoodTalks 时原样恢复不丢失。 */
  siteMeta?: TransferredSiteMeta | null
}

export interface EmptyChannelHandoff {
  kind: 'empty'
  targetChannel: Channel
  targetAccountId: string
}

export type ChannelHandoff = ArticleChannelHandoff | EmptyChannelHandoff

let pendingHandoff: ChannelHandoff | null = null

export function setChannelHandoff(handoff: ChannelHandoff) {
  pendingHandoff = handoff
}

export function clearChannelHandoff() {
  pendingHandoff = null
}

/** 取出并消费跨渠道交接；若目标渠道或账号不匹配则清空并返回 null。 */
export function takeChannelHandoff(channel: Channel, accountId: string): ChannelHandoff | null {
  const current = pendingHandoff
  pendingHandoff = null
  if (!current) return null
  if (current.targetChannel !== channel) return null
  if (current.targetAccountId && accountId && current.targetAccountId !== accountId) return null
  return current
}

// ---- FoodTalks 预览 DOM -> 中立 Block[]（仅在用户做过轻编辑或旧转载任务缺 blocks 时兜底） ----

const FOOTER_MARKER = 'fbif-preview-footer'
const SITE_FOOTER_START_MARKER = 'fbif-site-footer-start'
const OPENING_ATTRIBUTION_RE = /^(?:本文(?:为|系|首发|转载).{0,80}(?:原创|转载|授权|出处)|(?:来源|出处|作者|撰文|编辑)\s*[：:])/

interface RunStyle {
  bold?: boolean
  italic?: boolean
  sup?: boolean
  sub?: boolean
  href?: string
}

interface ExtractedRun {
  type: 'txt' | 'link'
  text: string
  bold?: boolean
  italic?: boolean
  sup?: boolean
  sub?: boolean
  href?: string
}

function cleanBlockText(el: Element): string {
  return (el.textContent || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
}

function isSafeHttpHref(raw: string | null): string {
  const s = String(raw || '').trim()
  return /^https?:\/\//i.test(s) ? s : ''
}

function isSpacerElement(el: HTMLElement): boolean {
  if (el.tagName !== 'P' && el.tagName !== 'DIV') return false
  return !(el.textContent || '').replace(/\u00a0/g, ' ').trim() && !el.querySelector('img, table, iframe, video')
}

function isAutoOpeningAttribution(el: HTMLElement): boolean {
  if (el.classList.contains('ft-source') || el.getAttribute('data-role') === 'author') return true
  if (el.tagName !== 'P') return false
  const text = cleanBlockText(el)
  if (!text || !OPENING_ATTRIBUTION_RE.test(text)) return false
  if (el.querySelector('em, i')) return true
  const style = (el.getAttribute('style') || '').toLowerCase()
  return /font-style\s*:\s*italic/.test(style)
}

function isBoldStyle(el: HTMLElement): boolean {
  const tag = el.tagName
  if (tag === 'STRONG' || tag === 'B') return true
  const style = (el.getAttribute('style') || '').toLowerCase()
  return /font-weight\s*:\s*(?:bold|[6-9]00)\b/.test(style)
}

function isItalicStyle(el: HTMLElement): boolean {
  const tag = el.tagName
  if (tag === 'EM' || tag === 'I') return true
  const style = (el.getAttribute('style') || '').toLowerCase()
  return /font-style\s*:\s*italic\b/.test(style)
}

function sameRunProps(a: ExtractedRun, b: ExtractedRun): boolean {
  return (
    a.type === b.type &&
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    !!a.sup === !!b.sup &&
    !!a.sub === !!b.sub &&
    (a.href || '') === (b.href || '')
  )
}

function pushRun(out: ExtractedRun[], run: ExtractedRun) {
  if (!run.text) return
  const prev = out[out.length - 1]
  if (prev && sameRunProps(prev, run)) {
    prev.text += run.text
  } else {
    out.push(run)
  }
}

function collectRuns(node: Node, style: RunStyle, out: ExtractedRun[]) {
  if (node.nodeType === 3) {
    const text = (node.nodeValue || '').replace(/\u00a0/g, ' ')
    if (!text) return
    const run: ExtractedRun = {
      type: style.href ? 'link' : 'txt',
      text,
      ...(style.bold ? { bold: true } : {}),
      ...(style.italic ? { italic: true } : {}),
      ...(style.sup ? { sup: true } : {}),
      ...(style.sub ? { sub: true } : {}),
      ...(style.href ? { href: style.href } : {}),
    }
    pushRun(out, run)
    return
  }
  if (node.nodeType !== 1) return
  const el = node as HTMLElement
  const tag = el.tagName
  if (tag === 'SCRIPT' || tag === 'STYLE') return
  if (tag === 'BR') {
    pushRun(out, { type: 'txt', text: '\n' })
    return
  }
  const nextStyle: RunStyle = {
    bold: style.bold || isBoldStyle(el),
    italic: style.italic || isItalicStyle(el),
    sup: style.sup || tag === 'SUP',
    sub: style.sub || tag === 'SUB',
    href: tag === 'A' ? isSafeHttpHref(el.getAttribute('href')) || style.href : style.href,
  }
  for (const child of Array.from(el.childNodes)) {
    collectRuns(child, nextStyle, out)
  }
}

function extractRuns(el: Element): ExtractedRun[] {
  const out: ExtractedRun[] = []
  for (const child of Array.from(el.childNodes)) {
    collectRuns(child, {}, out)
  }
  // 去掉首尾纯空白碎片
  while (out.length && out[0].type === 'txt' && !out[0].text.replace(/\n/g, '').trim()) out.shift()
  while (out.length && out[out.length - 1].type === 'txt' && !out[out.length - 1].text.replace(/\n/g, '').trim()) out.pop()
  return out
}

function imageBlockFromImg(img: HTMLImageElement, blankBefore: boolean): Json | null {
  const src = (img.getAttribute('src') || img.getAttribute('data-src') || '').trim()
  if (!src) return null
  const w = (img.getAttribute('data-w') || img.getAttribute('width') || '').replace(/[^\d]/g, '')
  const h = (img.getAttribute('data-h') || img.getAttribute('height') || '').replace(/[^\d]/g, '')
  const ratio = (img.getAttribute('data-ratio') || '').trim()
  return {
    k: 'img',
    src,
    ...(w ? { dataW: w } : {}),
    ...(h ? { dataH: h } : {}),
    ...(ratio ? { dataRatio: ratio } : {}),
    ...(blankBefore ? { blankBefore: true } : {}),
  }
}

const NESTED_BLOCK_SELECTOR = 'p, h2, h3, h4, figure, table, ul, ol, blockquote'

const bodyOnlyByRoot = new WeakMap<HTMLElement, () => boolean>()

export function bindSiteBodyOnly(root: HTMLElement, read: () => boolean) {
  bodyOnlyByRoot.set(root, read)
  return () => { bodyOnlyByRoot.delete(root) }
}

// 编辑和取块使用同一条边界。只有旧混合稿才把独立的“提示：”当作拖尾。
export function siteFooterBoundaryFor(root: HTMLElement) {
  const hasExplicit = Array.from(root.childNodes).some(
    node => node.nodeType === 8 && node.nodeValue === SITE_FOOTER_START_MARKER,
  )
  return (node: Node, allowTip = true): boolean => {
    if (node.nodeType === 8) return node.nodeValue === SITE_FOOTER_START_MARKER || node.nodeValue === FOOTER_MARKER
    if (node.nodeType !== 1) return false
    const el = node as Element
    if (el.matches('[data-block-id], .ft-footer')) return true
    if (!allowTip || hasExplicit || el.tagName !== 'P' || el.textContent?.trim() !== '提示：') return false
    return !bodyOnlyByRoot.get(root)?.()
  }
}

/**
 * 从 FoodTalks 预览正文容器抽取中立 Block[]（停在页脚边界，跳过自动生成的开头斜体来源段）。
 * 用于用户在 FoodTalks 预览区做过轻编辑或自动转载任务缺少原始 blocks 时的跨渠道切换。
 */
export function extractBlocksFromSiteContent(root: HTMLElement | null | undefined): Json[] {
  if (!root) return []
  const blocks: Json[] = []
  let pendingBlank = false
  let checkedFirstContent = false

  const consumeBlank = () => {
    const value = pendingBlank && blocks.length > 0
    pendingBlank = false
    return value
  }

  const isSiteFooterBoundary = siteFooterBoundaryFor(root)
  const visitElement = (el: HTMLElement) => {
    if (isSpacerElement(el)) {
      pendingBlank = true
      return
    }
    if (!checkedFirstContent) {
      checkedFirstContent = true
      if (isAutoOpeningAttribution(el)) return
    }
    const tag = el.tagName
    if (tag === 'H2' || tag === 'H3' || tag === 'H4') {
      const text = cleanBlockText(el)
      if (!text) return
      blocks.push({ k: 'h', level: Number(tag[1]), text, ...(consumeBlank() ? { blankBefore: true } : {}) })
      return
    }
    if (tag === 'FIGURE') {
      const imgs = Array.from(el.querySelectorAll('img'))
      let usedBlank = false
      for (const img of imgs) {
        const blk = imageBlockFromImg(img, !usedBlank && consumeBlank())
        if (blk) {
          usedBlank = true
          blocks.push(blk)
        }
      }
      const cap = el.querySelector('figcaption')
      const capText = cap ? cleanBlockText(cap) : ''
      if (capText) blocks.push({ k: 'cap', text: capText })
      return
    }
    if (tag === 'IMG') {
      const blk = imageBlockFromImg(el as HTMLImageElement, consumeBlank())
      if (blk) blocks.push(blk)
      return
    }
    if (tag === 'TABLE') {
      const rows: Json[][] = []
      for (const tr of Array.from(el.querySelectorAll('tr'))) {
        const cells: Json[] = []
        for (const cell of Array.from(tr.children).filter(c => c.tagName === 'TH' || c.tagName === 'TD')) {
          const colspan = Number(cell.getAttribute('colspan') || 1)
          const rowspan = Number(cell.getAttribute('rowspan') || 1)
          cells.push({
            runs: extractRuns(cell),
            header: cell.tagName === 'TH' || !!cell.closest('thead'),
            ...(colspan > 1 ? { colspan } : {}),
            ...(rowspan > 1 ? { rowspan } : {}),
          })
        }
        if (cells.length) rows.push(cells)
      }
      if (rows.length) blocks.push({ k: 'table', rows, ...(consumeBlank() ? { blankBefore: true } : {}) })
      return
    }
    if (tag === 'UL' || tag === 'OL') {
      const ordered = tag === 'OL'
      for (const li of Array.from(el.children).filter(c => c.tagName === 'LI')) {
        const runs = extractRuns(li)
        if (runs.length) blocks.push({ k: 'li', ordered, runs, ...(consumeBlank() ? { blankBefore: true } : {}) })
      }
      return
    }
    if (tag === 'BLOCKQUOTE') {
      const innerParas = Array.from(el.querySelectorAll('p'))
      if (innerParas.length) {
        for (const p of innerParas) {
          const runs = extractRuns(p)
          if (runs.length) blocks.push({ k: 'bq', runs, ...(consumeBlank() ? { blankBefore: true } : {}) })
        }
      } else {
        const runs = extractRuns(el)
        if (runs.length) blocks.push({ k: 'bq', runs, ...(consumeBlank() ? { blankBefore: true } : {}) })
      }
      return
    }
    if ((tag === 'DIV' || tag === 'SECTION') && el.querySelector(NESTED_BLOCK_SELECTOR)) {
      for (const child of Array.from(el.childNodes)) {
        if (isSiteFooterBoundary(child)) return
        if (child.nodeType === 1) visitElement(child as HTMLElement)
      }
      return
    }
    const imgs = Array.from(el.querySelectorAll('img'))
    const text = cleanBlockText(el)
    if (imgs.length > 0 && !text) {
      let usedBlank = false
      for (const img of imgs) {
        const blk = imageBlockFromImg(img, !usedBlank && consumeBlank())
        if (blk) {
          usedBlank = true
          blocks.push(blk)
        }
      }
      return
    }
    const runs = extractRuns(el)
    if (runs.length) {
      blocks.push({ k: 'txt', runs, ...(consumeBlank() ? { blankBefore: true } : {}) })
    }
  }

  for (const child of Array.from(root.childNodes)) {
    if (isSiteFooterBoundary(child)) break
    if (child.nodeType === 1) {
      visitElement(child as HTMLElement)
    } else if (child.nodeType === 3) {
      const text = (child.nodeValue || '').replace(/\u00a0/g, ' ').trim()
      if (text) {
        checkedFirstContent = true
        blocks.push({ k: 'txt', runs: [{ type: 'txt', text }], ...(consumeBlank() ? { blankBefore: true } : {}) })
      }
    }
  }
  return blocks
}
