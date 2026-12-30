import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { authFetch, type CurrentUser } from '../lib/auth'
import { postPublishRequest, type PublishProgress } from './publish-progress'
import { BASE } from '../lib/kernel'
import type { Json } from '../lib/kernel-bridge'
import { bindSiteBodyOnly, extractBlocksFromSiteContent } from './channel-handoff'
import { showFoodTalksCopiedToast } from './CopyActions'
import { flushInlineEdit, RECHECK_INLINE_TEXT_EVENT } from './SiteBodyEditor'
import type { CheckCardActions } from './CheckCard'
import type { EditorController, EditorState, ExternalArticleSnapshot } from './controller'
import type { CheckFix, CheckIssue, CheckState } from './kernel'

// FoodTalks 网站编辑器发稿与自动转载审改的状态层：
//   - 无 foodtalks_publish 权限用户：保持 enabled=false，一像素不动；
//   - 手动贴链接（有权限）：补齐封面/分类/来源、AI 元数据预填、AI 校对、原地轻编辑、预检确认直发、8 小时下线；
//   - 自动转载单（?publish_job=<id>）：载入后端定稿、AI 校对+选稿依据、轻编辑与撤销栈、并发锁发布、标不发与 8 小时下线。

export interface CategoryOption {
  key: string
  label: string
  primary_id: number
  ids: number[]
  default_for?: number
}

export interface ReasonOption {
  code: string
  label: string
}

export interface PublishTagOption {
  id: number
  name: string
}

export interface PublishSubmitOutcome {
  kind: 'error' | 'reconciliation'
  message: string
  stage?: string
  jobId?: number
  foodtalksNewsId?: number
}

function isReconciliationStage(stage?: string): boolean {
  return stage === 'reconciliation_required' || stage === 'publicize_reconciliation_required'
}

export const MAX_PUBLISH_TAGS = 3

const PLACEHOLDER_TAGS = new Set(['标签1', '标签2', '标签3'])

/** 与后端 foodtalks.NormalizeSourceName 对齐：去空格/全角空格并小写，用于标签判重与精确匹配。 */
export function normalizePublishTagKey(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

/** 整理发布标签：去空白、跳过占位词、按规范化名去重、最多保留 3 个。 */
export function sanitizePublishTags(tags: readonly string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of tags) {
    const name = String(raw || '').trim()
    if (!name || PLACEHOLDER_TAGS.has(name)) continue
    const key = normalizePublishTagKey(name)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(name)
    if (out.length >= MAX_PUBLISH_TAGS) break
  }
  return out
}

/** 合并服务端强制保留的自动标签（如手动 Mote 稿的 Mote莫特）与用户选择的标签，自动标签置前且计入 3 个上限。 */
export function mergeLockedPublishTags(locked: readonly string[], tags: readonly string[]): string[] {
  return sanitizePublishTags([...locked, ...tags])
}

export const MAX_PUBLISH_COMPANIES = 3

export interface PublishCompanyOption {
  id: number
  name: string
  word: string
  count: number
  primary: boolean
}

/** 规范化公司词/全称用于对比去重，避免显示词与全称相同时重复展示。 */
export function normalizePublishCompanyKey(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

/** 整理后端返回的关联公司候选：过滤无效项、按 id 去重并保持后端主角优先顺序。 */
export function sanitizePublishCompanyOptions(
  options?: readonly PublishCompanyOption[] | null,
): PublishCompanyOption[] {
  if (!Array.isArray(options) || options.length === 0) return []
  const out: PublishCompanyOption[] = []
  const seen = new Set<number>()
  for (const item of options) {
    if (!item || typeof item.id !== 'number' || !Number.isInteger(item.id) || item.id <= 0) continue
    if (seen.has(item.id)) continue
    const name = String(item.name || '').trim()
    const word = String(item.word || '').trim()
    if (!name && !word) continue
    seen.add(item.id)
    out.push({
      id: item.id,
      name: name || word,
      word: word || name,
      count: typeof item.count === 'number' && Number.isFinite(item.count) && item.count > 0 ? Math.floor(item.count) : 0,
      primary: Boolean(item.primary),
    })
  }
  return out
}

/** 整理选中的关联公司 ID：仅保留当前候选中存在的有效 id、去重并限制最多 3 家。 */
export function sanitizePublishCompanyIds(
  ids: readonly number[] | null | undefined,
  options: readonly PublishCompanyOption[],
): number[] {
  if (!Array.isArray(ids) || ids.length === 0 || options.length === 0) return []
  const validIds = new Set(options.map(opt => opt.id))
  const out: number[] = []
  const seen = new Set<number>()
  for (const raw of ids) {
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) continue
    if (!validIds.has(raw) || seen.has(raw)) continue
    seen.add(raw)
    out.push(raw)
    if (out.length >= MAX_PUBLISH_COMPANIES) break
  }
  return out
}

export interface PublisherInfo {
  id: string
  name: string
  avatar_url?: string
  has_real_name: boolean
}

export interface PublishMetaInfo {
  categories: CategoryOption[]
  default_original_category: string
  default_repost_category: string
  reject_reasons: ReasonOption[]
  publisher: PublisherInfo
  target: string
}

export interface ServerArticleCheck {
  status: 'checking' | 'verifying' | 'done' | 'failed' | 'off'
  fixes: { wrong: string; correct: string; evidence: string }[]
  issues: { label: string; level: string; evidence: string; reason: string }[]
  notes: { label: string; level: string; evidence: string; reason: string }[]
  error?: string
}

export interface ReprintJobView {
  job_id: number
  stage: string
  review_version: string
  lifecycle_version: string
  can_edit: boolean
  can_publish: boolean
  can_reject: boolean
  can_unpublish: boolean
  unpublish_window_until?: string
  article_url?: string
  foodtalks_news_id?: number
  published_at?: string
  source_url: string
  title: string
  summary: string
  cover_url: string
  tags: string[]
  author: string
  source_name: string
  source_type: number
  category_key: string
  content_html: string
  blocks?: Json[]
  provenance?: { original: boolean; source?: string } | null
  original_source_url?: string
  original_title?: string
  source_digest?: string
  candidate_images: string[]
  risk_level: string
  risk_headline?: string
  risk_notes?: string
  article_check: ServerArticleCheck
  machine_review?: string
  machine_review_reason?: string
  reprint_review_reason?: string
  has_basis: boolean
  edited_by?: string
  edited_by_name?: string
  edit_fields?: string[]
  reviewed_by?: string
  reviewed_by_name?: string
  reviewed_at?: string
  reject_reason?: string
  reject_note?: string
  error?: string
  publisher: PublisherInfo
}

export interface PrecheckResult {
  can_publish: boolean
  blockers: string[]
  warnings: string[]
  risk_level: string
  risk_incomplete?: boolean
  article_check: ServerArticleCheck
  resolved_tags: string[]
  locked_tags?: string[]
  company_options?: PublishCompanyOption[]
  company_ids?: number[]
  unresolved_proofread: number
  publisher: PublisherInfo
  category_label: string
}

export interface ManualPublishedInfo {
  job_id: number
  stage: string
  foodtalks_news_id: number
  article_url: string
  published_at: string
  unpublish_window_until?: string
  can_unpublish: boolean
  lifecycle_version: string
}

interface ReprintUndo {
  wrong: string
  correct: string
  matched: string
  restore: string
  from: number
  run: number
  at: number
  replacement: string
  evidence: string
  contextOnly?: boolean
  fragments: WeakSet<Node>
  parent: WeakSet<Node>
  inserted: WeakMap<Node, Node>[]
  numberEdges: string
}

type AppliedFixes = Record<number, ReprintUndo>

interface UndoSnapshot {
  html: string
  kind: 'text' | 'delete' | 'proofread'
  fixesBefore?: AppliedFixes
  intactBefore?: ReprintCheckpoint
  inlineBefore?: boolean
  manualUndo?: (
    html: string, finish: (restore: () => void) => void,
    readBlocks?: (snapshot: DocumentFragment, bodyOnly: boolean) => Json[],
  ) => string | boolean | null
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁺': '+', '⁻': '-',
}

const SUBSCRIPT_MAP: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
}

const REJECT_NOTE_MAX_RUNES = 300
const REJECT_NOTE_GENERIC = new Set(['', '不发', '不合适', '不适合', '不适合发', '其他', '事实错误', '内容重复', '重复'])
const DEFAULT_REJECT_REASON_LABELS: Record<string, string> = {
  fact_error: '事实错误',
  unsuitable: '不适合发',
  duplicate: '内容重复',
  other: '其他',
}

function formatLocalTimeShort(raw?: string): string {
  if (!raw) return ''
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 格式化已标不发终态提示：清晰写明操作人、时间、原因分类与具体理由。 */
export function formatReprintRejectedNote(
  reprint: Pick<ReprintJobView, 'reviewed_by_name' | 'reviewed_at' | 'reject_reason' | 'reject_note'>,
  reasons?: ReasonOption[],
): string {
  const actor = (reprint.reviewed_by_name || '').trim()
  const time = formatLocalTimeShort(reprint.reviewed_at)
  const reasonCode = (reprint.reject_reason || '').trim()
  const reasonLabel =
    reasons?.find(r => r.code === reasonCode)?.label || DEFAULT_REJECT_REASON_LABELS[reasonCode] || ''
  const head = actor
    ? time
      ? `${actor}于 ${time} 标为不发`
      : `${actor}已标为不发`
    : time
      ? `已于 ${time} 标为不发`
      : '这篇稿件已标记不发'
  const withReason = reasonLabel ? `${head}（${reasonLabel}）` : head
  const note = (reprint.reject_note || '').trim()
  return note ? `${withReason}：${note}` : withReason
}

/** 与后端 reviewRefusal.validNote 对齐：需写明具体不发原因，最多 300 字且非敷衍词。 */
export function isValidRejectNote(raw: string): boolean {
  const cleaned = raw.trim().replace(/\s+/g, ' ')
  if (!cleaned || /[\u0000-\u001f\u007f]/.test(cleaned)) return false
  if (Array.from(cleaned).length > REJECT_NOTE_MAX_RUNES) return false
  const words = cleaned.replace(/[^\p{L}\p{N}]+/gu, '')
  return !REJECT_NOTE_GENERIC.has(words)
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 把改法里的 Unicode 上下标（如 10⁷CFU/g）转成标准 HTML <sup>/<sub>，其余按纯文本转义。 */
export function replacementToHtml(raw: string): string {
  let out = ''
  let i = 0
  while (i < raw.length) {
    if (SUPERSCRIPT_MAP[raw[i]]) {
      let run = ''
      while (i < raw.length && SUPERSCRIPT_MAP[raw[i]]) {
        run += SUPERSCRIPT_MAP[raw[i]]
        i++
      }
      out += `<sup>${escapeHtml(run)}</sup>`
      continue
    }
    if (SUBSCRIPT_MAP[raw[i]]) {
      let run = ''
      while (i < raw.length && SUBSCRIPT_MAP[raw[i]]) {
        run += SUBSCRIPT_MAP[raw[i]]
        i++
      }
      out += `<sub>${escapeHtml(run)}</sub>`
      continue
    }
    out += escapeHtml(raw[i])
    i++
  }
  return out
}

const FOOTER_MARKER = 'fbif-preview-footer'
const SITE_FOOTER_START_MARKER = 'fbif-site-footer-start'

function stripInternalSiteFooterMarker(html: string): string {
  return html.replace(/<!--fbif-site-footer-start-->/g, '')
}

function isTemplateFooterImageUrl(raw: string): boolean {
  const s = raw.trim().toLowerCase()
  return /(?:^|\/)assets\//.test(s) || s.includes('static.foodtalks.cn/')
}

function isSiteTipHeading(el: HTMLElement): boolean {
  return el.tagName === 'P' && (el.textContent || '').trim() === '提示：'
}

function collectBodyImages(contentEl: HTMLElement | null, extras: string[] = []): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const add = (raw?: string | null) => {
    const u = String(raw || '').trim()
    if (!u || u.startsWith('data:') || isTemplateFooterImageUrl(u) || seen.has(u)) return
    seen.add(u)
    out.push(u)
  }
  extras.forEach(add)
  if (contentEl) {
    const hasExplicitMarker = Array.from(contentEl.childNodes).some(
      child => child.nodeType === 8 && child.nodeValue === SITE_FOOTER_START_MARKER,
    )
    for (const child of Array.from(contentEl.childNodes)) {
      // 遇到排版内核写入的页脚分隔注释（优先精确网站拖尾注释，无注释时回退「提示：」声明）即停，绝不把页脚二维码/名片/Logo 收进正文候选封面（红线 20/26）。
      if (child.nodeType === 8 && (child.nodeValue === SITE_FOOTER_START_MARKER || child.nodeValue === FOOTER_MARKER)) break
      if (child.nodeType !== 1) continue
      const el = child as HTMLElement
      if (!hasExplicitMarker && isSiteTipHeading(el)) break
      if (el.matches('[data-block-id], .ft-footer')) continue
      if (el.tagName === 'IMG') {
        add(el.getAttribute('src'))
      } else {
        el.querySelectorAll('img').forEach(img => {
          if (img.closest('[data-block-id], .ft-footer')) return
          add(img.getAttribute('src'))
        })
      }
    }
  }
  return out
}

function scrollAndFlashText(contentEl: HTMLElement | null, titleEl: HTMLElement | null, needle: string, fallback: string) {
  const targets = [needle, fallback].map(s => s.trim()).filter(Boolean)
  if (!targets.length) return
  const roots: HTMLElement[] = []
  if (titleEl) roots.push(titleEl)
  if (contentEl) roots.push(contentEl)

  for (const query of targets) {
    for (const root of roots) {
      const blocks = root === titleEl ? [root] : Array.from(root.querySelectorAll<HTMLElement>('p, h2, h3, h4, li, figcaption, td, th'))
      for (const el of blocks) {
        const text = (el.textContent || '').replace(/\s+/g, ' ')
        if (text.includes(query) || text.replace(/\s+/g, '').includes(query.replace(/\s+/g, ''))) {
          flashReprintBlock(el)
          return
        }
      }
    }
  }
}

function flashReprintBlock(el: HTMLElement) {
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  clearSiteFlash(el)
  void el.offsetWidth
  // 区分无 class 与空 class，保留原有空白。
  const classes = el.getAttribute('class')
  if (classes === null) el.classList.add('ed-site-flash')
  else el.setAttribute('class', classes + ' ed-site-flash')
  window.setTimeout(() => clearSiteFlash(el), 1800)
}

function replaceTextInContent(
  contentEl: Node,
  wrong: string,
  correct: string,
  done: AppliedFixes = {},
  evidence = '',
  sourceBeforeEdit?: ReprintSource | null,
  locate?: EditorController['locateTextFix'],
): ReprintUndo | false {
  if (!wrong) return false
  const hit = locateReprintEdit(contentEl, wrong, correct, evidence, done, sourceBeforeEdit, locate)
  if (!hit) return false
  return applyReprintHit(hit, wrong, correct, done, evidence, sourceBeforeEdit?.words)
}

function clearSiteFlash(el: Element) {
  const classes = el.getAttribute('class')
  if (classes === 'ed-site-flash') el.removeAttribute('class')
  else if (classes?.endsWith(' ed-site-flash')) el.setAttribute('class', classes.slice(0, -' ed-site-flash'.length))
  else if (classes && /(?:^|\s)ed-site-flash(?:\s|$)/.test(classes)) el.classList.remove('ed-site-flash')
}

const reprintNumberPattern = /[0-9０-９]+(?:[.．][0-9０-９]+|[,，][0-9０-９]{3}(?![0-9０-９]))*/g
// 每个位置都归属于一笔完整的数值。删去 150 的末位后，1 和 5 的位置没变，金额却已改变。
function reprintAmounts(text: string) {
  const amounts = new Map<number, RegExpExecArray>()
  for (const number of text.matchAll(reprintNumberPattern)) {
    for (let i = 0; i < number[0].length; i++) amounts.set(number.index + i, number)
  }
  return amounts
}

function sameReprintAmount(
  before: ReturnType<typeof reprintAmounts>, from: number,
  after: ReturnType<typeof reprintAmounts>, to: number,
) {
  const a = before.get(from), b = after.get(to)
  return a && b && a[0] === b[0] && from - a.index === to - b.index
}

function hasReprintPoint(number: RegExpExecArray, points: Set<number>) {
  for (let i = 0; i < number[0].length; i++) if (points.has(number.index + i)) return true
  return false
}

// 核对同一数值落在目标两端之外的部分。链接、上下标等行内标签不会隔开数字。
function reprintNumberEdges(text: string, start: number, length: number, edit?: ReprintMatch) {
  const end = start + length
  let left = '', right = ''
  for (const match of text.matchAll(reprintNumberPattern)) {
    const from = match.index, to = from + match[0].length
    if (from >= end) break
    if (to <= start) continue
    // 共用的数字若不在本次实际修改范围内，另一项合法校对仍应能单独撤销。
    if (edit && !changesReprintNumber(text, edit)(match)) continue
    if (from < start) left = text.slice(from, start)
    if (to > end) right = text.slice(end, to)
  }
  return left + '|' + right
}

// 只在当前节点上跟踪实际写入的文字，历史不持有正文。句首补字后再拆开节点，
// 原节点即使恢复了相同的字面值，原字也可能已移至别处。
const reprintSpans = new WeakMap<Node, { span: Range; digits: { index: number; span: Range }[] }>()
function reprintRange(node: Node, start: number, end: number) {
  const span = node.ownerDocument?.createRange?.()
  if (typeof span?.setStart !== 'function' || typeof span.setEnd !== 'function') return null
  span.setStart(node, start)
  span.setEnd(node, end)
  return span
}

function trackReprintText(node: Node) {
  if (node.nodeType !== 3 || !node.nodeValue) return
  const span = reprintRange(node, 1, node.nodeValue.length)
  if (!span) return
  const digits = []
  for (let index = 1; index < node.nodeValue.length - 1; index++) {
    if (!/[0-9０-９]/.test(node.nodeValue[index])) continue
    const point = reprintRange(node, index + 1, index + 1)
    if (point) digits.push({ index, span: point })
  }
  reprintSpans.set(node, { span, digits })
}

function intactReprintText(node: Node, expected: Node, allowSuffix = false) {
  const tracked = reprintSpans.get(node)
  if (!node.isEqualNode(expected) && !(allowSuffix && tracked && expected.nodeValue &&
      /[0-9０-９]/.test(expected.nodeValue) && node.nodeValue?.startsWith(expected.nodeValue))) return false
  if (!tracked) return true
  const { span, digits } = tracked
  return span.startContainer === node && span.startOffset === 1 &&
    span.endContainer === node && span.endOffset === expected.nodeValue?.length &&
    digits.every(m => m.span.startContainer === node && m.span.startOffset === m.index + 1)
}

function insertedNumberEdges(nodes: Node[], restore: string, original = nodes) {
  const first = nodes[0]
  const text = original.map(n => n.textContent).join('')
  if (!/[0-9０-９]/.test(text + restore)) return ''
  const block = first.parentElement?.closest('p,h1,h2,h3,h4,h5,h6,li,td,th,figcaption,blockquote,section,div') ?? first.parentNode!
  const walk = document.createTreeWalker(block)
  let value = '', start = 0
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n === first) start = value.length
    if (n.nodeName === 'BR') value += '\n'
    else if (n.nodeType !== 8) value += n.nodeValue ?? ''
  }
  return reprintEditEdges(value, start, text, restore)
}

// 改正或单撤都可能在邻近的价格前后补入数字。必须同时核对改动前、后的完整价格。
function reprintEditEdges(value: string, start: number, matched: string, correct: string) {
  const changed = value.slice(0, start) + correct + value.slice(start + matched.length)
  return reprintNumberEdges(value, start, matched.length, { start, matched, correct }) +
    ':' + reprintNumberEdges(changed, start, correct.length, { start, matched: correct, correct: matched })
}

function changesRetypedPrice(source: ReprintSource, edit: ReprintMatch) {
  if (!source.lost.size) return false
  const changes = changesReprintNumber(source.visible, edit)
  for (const number of source.visible.matchAll(reprintNumberPattern)) {
    if (changes(number) && hasReprintPoint(number, source.lost)) return true
  }
  return false
}

function applyReprintHit(
  hit: NonNullable<ReturnType<typeof locateReprintEdit>>,
  wrong: string, correct: string, done: AppliedFixes, evidence: string, words?: ReprintSource['words'],
): ReprintUndo | false {
  const { node, index, restore, replacement } = hit
  const parent = node.parentNode
  if (!parent) return false
  const val = node.nodeValue || ''
  const before = val.slice(0, index)
  const after = val.slice(index + restore.length)
  const frag = document.createDocumentFragment()
  // 同一段原文可能被连续拆分。只登记未改动的片段，校对结果与删除占位都不加入。
  const source = node
  const fragments = Object.values(done).find(item => item.fragments.has(source))?.fragments ?? new WeakSet<Node>()
  const appendFragment = (value: string) => {
    const text = frag.appendChild(document.createTextNode(value))
    fragments.add(text)
    words?.set(text, null)
  }
  if (before) appendFragment(before)
  const holder = document.createElement('span')
  holder.innerHTML = replacementToHtml(replacement)
  const inserted = Array.from(holder.childNodes)
  // 空替换也保留可定位的文本节点，不向稿件 HTML 写入定位标记。
  if (!inserted.length) inserted.push(document.createTextNode(''))
  for (const child of inserted) frag.appendChild(child)
  if (after) appendFragment(after)
  parent.replaceChild(frag, node)
  for (const child of inserted) trackReprintText(child)
  return {
    wrong,
    correct,
    matched: hit.matched, restore, replacement, evidence,
    from: hit.from, run: hit.run, at: hit.at,
    fragments,
    numberEdges: insertedNumberEdges(inserted, restore),
    parent: new WeakSet<Node>([parent]),
    inserted: inserted.map(child => new WeakMap<Node, Node>([[child, child.cloneNode(true)]])),
  }
}

// 在整篇可见文字中查重，跨行和跨标签的候选也算。只允许写回同一行的连续原文。
function uniqueReprintMatch<T extends { text: string; offset: number }>(
  parts: T[], visible: string, phrase: string, locate: EditorController['locateTextFix'],
) {
  // 定位器会拒绝跨 LF 的命中。换行符逐个替换为空格，保留原文偏移（CRLF 占两位）。
  const searchable = visible.replace(/[\r\n\u2028\u2029]/g, ' ')
  const spot = locate(searchable, phrase)
  if (!spot || locate(searchable.slice(spot.start + 1), phrase)) return null
  const { start, end } = spot
  if (/[\r\n\u2028\u2029]/.test(visible.slice(start, end))) return null
  const part = parts.find(p => p.offset <= start && p.offset + p.text.length >= end)
  return part ? { part, start: start - part.offset, end: end - part.offset } : null
}

type ReprintMatch = { start: number; matched: string; correct: string }

// 仅用于已定位区间的复核，保留空白以外的符号。
function compactReprintText(text: string) {
  return text.replace(/\s/g, '').normalize('NFKC').toLowerCase()
}

// 只折叠全角数字和小数点，保留原文偏移。去掉命中词两端未变的部分，找出实际改动区间。
function changesReprintNumber(text: string, { start, matched, correct }: ReprintMatch) {
  const fold = (s: string) => s.replace(/[０-９．]/g, c => c.normalize('NFKC'))
  const before = fold(matched), after = fold(correct)
  if (before === after) return () => false
  let prefix = 0, beforeEnd = before.length, afterEnd = after.length
  while (prefix < beforeEnd && before[prefix] === after[prefix]) prefix++
  while (beforeEnd > prefix && afterEnd > prefix && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd--
    afterEnd--
  }

  const from = start + prefix, to = start + beforeEnd
  // 补入的数字可以带空格，原有空白仍分隔数值。删掉分隔符时也要看是否接上了数字或小数。
  const added = after.slice(prefix, afterEnd).replace(/\s/g, '')
  const left = text.slice(Math.max(0, from - 2), from) + added
  const right = added + text.slice(to, to + 2)
  return (value: RegExpExecArray) => {
    const begin = value.index, end = begin + value[0].length
    if (to === begin) return /[\d０-９][.．]?$/.test(left)
    if (from === end) return /^[.．]?[\d０-９]/.test(right)
    return from < end && to > begin
  }
}

function canShareReprintEdge(
  left: ReprintMatch, right: ReprintMatch, locate?: EditorController['locateTextFix'],
) {
  const overlap = left.start + left.matched.length - right.start
  if (overlap > right.matched.length) return false
  const shared = right.matched.slice(0, Math.max(0, overlap))
  if (!left.correct.endsWith(shared) || !right.correct.startsWith(shared)) return false

  const beforeLeft = compactReprintText(left.matched)
  const afterLeft = compactReprintText(left.correct)
  const beforeRight = compactReprintText(right.matched)
  const afterRight = compactReprintText(right.correct)
  const bothGrow = afterLeft.length > beforeLeft.length && afterRight.length > beforeRight.length
  if (bothGrow) {
    // 两侧分别求最远可保留的前后缀，覆盖重复字的所有等价插入点。
    // 前后缀相接或交叠时，两个改法可能在同一位置补字，包括原词相邻的情形。
    let head = 0, tail = 0
    while (head < beforeLeft.length && beforeLeft[head] === afterLeft[head]) head++
    while (tail < beforeRight.length &&
        beforeRight[beforeRight.length - 1 - tail] === afterRight[afterRight.length - 1 - tail]) tail++
    const length = beforeLeft.length + beforeRight.length - compactReprintText(shared).length
    if (head + tail >= length) return false
  }
  if (!shared) return true
  if (!locate) return false
  const unique = (text: string) => {
    const spot = locate(text, shared)
    return !!spot && !locate(text.slice(spot.start + 1), shared)
  }
  // 两项都在加字时，任一侧都不能借到新补的重复字。其余保留原有共用词尾规则。
  const retained = (item: ReprintMatch) => unique(item.matched) && unique(item.correct)
  return bothGrow ? retained(left) && retained(right) : retained(left) || retained(right)
}

type ReprintOrigin = {
  text: string; offset: number; slot: number; index: number; slotCount: number
  before?: WeakSet<Node>; after?: WeakSet<Node>
  points?: number[]
}
type ReprintRun = ReturnType<typeof collectReprintRuns>['runs'][number]
interface ReprintSource {
  html: string
  visible: string
  origins: ReprintOrigin[]
  amounts: ReturnType<typeof reprintAmounts>
  points: Set<number>
  lost: Set<number>
  // null 是校对拆分或单撤合并产生的待绑定节点。未登记的节点不能按偏移认领原词。
  words: WeakMap<Node, { point: number; index: number; span: Range | null; original: string }[] | null>
  parents: WeakMap<Node, ReprintOrigin[]>
  blocks: WeakMap<Node, {
    tag: string; container: WeakSet<Node>; slots: ReprintOrigin[]; size: number; order: WeakMap<Node, number>
  }>
}

function bindReprintParent(parents: ReprintSource['parents'], run: ReprintRun, origin: ReprintOrigin) {
  const slots = parents.get(run.parent) ?? []
  slots[origin.slot] = origin
  parents.set(run.parent, slots)
  if (run.before) origin.before?.add(run.before)
  if (run.after) origin.after?.add(run.after)
}

// 删掉脚注后再加上标，另一处同文也会占用原片段的序号。核对原分隔节点，
// 只有整段迁移或经快照验证的重建才能沿用绑定。失联的片段不写回历史。
function boundReprintOrigin(source: ReprintSource, run: ReprintRun) {
  const origin = source.parents.get(run.parent)?.[run.slot]
  if (origin?.before && (!run.before || !origin.before.has(run.before))) return
  if (origin?.after && (!run.after || !origin.after.has(run.after))) return
  return origin
}

// 先核对整组插入节点，再推进遍历位置。一项失效不能吞掉后面的有效片段。
function readReprintGroup(first: ChildNode, edit: ReprintUndo) {
  if (!first.parentNode || !edit.parent.has(first.parentNode)) return null
  let last = first
  let changed = false
  let text = ''
  for (let i = 0; i < edit.inserted.length; i++) {
    if (i > 0) {
      if (!last.nextSibling) return null
      last = last.nextSibling
    }
    const original = edit.inserted[i].get(last)
    if (!original) return null
    if (!intactReprintText(last, original)) changed = true
    text += last.textContent || ''
  }
  // 仍是同一组节点，但有人手改过。保留实际文字参与查重，整组不允许写入。
  return { last, changed, text: changed ? text : edit.restore }
}

// 在原句中定位。已完成校对只提供上下文，刚生成的文字不能成为下一条建议的证据。
function collectReprintRuns(root: Node, done: AppliedFixes) {
  type Span = { node: Node; start: number; end: number; locked: ReprintUndo | undefined; changed: boolean }
  type Run = {
    text: string; offset: number; spans: Span[]; parent: Node; slot: number
    before: Node | null; after: Node | null
  }
  const runs: Run[] = []
  const slotCounts = new WeakMap<Node, number>()
  let visible = ''
  const pending = new Set(Object.values(done))
  function visit(parent: Node) {
    let run: Run | undefined
    let slot = 0
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      const first = node
      const candidate = Array.from(pending).find(item => item.inserted[0].has(first))
      // 即使旧校对只供定位，手动重输过的数字也不能再认作原有价格。
      const group = candidate && readReprintGroup(first, candidate)
      const edit = group ? candidate : undefined
      if (edit && group) {
        pending.delete(edit)
        node = group.last
      } else if (node.nodeValue === null || node.nodeType === 8) {
        run = undefined
        // 与文字引擎一样按段落和换行分隔，行内标签两侧的文字仍一起参与唯一性检查。
        const block = /^(?:P|DIV|SECTION|H[1-6]|LI|TR|BLOCKQUOTE|FIGCAPTION|BR)$/.test(node.nodeName)
        if (block) visible += '\n'
        visit(node)
        if (block) visible += '\n'
        continue
      }
      if (!run) {
        run = { text: '', offset: visible.length, spans: [], parent, slot: slot++, before: first.previousSibling, after: null }
        runs.push(run)
      }
      // 一次校对插入的上下标等节点属于同一组，分界在整组之后。
      run.after = node.nextSibling
      const start = run.text.length
      const text = group?.text ?? node.nodeValue ?? ''
      run.text += text
      visible += text
      run.spans.push({ node: first, start, end: run.text.length, locked: edit, changed: group?.changed ?? false })
    }
    if (slot) slotCounts.set(parent, slot)
  }
  visit(root)
  return { runs, visible, pending, slotCounts }
}

// 首次载入时就跟踪候选原词。相同的最终文字可能来自末尾追加，也可能是句首
// 插入同文后改掉了原词。原词首字后和末字后的端点可以区分这两条输入路径。
function watchReprintWords(
  root: Node | null, source: ReprintSource | null, done: AppliedFixes,
  fixes?: ServerArticleCheck['fixes'], locate?: EditorController['locateTextFix'],
) {
  if (!root || !source || !fixes?.length) return
  const { visible, points } = source
  // 整词建议也要跟踪内部数字。删掉金额再重输同文时，词首、词尾仍可能原封未动。
  const mark = (start: number, end: number) => {
    points.add(start)
    points.add(end - 1)
    for (let i = start + 1; i < end - 1; i++) if (/[0-9０-９]/.test(visible[i])) points.add(i)
  }
  for (const { wrong, evidence } of fixes) {
    if (!wrong) continue
    if (evidence) {
      // 带证据的命中还可能有全半角和空格差异，沿用内核的原文坐标。
      if (!locate) continue
      const phrase = locate(evidence, wrong) ? evidence : wrong
      const hit = uniqueReprintMatch(source.origins, visible, phrase, locate)
      if (!hit) continue
      const spot = locate(hit.part.text.slice(hit.start, hit.end), wrong)
      if (!spot) continue
      mark(hit.part.offset + hit.start + spot.start, hit.part.offset + hit.start + spot.end)
    } else {
      for (let at = visible.indexOf(wrong); at >= 0; at = visible.indexOf(wrong, at + 1)) {
        mark(at, at + wrong.length)
      }
    }
  }
  // 也跟踪紧邻校对位置的金额。跨行内标签的数字可能在改正或撤回后连成一个数。
  for (const number of visible.matchAll(reprintNumberPattern)) {
    const start = number.index, end = start + number[0].length
    // 小数点和千位分隔符也能把两侧拼成一个价格。
    if (!points.has(start - 1) && !points.has(end) &&
        !(/[.．,，]/.test(visible[start - 1]) && points.has(start - 2)) &&
        !(/[.．,，]/.test(visible[end]) && points.has(end + 1)) &&
        !hasReprintPoint(number, points)) continue
    for (let i = 0; i < number[0].length; i++) points.add(number.index + i)
  }
  for (const origin of source.origins) {
    origin.points = []
    for (let i = 0; i < origin.text.length; i++) {
      if (points.has(origin.offset + i)) origin.points.push(origin.offset + i)
    }
  }
  for (const run of collectReprintRuns(root, done).runs) syncReprintWords(source, run, true)
}

function syncReprintWords(source: ReprintSource, run: ReprintRun, replay = false) {
  const origin = boundReprintOrigin(source, run)
  if (!origin?.points?.length) return
  // 已删除的原节点不会再被遍历。只保留仍由原节点或校对记录覆盖的端点。
  const missing = new Set(origin.points)
  let base = origin.offset
  for (const { node, locked } of run.spans) {
    if (locked) {
      for (let i = 0; i < locked.restore.length; i++) missing.delete(base + i)
      base += locked.restore.length
      continue
    }
    const value = node.nodeValue ?? ''
    const saved = source.words.get(node)
    if (saved) {
      for (const { point, index, span, original } of saved) {
        // 整段调序会把 Range 留在原容器。只为原节点、原文和原偏移都没变的字恢复端点。
        // 同一节点内发生过输入时仍要核对活动端点，不能只看最终字面。
        if (span && span.startContainer !== run.parent && span.startContainer.contains(run.parent) &&
            value === original && base + index === point) {
          span.setStart(node, index + 1)
          span.setEnd(node, index + 1)
        }
        const valid = span ? span.startContainer === node && span.startOffset === index + 1 : value === original
        if (valid && base + index === point) missing.delete(point)
        else source.lost.add(point)
      }
    } else if (replay || saved === null) {
      const marks = []
      for (const point of missing) {
        const index = point - base
        if (index < 0 || index >= value.length || source.lost.has(point)) continue
        const span = reprintRange(node, index + 1, index + 1)
        marks.push({ point, index, span, original: value })
        missing.delete(point)
      }
      source.words.set(node, marks)
    }
    base += value.length
  }
  for (const point of missing) source.lost.add(point)
}

// 只保留原句和弱键，不让撤销历史持有旧正文树。
function bindReprintSource(root: Node | null, html = (root as HTMLElement | null)?.innerHTML): ReprintSource | null {
  if (!root || html === undefined) return null
  const original = collectReprintRuns(root, {})
  const parents = new WeakMap<Node, ReprintOrigin[]>()
  const origins = original.runs.map((run, index) => {
    const { text, offset, parent, slot, before, after } = run
    const slotCount = original.slotCounts.get(parent)!
    const mixed = slotCount > 1 || parent !== root
    const origin = {
      text, offset, slot, index, slotCount,
      before: mixed && before ? new WeakSet<Node>() : undefined,
      after: mixed && after ? new WeakSet<Node>() : undefined,
    }
    bindReprintParent(parents, run, origin)
    return origin
  })
  const source: ReprintSource = {
    html, visible: original.visible, amounts: reprintAmounts(original.visible), origins, parents, blocks: new WeakMap(),
    points: new Set(), lost: new Set(), words: new WeakMap(),
  }
  bindReprintBlocks(root, source, {})
  return source
}

// innerHTML 会合并相邻文本。只记下仍能核对的片段边界与序号，不持有旧 DOM。
interface ReprintCheckpoint {
  indices: number[]
  lost: number[]
  groups: { parent: number; sizes: number[]; edits: [number, number][] }[]
}

// 同文输入可能发生在第一条整页历史之前。此时即使快照等于原稿，失效点也不能重新绑定。
function hasLostReprintOrigin(checkpoint?: ReprintCheckpoint) {
  return checkpoint && (checkpoint.lost.length > 0 || checkpoint.indices.includes(-1))
}

function reprintParents(root: Node) {
  const parents = [root]
  const walk = document.createTreeWalker(root)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue === null) parents.push(n)
  return parents
}

// 切换正文和标题会更换父标签、增删空行，但会按原顺序移动整段子节点。
// 仅将同一容器里整组原节点的绑定迁给新标签。相同文字、克隆或局部搬移都不能证明来源。
function bindReprintBlocks(root: Node, source: ReprintSource, done: AppliedFixes) {
  const blocks: ReprintSource['blocks'] = new WeakMap()
  let next = done
  for (const parent of reprintParents(root)) {
    const first = parent.firstChild
    if (!first || !parent.parentNode || !/^(?:P|H[2-4])$/.test(parent.nodeName)) continue
    const children = Array.from(parent.childNodes)
    let slots = source.parents.get(parent)
    const prev = source.blocks.get(first)
    const same = prev && prev.container.has(parent.parentNode) && prev.size === children.length &&
      children.every((node, i) => prev.order.get(node) === i)
    if (same && prev.tag === parent.nodeName && prev.slots === slots) {
      blocks.set(first, prev)
      continue
    }
    if (!slots) {
      if (!same || prev.tag === parent.nodeName) continue
      slots = prev.slots
      source.parents.set(parent, slots)
      // 整段移动会重置 Range。格式条捕获阶段已在原段核对过失效位置。
      const walk = document.createTreeWalker(parent, NodeFilter.SHOW_TEXT)
      for (let text = walk.nextNode(); text; text = walk.nextNode()) {
        if (reprintSpans.has(text)) trackReprintText(text)
        for (const mark of source.words.get(text) ?? []) {
          if (mark.index < (text.nodeValue?.length ?? 0)) mark.span = reprintRange(text, mark.index + 1, mark.index + 1)
        }
      }
      // 校对片段仍是原句上下文，不能借换标签恢复旧单撤权限或改写历史表。
      for (const [key, edit] of Object.entries(done)) {
        if (!slots.some(origin => origin.index === edit.run) || !children.some(n => edit.inserted[0].has(n))) continue
        if (next === done) next = { ...done }
        next[Number(key)] = { ...edit, contextOnly: true, parent: new WeakSet<Node>([parent]) }
      }
    }
    blocks.set(first, {
      tag: parent.nodeName, container: new WeakSet<Node>([parent.parentNode]), slots,
      size: children.length, order: new WeakMap<Node, number>(children.map((node, i) => [node, i])),
    })
  }
  source.blocks = blocks
  if (source.points.size) {
    for (const run of collectReprintRuns(root, next).runs) syncReprintWords(source, run)
  }
  return next
}

function captureReprintRuns(
  root: HTMLElement, source: ReprintSource, done: AppliedFixes, removed: boolean,
): ReprintCheckpoint {
  const { runs, visible, pending } = collectReprintRuns(root, done)
  const keys = new Map(Object.entries(done).map(([key, edit]) => [edit, Number(key)]))
  const groups: ReprintCheckpoint['groups'] = []
  const locked = new Map<Node, number>()
  // 整块删除可能重建剩余节点。仅在整个剩余正文逐字等于原稿尾部时从尾部对齐。
  const suffix = removed && !keys.size && source.html.endsWith(root.innerHTML) && source.visible.endsWith(visible)
  const indices = runs.map((run, i) => {
    let origin = boundReprintOrigin(source, run)
    if (!origin && suffix) {
      const part = source.origins[source.origins.length - runs.length + i]
      if (part && part.text === run.text && part.slot === run.slot) {
        bindReprintParent(source.parents, run, part)
        origin = part
      }
    }
    for (const span of run.spans) {
      if (!span.locked) continue
      locked.set(span.node, keys.get(span.locked)!)
      if (span.changed) {
        // 只有单节点的纯续写可以保留单撤。上下标等多节点改动不能只看首节点。
        const { inserted } = span.locked
        const expected = inserted.length === 1 ? inserted[0].get(span.node) : undefined
        if (!expected || !intactReprintText(span.node, expected, true)) pending.add(span.locked)
      }
    }
    return origin?.index ?? -1
  })
  // 同文重输也可能发生在已改正的文字上。丢失或被改写的校对项按原文坐标
  // 登记，整页历史只保存数字，不能靠回放得到的相同字面值恢复其单撤权限。
  for (const edit of pending) source.lost.add(source.origins[edit.run].offset + edit.at)
  if (locked.size) {
    reprintParents(root).forEach((parent, index) => {
      const edits: [number, number][] = []
      const sizes = Array.from(parent.childNodes, (node, i) => {
        const key = locked.get(node)
        if (key !== undefined) edits.push([i, key])
        return node.nodeValue === null || node.nodeType === 8 ? -1 : node.nodeValue.length
      })
      if (edits.length) groups.push({ parent: index, sizes, edits })
    })
  }
  return { indices, groups, lost: [...source.lost] }
}

// 恢复文本边界，不移动段落或媒体。-1 表示元素或注释，0 是删除型校对的空节点。
function restoreReprintBoundaries(parent: Node, sizes: number[]) {
  let node = parent.firstChild
  for (const size of sizes) {
    if (size === 0) {
      parent.insertBefore(document.createTextNode(''), node)
      continue
    }
    if (!node) return false
    if (size < 0) {
      if (node.nodeValue !== null && node.nodeType !== 8) return false
    } else {
      const text = node.nodeValue
      if (!text || node.nodeType === 8 || text.length < size) return false
      if (text.length > size) {
        const parts = document.createDocumentFragment()
        parts.appendChild(document.createTextNode(text.slice(0, size)))
        const tail = parts.appendChild(document.createTextNode(text.slice(size)))
        parent.replaceChild(parts, node)
        node = tail
        continue
      }
    }
    node = node.nextSibling
  }
  return !node
}

// 整页和快照一致后，按记录的位置复核内容。重建的片段仅供定位，不能据此单撤。
function rebindIntactReprintRuns(root: Node, source: ReprintSource, checkpoint: ReprintCheckpoint, done: AppliedFixes) {
  const { indices, groups } = checkpoint
  const parents = new WeakMap<Node, ReprintOrigin[]>()
  const elements = groups.length ? reprintParents(root) : []
  for (const group of groups) {
    const parent = elements[group.parent]
    if (!parent || !restoreReprintBoundaries(parent, group.sizes)) continue
    for (const [i, key] of group.edits) {
      const edit = done[key]
      if (!edit) continue
      const holder = document.createElement('span')
      holder.innerHTML = replacementToHtml(edit.replacement)
      const expected = Array.from(holder.childNodes)
      if (!expected.length) expected.push(document.createTextNode(''))
      const nodes = Array.from(parent.childNodes).slice(i, i + expected.length)
      // 这里只恢复对应关系。读取时仍逐节点核对，原本已手改的组继续隔离。
      if (nodes.length !== expected.length) continue
      // 混有手改时整撤会重建节点，也要从此处重新跟踪后续输入。
      for (const node of nodes) trackReprintText(node)
      done[key] = {
        ...edit, contextOnly: true, parent: new WeakSet<Node>([parent]),
        inserted: nodes.map((node, j) => new WeakMap<Node, Node>([[node, expected[j]]])),
      }
    }
  }
  const { runs } = collectReprintRuns(root, done)
  if (runs.length === indices.length) {
    runs.forEach((run, i) => {
      const origin = source.origins[indices[i]]
      if (origin && run.slot === origin.slot) bindReprintParent(parents, run, origin)
    })
  }
  const restored = { ...source, parents, lost: new Set(checkpoint.lost) }
  for (const run of runs) syncReprintWords(restored, run, true)
  return restored
}

// 增删等长条目后，开头几处同词可能仍在原偏移。逐一核对所有起点，含重叠命中。
function sameReprintOffsets(before: string, after: string, word: string) {
  if (before === after) return true
  let from = 0
  while (true) {
    const at = before.indexOf(word, from)
    if (at !== after.indexOf(word, from)) return false
    if (at < 0) return true
    from = at + 1
  }
}

// 缺少原句证据时，按原稿顺序选定第一处尚未校对的原词。
// 目标失联、手改或无法核对时立即停下，不能顺延到当前正文里的下一处同词。
function literalReprintMatch(source: ReprintSource, { runs, slotCounts }: ReturnType<typeof collectReprintRuns>, wrong: string) {
  const bound = new Map<ReprintOrigin, (typeof runs)[number] | null>()
  for (const run of runs) {
    const origin = boundReprintOrigin(source, run)
    if (origin) bound.set(origin, bound.has(origin) ? null : run)
  }
  for (const origin of source.origins) {
    let at = origin.text.indexOf(wrong)
    if (at < 0) continue
    const run = bound.get(origin)
    if (!run || slotCounts.get(run.parent) !== origin.slotCount) return null
    // 手写覆盖已改片段后长短可能变化。先按整组原字数算占用区间，不能混用现文偏移。
    let original = ''
    const occupied: { start: number; end: number }[] = []
    for (const part of run.spans) {
      const start = original.length
      original += part.locked?.restore ?? part.node.nodeValue ?? ''
      if (part.locked?.run === origin.index && origin.text.startsWith(part.locked.restore, start)) {
        occupied.push({ start, end: original.length })
      }
    }
    while (at >= 0 && occupied.some(part => part.start <= at && part.end >= at + wrong.length)) {
      at = origin.text.indexOf(wrong, at + 1)
    }
    // 原词已全部占用的前段，后来手填的同词不参与后段定位。
    if (at < 0) continue
    // 即使原分隔还在，两侧的等长数量也可能被调换。无原句证据时只认还原校对后的完整片段。
    if ((origin.before || origin.after) && original !== origin.text) return null
    if (!sameReprintOffsets(origin.text, original, wrong)) return null
    const limit = at + wrong.length
    // 等长删首补尾（或反过来）可能连所有起点都相同。当前项与后续项同时变了，
    // 就不能只凭偏移认领；仅改本项描述或仅改其他项仍可按原位校对。
    const next = origin.text.indexOf(wrong, at + 1)
    if (next >= 0 && origin.text.slice(limit, next) !== original.slice(limit, next) &&
        origin.text.slice(next) !== original.slice(next)) return null
    if (origin.text.slice(0, limit) !== original.slice(0, limit) &&
        (origin.text.length !== original.length || origin.text.slice(at) !== original.slice(at))) return null
    let start = at
    for (const part of run.spans) {
      if (!part.changed || !part.locked) continue
      const beforeEnd = part.start + part.locked.restore.length
      if (beforeEnd <= start) start += part.end - beforeEnd
      else if (part.start < start + wrong.length) return null
    }
    return run.text.startsWith(wrong, start) ? { run, start, end: start + wrong.length, originalStart: at } : null
  }
  return null
}

// 删除分隔符也能组成一笔金额。按原稿重放当前行所有校对，再对齐原有和新增的
// 每一位数字。例如 15，0 校对为 150 后手删 0，剩下的 15 也已经是手填价。
function markEditedReprintPrices(
  source: ReprintSource, accepted: { edit: ReprintUndo; start: number; value: string }[],
  originalDigits: Map<number, number>, before: ReturnType<typeof reprintAmounts>, manual: Set<number>,
) {
  if (!accepted.length) return
  const ordered = accepted.map(({ edit, start, value }) => ({
    at: source.origins[edit.run].offset + edit.at, length: edit.restore.length, start, value,
  })).sort((a, b) => a.at - b.at)
  let cursor = source.visible.lastIndexOf('\n', ordered[0].at) + 1
  let expected = ''
  const digits: [number, number][] = []
  function appendOriginal(end: number) {
    const part = source.visible.slice(cursor, end)
    for (const digit of part.matchAll(/[0-9０-９]/g)) {
      const actual = originalDigits.get(cursor + digit.index)
      if (actual !== undefined) digits.push([actual, expected.length + digit.index])
    }
    expected += part
  }
  for (const { at, length, start, value } of ordered) {
    appendOriginal(at)
    for (const digit of value.matchAll(/[0-9０-９]/g)) {
      const actual = start + digit.index
      // 整页撤销可重建相同字面，但不能抹去这条校对曾被手写替换的记录。
      if (source.lost.has(at)) manual.add(actual)
      else digits.push([actual, expected.length + digit.index])
    }
    expected += value
    cursor = at + length
  }
  const end = source.visible.indexOf('\n', cursor)
  appendOriginal(end < 0 ? source.visible.length : end)
  const amounts = reprintAmounts(expected)
  for (const [actual, planned] of digits) {
    if (!sameReprintAmount(before, actual, amounts, planned)) manual.add(actual)
  }
}

// 建议定位用未校对的原句，金额检查则必须用屏幕上的实际文字。
// 例如先加“2”再删“为”，或相反，最后一步都可能把手改的 15 拼成 215。
function keepsReprintPrices(
  source: ReprintSource, runs: ReprintRun[], run: ReprintRun, target: Node,
  index: number, length: number, replacement: string,
) {
  // collectReprintRuns 会在显式换行和段落边界留出间隔，行内标签不分段。
  let first = runs.indexOf(run)
  while (first > 0 && runs[first - 1].offset + runs[first - 1].text.length === runs[first].offset) first--
  let last = first
  while (last + 1 < runs.length && runs[last].offset + runs[last].text.length === runs[last + 1].offset) last++
  // 用还原了其他建议的当前行与原稿比较，区分手动改价和纯校对引起的金额变化。
  const logical = reprintAmounts(runs.slice(first, last + 1).map(item => item.text).join(''))
  let text = '', start = -1
  const manual = new Set<number>()
  const originalDigits = new Map<number, number>()
  const accepted: { edit: ReprintUndo; start: number; value: string }[] = []
  for (let i = first; i <= last; i++) {
    const line = runs[i]
    const origin = boundReprintOrigin(source, line)
    syncReprintWords(source, line)
    let originalStart = 0
    for (const part of line.spans) {
      // 较早的校对项可能又被手工改长。下一节点仍使用校对前的原文偏移。
      const original = originalStart
      originalStart += part.locked?.restore.length ?? (part.end - part.start)
      if (part.node === target) start = text.length + index
      if (part.locked && !part.changed) {
        // 上下标等替换可由多个节点组成。读取真实显示值，不把先前校对还原。
        const savedStart = text.length
        let node: Node | null = part.node
        for (let j = 0; j < part.locked.inserted.length; j++) {
          if (!node) return false
          text += node.textContent ?? ''
          node = node.nextSibling
        }
        accepted.push({ edit: part.locked, start: savedStart, value: text.slice(savedStart) })
        continue
      }
      const value = line.text.slice(part.start, part.end)
      for (const digit of value.matchAll(/[0-9０-９]/g)) {
        const at = original + digit.index
        const pos = line.offset - runs[first].offset + part.start + digit.index
        if (!origin || part.changed || source.lost.has(origin.offset + at) ||
            !sameReprintAmount(source.amounts, origin.offset + at, logical, pos)) {
          manual.add(text.length + digit.index)
        } else originalDigits.set(origin.offset + at, text.length + digit.index)
      }
      text += value
    }
  }
  if (start < 0) return false
  const before = reprintAmounts(text)
  markEditedReprintPrices(source, accepted, originalDigits, before, manual)
  if (!manual.size) return true
  const visible = Array.from(replacement, c => SUPERSCRIPT_MAP[c] ?? SUBSCRIPT_MAP[c] ?? c).join('')
  const next = text.slice(0, start) + visible + text.slice(start + length)
  // 按同一手填数字检查整笔数值及其在数值里的位置，前方增加正常文字不影响它。
  const after = reprintAmounts(next)
  for (const at of manual) {
    // 命中内部的原文身份已由定位步骤核对，此处只比较两侧的数值。
    if (at >= start && at < start + length) continue
    const moved = at < start ? at : at + visible.length - length
    if (!sameReprintAmount(before, at, after, moved)) return false
  }
  return true
}


function locateReprintEdit(
  root: Node, wrong: string, correct: string, evidence: string, done: AppliedFixes,
  source?: ReprintSource | null, locate?: EditorController['locateTextFix'],
) {
  if (!wrong || !source) return null
  const collected = collectReprintRuns(root, done)
  const { runs, visible, pending } = collected
  let hit: { run: (typeof runs)[number]; start: number; end: number; originalStart: number } | null
  if (evidence) {
    if (!locate) return null
    // 由转稿引擎把整句和错词映射回原文。分开找，避免句子缺失时降级到其他段的同词。
    const word = locate(wrong, wrong)
    const inside = locate(evidence, wrong)
    if (!word || (inside && locate(evidence.slice(inside.start + 1), wrong))) return null
    // 短证据只能是错词本身的一部分，后面还要核对唯一的字面原词。
    if (!inside && !locate(wrong, evidence)) return null
    const phrase = inside ? evidence : wrong
    const origin = uniqueReprintMatch(source.origins, source.visible, phrase, locate)
    const current = uniqueReprintMatch(runs, visible, phrase, locate)
    if (!origin || !current) return null
    const run = current.part
    if (boundReprintOrigin(source, run) !== origin.part ||
        origin.part.text.slice(0, origin.end) !== run.text.slice(0, current.end)) return null
    const spot = locate(run.text.slice(current.start, current.end), wrong)
    if (!spot) return null
    // 引擎会略过首尾引号和空白。建议显式带这些字符时只接受完整字面命中。
    let start = current.start + spot.start
    let end = current.start + spot.end
    if (word.start || word.end !== wrong.length) {
      start -= word.start
      if (start < 0 || !run.text.startsWith(wrong, start)) return null
      end = start + wrong.length
    }
    const actual = run.text.slice(start, end)
    // 引擎定位会略过引号、星号等符号，写回时不能连同错词一起吞掉它们。
    if (actual !== wrong && (!inside || /[\r\n\u2028\u2029]/.test(actual) ||
        compactReprintText(actual) !== compactReprintText(wrong))) return null
    hit = { run, start, end, originalStart: start }
  } else {
    hit = literalReprintMatch(source, collected, wrong)
  }
  if (!hit) return null

  // 冲突检查使用整段实际命中的原文，含借用的词头、词尾。撤销只还原写入节点覆盖的那一截。
  const { run, start, end } = hit
  const matched = run.text.slice(start, end)
  if (matched === correct) return null
  const origin = source.parents.get(run.parent)?.[run.slot]
  if (!origin) return null
  const point = origin.offset + hit.originalStart
  if (/[0-9０-９]/.test(matched + correct)) {
    if (reprintEditEdges(source.visible, point, matched, correct) !==
        reprintEditEdges(visible, run.offset + start, matched, correct)) return null
    if (/[0-9０-９]/.test(matched) &&
        reprintNumberEdges(source.visible, point, matched.length) !==
        reprintNumberEdges(visible, run.offset + start, matched.length)) return null
    for (const neighbor of runs) {
      if (neighbor.offset > run.offset + end) break
      if (neighbor.offset + neighbor.text.length >= run.offset + start) syncReprintWords(source, neighbor)
    }
    if (changesRetypedPrice(source, { start: point, matched, correct })) return null
  } else syncReprintWords(source, run)
  for (let i = 0; i < matched.length; i++) if (source.lost.has(point + i)) return null
  const runIndex = origin.index
  for (const stale of pending) {
    if (stale.run === runIndex && stale.at < end && stale.at + stale.restore.length > start) return null
  }
  const next = { start, matched, correct }
  // 从还原后的整段原文取数值，命中片段可能只含小数点的一侧。
  const numbers = Array.from(run.text.matchAll(/[\d０-９]+(?:[.．][\d０-９]+)?/g))
    .filter(changesReprintNumber(run.text, next))
  for (const part of run.spans) {
    const old = part.locked
    if (!old) continue
    if (part.changed && part.start < end && part.end > start) return null
    const at = part.start - old.from
    const prev = { start: at, matched: old.matched, correct: old.correct }
    const [left, right] = at <= start ? [prev, next] : [next, prev]
    const boundary = left.start + left.matched.length
    const gap = run.text.slice(boundary, right.start)
    if (numbers.length && numbers.some(changesReprintNumber(run.text, prev))) return null
    if (/[\S\r\n\u2028\u2029]/.test(gap)) continue
    if (at < 0 || !run.text.startsWith(old.matched, at) || !canShareReprintEdge(left, right, locate)) return null
  }
  for (const part of run.spans) {
    if (part.locked || part.end <= start || part.start >= end) continue
    const from = Math.max(0, part.start - start)
    const to = Math.min(matched.length, part.end - start)
    const left = matched.slice(0, from)
    const right = matched.slice(to)
    if (left.length + right.length > correct.length || !correct.startsWith(left) || !correct.endsWith(right)) continue
    if (left && !part.node.previousSibling?.nodeValue?.endsWith(left)) continue
    if (right && !part.node.nextSibling?.nodeValue?.startsWith(right)) continue
    const index = Math.max(0, start - part.start)
    const restore = matched.slice(from, to)
    const replacement = correct.slice(from, correct.length - right.length)
    if (!keepsReprintPrices(source, runs, run, part.node, index, restore.length, replacement)) return null
    return { node: part.node, from, run: runIndex, at: Math.max(start, part.start), index, matched, restore, replacement }
  }
  return null
}

// 定位是临时的界面状态。只在副本上移除高亮，保留原稿、图片属性和其他类。
function withoutSiteFlash(html: string) {
  if (!html.includes('ed-site-flash')) return html
  const copy = document.createElement('template')
  copy.innerHTML = html
  for (const el of Array.from(copy.content.querySelectorAll('.ed-site-flash'))) clearSiteFlash(el)
  return copy.innerHTML
}

function sameReprintHtml(a: string, b?: string | null) {
  return a === b || (b != null && withoutSiteFlash(a) === withoutSiteFlash(b))
}

// 只在原稿上允许提示降级到全文查找。整段克隆出来的 HTML 也可能完全一样。
function intactReprintSource(root: HTMLElement, source: ReprintSource | null) {
  if (!source || source.lost.size || !sameReprintHtml(root.innerHTML, source.html)) return false
  const { runs } = collectReprintRuns(root, {})
  return runs.length === source.origins.length &&
    runs.every((run, i) => boundReprintOrigin(source, run) === source.origins[i])
}

// 对无手改的历史快照按原始节点编号和实改区间回放，整篇一致才采纳。
function replayReprintSnapshot(job: ReprintJobView, sourceHtml: string | null, html: string, done: AppliedFixes) {
  const preview = document.createElement('template')
  preview.innerHTML = job.content_html
  if (preview.innerHTML !== sourceHtml) return null
  const body = preview.content
  const source = bindReprintSource(body, preview.innerHTML)
  const walk = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const runs: (Node | null)[] = []
  for (let n = walk.nextNode(); n; n = walk.nextNode()) runs.push(n)
  const fresh: AppliedFixes = {}
  // 同一原节点从右向左切分，剩下的前缀仍沿用原偏移。越界、重叠、缺项一律放弃整次重绑。
  for (const [key, edit] of Object.entries(done).sort((a, b) => b[1].at - a[1].at)) {
    const { run, at, restore, wrong, correct, evidence } = edit
    const f = job.article_check?.fixes?.[Number(key)]
    const node = runs[run]
    const parent = node?.parentNode
    if (!f || f.wrong !== wrong || f.correct !== correct || (f.evidence ?? '') !== evidence ||
        !node || !parent || !restore || at < 0 || node.nodeValue?.slice(at, at + restore.length) !== restore) return null
    const left = node.previousSibling
    const hit = { ...edit, node, index: at }
    const item = applyReprintHit(hit, wrong, correct, fresh, evidence)
    if (!item) return null
    fresh[Number(key)] = item
    runs[run] = at ? (left ? left.nextSibling : parent.firstChild) : null
  }
  return source && sameReprintHtml(preview.innerHTML, html) ? { body, fresh, source } : null
}

// 只认实际插入的节点，不能按相同文字猜位置。弱键避免历史记录保留已脱离的正文树。
function undoTextInContent(root: HTMLElement, record: ReprintUndo, done: AppliedFixes, source?: ReprintSource | null): boolean {
  if (record.contextOnly) return false
  const walker = document.createTreeWalker(root)
  let node = walker.nextNode()
  while (node && !record.inserted[0].has(node)) node = walker.nextNode()
  const parent = node?.parentNode
  if (!parent || !record.parent.has(parent)) return false
  const matched: Node[] = [], originals: Node[] = []
  for (const part of record.inserted) {
    if (!node) return false
    const expected = part.get(node)
    if (!expected || !intactReprintText(node, expected, record.inserted.length === 1)) return false
    matched.push(node)
    originals.push(expected)
    node = node.nextSibling
  }
  // 单个金额节点末尾的续写保留在原处。用原校对长度检查数值边界，不能把 120 中的 12 单撤。
  if (insertedNumberEdges(matched, record.restore, originals) !== record.numberEdges) return false
  if (source?.lost.size && /[0-9０-９]/.test(record.restore)) {
    const start = source.origins[record.run].offset + record.at
    if (changesRetypedPrice(source, { start, matched: record.restore, correct: record.replacement })) return false
  }
  if (source) {
    const { runs } = collectReprintRuns(root, done)
    const run = runs.find(item => item.spans.some(part => part.node === matched[0]))
    const length = originals.reduce((total, child) => total + (child.textContent?.length ?? 0), 0)
    if (!run || !keepsReprintPrices(source, runs, run, matched[0], 0, length, record.restore)) return false
  }
  const suffix = matched[0].nodeValue?.slice(originals[0].nodeValue?.length) ?? ''
  const restored = document.createTextNode(record.restore + suffix)
  parent.replaceChild(restored, matched[0])
  for (const child of matched.slice(1)) parent.removeChild(child)
  // 避免 normalize 整段破坏其他记录依赖的节点。后续长词仍能在原节点内命中。
  const left = restored.previousSibling
  const right = restored.nextSibling
  if (left && record.fragments.has(left)) {
    restored.nodeValue = (left.nodeValue || '') + restored.nodeValue
    parent.removeChild(left)
  }
  if (right && record.fragments.has(right)) {
    restored.nodeValue += right.nodeValue || ''
    parent.removeChild(right)
  }
  record.fragments.add(restored)
  source?.words.set(restored, null)
  return true
}

// 原块引擎按原文定位，重复命中会合并。只有位置唯一、重放一致时才能复用原块。
function canReplayReprintFixes(
  original: string | null,
  current: HTMLElement | null,
  fixes: ServerArticleCheck['fixes'],
  replay: EditorController['fixHtmlLines'],
  blocks: Json[],
): boolean {
  if (!fixes.length) return true
  if (!original || !current) return false
  // 原块和预览可能有不同的空白与偏移，无法逐字核对时交接当前正文。
  const hasHtml = blocks.some(block => typeof block?.html === 'string')
  if (hasHtml && (blocks.length !== 1 || blocks[0].html !== original)) return false
  const preview = document.createElement('template')
  preview.innerHTML = original
  const body = preview.content ?? preview
  // 只复用逐段、逐字对应的纯文本和同位置的空媒体元素。不要合并段落或折叠空白。
  if (!hasHtml && blocks.some(block => block?.k)) {
    // 实际转载原块保留图片尺寸等信息，预览可能另有一段出处。逐行核对正文，跳过媒体。
    const lines: string[] = []
    for (const block of blocks) {
      if (block?.k === 'img' || block?.k === 'video') continue
      if (block?.k !== 'txt' || !Array.isArray(block.runs) ||
          !block.runs.every((r: Json) => r?.type === 'txt' && typeof r.text === 'string')) return false
      lines.push(block.runs.map((r: Json) => r.text).join(''))
    }
    // 原块中的词与修订后文字都要能逐字对应，不能只检查预览的命中标志。
    const result = replay?.(lines.map(escapeHtml), fixes)
    if (!result || !result.applied.every(Boolean)) return false
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const originalLines: string[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) originalLines.push(n.nodeValue || '')
    let pos = 0
    for (const line of lines) {
      const index = originalLines.indexOf(line, pos)
      if (index < 0) return false
      pos = index + 1
    }
    const expected = lines.slice()
    for (const { wrong, correct } of fixes) {
      const index = lines.findIndex(line => line.includes(wrong))
      if (index < 0 || !expected[index].includes(wrong)) return false
      expected[index] = expected[index].replace(wrong, () => correct)
    }
    if (result.lines.some((line, i) => line !== escapeHtml(expected[i]))) return false
  } else if (!hasHtml) {
    const nodes = Array.from(body.childNodes)
    if (nodes.length !== blocks.length || !nodes.every((node, i) => {
      const block = blocks[i]
      if (block?.type === 'paragraph' && node.nodeName === 'P') {
        const text = node.firstChild
        if (!text) return block.text === ''
        return text.nodeName === '#text' && !text.nextSibling && text.nodeValue === block.text
      }
      return !node.firstChild && block?.text == null &&
        ((block?.type === 'image' && node.nodeName === 'IMG') ||
         (block?.type === 'video' && node.nodeName === 'VIDEO'))
    })) return false
  }
  // 同时检查跨标签、空白与全半角。原块引擎按整篇文字而非单个 DOM 节点定位。
  const canonical = (text: string) =>
    text.replace(/…/g, '').normalize('NFKC').toLowerCase().replace(/[\s“”‘’"'*_`]/gu, '')
  function plainText(): string {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    const parts: string[] = []
    let node: Node | null
    while ((node = walker.nextNode())) parts.push(node.nodeValue || '')
    return canonical(parts.join(''))
  }
  const originalText = plainText()
  const ranges: { start: number; end: number }[] = []
  for (const { wrong, correct } of fixes) {
    const word = canonical(wrong)
    const start = originalText.indexOf(word)
    const end = start + word.length
    if (!word || ranges.some(range => start < range.end && end > range.start)) return false
    ranges.push({ start, end })
    for (const text of [originalText, plainText()]) {
      const i = text.indexOf(word)
      if (i < 0 || text.indexOf(word, i + 1) !== -1) return false
    }
    // 转稿核对使用临时副本，每次成功替换并合并文本节点后按当前副本重新绑定。
    if (!replaceTextInContent(body, wrong, correct, {}, '', bindReprintSource(body, preview.innerHTML))) return false
    body.normalize()
  }
  if (!sameReprintHtml(preview.innerHTML, current.innerHTML)) return false
  // 引擎会忽略引号、裁去相同词头并按原始偏移批量替换。即使全部标记成功，正文也可能不同。
  const result = replay?.([original], fixes)
  if (!result || !result.applied.every(Boolean)) return false
  preview.innerHTML = result.lines[0].replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+|[₀-₉]+/gu, replacementToHtml)
  return sameReprintHtml(preview.innerHTML, current.innerHTML)
}

function readPublishJobParam(): number | null {
  const raw = new URLSearchParams(location.search).get('publish_job')
  if (!raw) return null
  const id = Number(raw)
  return Number.isInteger(id) && id > 0 ? id : null
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片文件失败'))
    reader.readAsDataURL(file)
  })
}

export interface SitePublishController {
  enabled: boolean
  noPermissionForJob: boolean
  isReprintMode: boolean
  reprintJobId: number | null
  reprintLoading: boolean
  reprintError: string
  reprint: ReprintJobView | null
  manualPublished: ManualPublishedInfo | null
  metaInfo: PublishMetaInfo | null
  coverUrl: string
  candidateImages: string[]
  categoryKey: string
  sourceName: string
  setCoverUrl: (url: string) => void
  uploadCoverFile: (file: File) => Promise<void>
  coverUploading: boolean
  setCategoryKey: (key: string) => void
  setSourceName: (name: string) => void
  /** 发布确认窗当前生效的标签列表（预检返回后以此为准，编辑后同步写回编辑器与发布载荷）。 */
  publishTags?: string[] | null
  /** 服务端规则要求保留的自动标签（仅手动 Mote 稿返回且在标签库确实存在时非空，不可移除且占 3 个名额）。 */
  lockedPublishTags?: string[]
  setPublishTags?: (tags: string[]) => void
  searchPublishTags?: (query: string, signal?: AbortSignal) => Promise<PublishTagOption[]>
  /** 发布确认窗当前可选的关联公司列表（仅列后端精确匹配的真实可选项，无选项时不占位）。 */
  publishCompanyOptions?: PublishCompanyOption[] | null
  /** 发布确认窗当前选中的关联公司 ID（最多 3 家；[] 表示有意清空）。 */
  publishCompanyIds?: number[] | null
  /** 修改本次发布的关联公司（只更新局部选择，不触发风险重查，保留至提交或换稿/换版本）。 */
  setPublishCompanyIds?: (ids: number[]) => void
  canInlineEdit: boolean
  hasBodyEdited: boolean
  hasBlockRisk: boolean
  checkState: CheckState | null
  checkActions: CheckCardActions | null
  recordInlineEdit: (prevHtml: string, kind: 'text' | 'delete') => void
  undoInlineEdit: () => boolean
  canUndo: boolean
  /** 供反馈采集：已改动的字段与轻编辑计数。 */
  proofreadAppliedCount: number
  blocksRemovedCount: number
  progress?: PublishProgress | null
  precheckLoading: boolean
  confirmOpen: boolean
  precheck: PrecheckResult | null
  publishing: boolean
  /** 确认发布提交后的持久反馈（失败说明或需去 FoodTalks 核实的待核对态），避免仅靠短暂 toast 导致盲重试。 */
  publishSubmitOutcome?: PublishSubmitOutcome | null
  openPublishConfirm: (retryRisk?: boolean) => Promise<void>
  closePublishConfirm: () => void
  confirmPublish: () => Promise<void>
  rejectOpen: boolean
  rejecting: boolean
  openRejectModal: () => void
  closeRejectModal: () => void
  confirmReject: (reason: string, note: string) => Promise<void>
  unpublishOpen: boolean
  unpublishing: boolean
  openUnpublishModal: () => void
  closeUnpublishModal: () => void
  confirmUnpublish: (reason: string) => Promise<void>
  copyCurrentRich: () => Promise<void>
  /** 发布成功后的官网文章地址（自动转载或人工直发）。 */
  publishedUrl: string
  /** 当前是否在 8 小时可下线窗口内。 */
  canUnpublish: boolean
  /** 稿件当前终态提示（仅自动转载非待审态使用）。 */
  reprintStatusNote: string
}

function scrubTransientMarksAfterUndo(root: HTMLElement) {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[contenteditable], .ed-inline-editing, .ed-inline-hover, .ed-site-flash, .wx-img-loading'))) {
    el.removeAttribute('contenteditable')
    el.classList.remove('ed-inline-editing', 'ed-inline-hover', 'ed-site-flash', 'wx-img-loading')
    if (!el.getAttribute('class')?.trim()) el.removeAttribute('class')
  }
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>('img'))) {
    const outline = (img.style.outline || '').toLowerCase()
    if (outline.includes('#ff4d4f') || outline.includes('rgb(255, 77, 79)')) {
      img.style.removeProperty('outline')
    }
    if (img.style.outlineOffset.trim() === '-3px') {
      img.style.removeProperty('outline-offset')
    }
    if (!img.getAttribute('style')?.trim()) img.removeAttribute('style')
    if (img.getAttribute('title') === '上传失败 — 点击"重试上传"') {
      img.removeAttribute('title')
    }
  }
}

export function useSitePublish({
  channel,
  user,
  ctl,
  state,
  contentRef,
  scrollRef,
  toast,
}: {
  channel: 'mp' | 'ft'
  user: CurrentUser
  ctl: EditorController | null
  state: EditorState
  contentRef: RefObject<HTMLDivElement | null>
  scrollRef: RefObject<HTMLDivElement | null>
  toast: (message: string, type?: 'error' | 'warning' | 'success') => void
}): SitePublishController {
  const publishJobId = useMemo(() => (channel === 'ft' ? readPublishJobParam() : null), [channel])
  const enabled = channel === 'ft' && user.capabilities.foodtalks_publish === true
  const noPermissionForJob = channel === 'ft' && publishJobId !== null && !enabled

  const [metaInfo, setMetaInfo] = useState<PublishMetaInfo | null>(null)
  const [reprintLoading, setReprintLoading] = useState(false)
  const [reprintError, setReprintError] = useState('')
  const [reprint, setReprint] = useState<ReprintJobView | null>(null)
  const [manualPublished, setManualPublished] = useState<ManualPublishedInfo | null>(null)

  const [coverUrl, setCoverUrlState] = useState('')
  const [coverUploading, setCoverUploading] = useState(false)
  const [extraCandidates, setExtraCandidates] = useState<string[]>([])
  const [categoryKey, setCategoryKeyState] = useState('')
  const [sourceName, setSourceNameState] = useState('')
  const categoryDirtyRef = useRef(false)
  const coverDirtyRef = useRef(false)
  const sourceDirtyRef = useRef(false)

  // 自动转载校对状态
  const [editHistory, setEditHistory] = useState<{
    undoStack: UndoSnapshot[]
    reprintFixesDone: AppliedFixes
    intact?: { html: string; checkpoint: ReprintCheckpoint }
    blocksRemoved: number
  }>({ undoStack: [], reprintFixesDone: {}, blocksRemoved: 0 })
  const { undoStack, reprintFixesDone, blocksRemoved } = editHistory
  // DOM 会立即改变。同一轮渲染内的下一次操作也要读到配套的历史和完成表。
  const historyRef = useRef(editHistory)
  const reprintSourceHtmlRef = useRef<string | null>(null)
  const reprintOriginsRef = useRef<ReprintSource | null>(null)
  const beforeFormatRef = useRef<{ source: ReprintSource; html: string; checkpoint: ReprintCheckpoint } | null>(null)
  const floorRef = useRef({ job: reprint?.job_id, version: reprint?.review_version, evicted: false })
  const commitHistory = useCallback((next: typeof editHistory) => {
    historyRef.current = next
    setEditHistory(next)
  }, [])

  const hasInlineDomEditRef = useRef(false)
  const localBodyEditedRef = useRef(false)
  const evictedInlineEditRef = useRef(false)
  const restoredBodyEditedRef = useRef(false)
  const [hasBodyEdited, setHasBodyEdited] = useState(false)
  const [mediaVersion, setMediaVersion] = useState(0)

  // 弹窗状态
  const [precheckLoading, setPrecheckLoading] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const confirmOpenRef = useRef(false)
  confirmOpenRef.current = confirmOpen
  const [precheck, setPrecheck] = useState<PrecheckResult | null>(null)
  const [confirmTags, setConfirmTags] = useState<string[] | null>(null)
  const [lockedTags, setLockedTags] = useState<string[]>([])
  const [confirmCompanyOptions, setConfirmCompanyOptions] = useState<PublishCompanyOption[] | null>(null)
  const [confirmCompanyIds, setConfirmCompanyIds] = useState<number[] | null>(null)
  const companyOptionsRef = useRef<PublishCompanyOption[]>([])
  const companyIdsRef = useRef<number[] | null>(null)
  const companyDirtyRef = useRef(false)
  const manualCompanyContextRef = useRef<{ epoch: number; mentions?: string[]; subjects?: string[] } | null>(null)
  const resetCompanySelection = useCallback(() => {
    companyDirtyRef.current = false
    companyIdsRef.current = null
    companyOptionsRef.current = []
    setConfirmCompanyOptions(null)
    setConfirmCompanyIds(null)
  }, [])
  const [publishing, setPublishing] = useState(false)
  const [submitOutcome, setSubmitOutcome] = useState<PublishSubmitOutcome | null>(null)
  const [rejectOpen, setRejectOpen] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [unpublishOpen, setUnpublishOpen] = useState(false)
  const [unpublishing, setUnpublishing] = useState(false)

  const [fetchedReprint, setFetchedReprint] = useState<ReprintJobView | null>(null)
  const appliedReprintIdRef = useRef<number | null>(null)
  const lastReprintVersionKeyRef = useRef('')
  const articleEpochRef = useRef(0)
  const [progress, setProgress] = useState<PublishProgress | null>(null)
  const precheckAbort = useRef<AbortController | null>(null)
  const submitEpoch = useRef<number | null>(null)
  const resetProgress = useCallback(() => {
    precheckAbort.current?.abort()
    precheckAbort.current = null
    submitEpoch.current = null
    setPrecheckLoading(false)
    setPublishing(false)
    setProgress(null)
  }, [])
  const recordStep = useCallback((step: string) => {
    setProgress(prev => prev && !prev.steps.includes(step) ? { ...prev, steps: [...prev.steps, step] } : prev)
  }, [])
  const coverOpSeqRef = useRef(0)
  const coverUploadAbortRef = useRef<AbortController | null>(null)

  const enrichSeqRef = useRef(0)
  const enrichAbortRef = useRef<AbortController | null>(null)
  const lastManualKeyRef = useRef('')
  const sessionIdentityRef = useRef(new WeakMap<object, number>())
  const nextSessionIdRef = useRef(0)
  const latestManualRef = useRef({
    title: '',
    author: '',
    summary: '',
    strategy: 'repost' as 'original' | 'repost',
    metaInfo: null as PublishMetaInfo | null,
  })
  latestManualRef.current = {
    title: state.site?.meta.title || state.chrome?.title || '',
    author: state.site?.meta.author || '',
    summary: state.site?.meta.summary || '',
    strategy: state.site?.strategy ?? 'repost',
    metaInfo,
  }

  // 1. 拉取合法分类与拒稿原因元数据
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    void (async () => {
      try {
        const res = await authFetch(`${BASE}api/foodtalks/publish/meta`)
        if (!res.ok || cancelled) return
        const data = (await res.json()) as PublishMetaInfo
        if (!cancelled) setMetaInfo(data)
      } catch {
        // 静默降级
      }
    })()
    return () => {
      cancelled = true
    }
  }, [enabled])

  // 2a. 自动转载模式：尽早并行拉取 ?publish_job=<id>，不等编辑器内核启动完成
  useEffect(() => {
    if (!enabled || publishJobId === null) return
    let cancelled = false
    articleEpochRef.current++
    resetProgress()
    coverOpSeqRef.current++
    coverUploadAbortRef.current?.abort()
    coverUploadAbortRef.current = null
    setCoverUploading(false)
    appliedReprintIdRef.current = null
    lastReprintVersionKeyRef.current = ''
    setConfirmOpen(false)
    setPrecheck(null)
    setConfirmTags(null)
    setLockedTags([])
    resetCompanySelection()
    manualCompanyContextRef.current = null
    setSubmitOutcome(null)
    setFetchedReprint(null)
    setReprintLoading(true)
    setReprintError('')
    void (async () => {
      try {
        const res = await authFetch(`${BASE}api/foodtalks/reprints/${publishJobId}`)
        const data = await res.json().catch(() => null)
        if (cancelled) return
        if (!res.ok || !data) {
          setReprintError(data?.error || '未能载入这篇自动转载任务')
          setReprintLoading(false)
          return
        }
        setFetchedReprint(data as ReprintJobView)
      } catch (err) {
        if (!cancelled) {
          setReprintError((err as Error)?.message || '载入自动转载失败')
          setReprintLoading(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, publishJobId])

  // 2b. 自动转载模式：编辑器就绪后把已拉回的定稿写入预览区与文章信息
  useEffect(() => {
    if (!enabled || publishJobId === null || !fetchedReprint || !ctl || state.phase !== 'ready') return
    if (appliedReprintIdRef.current === fetchedReprint.job_id) return
    appliedReprintIdRef.current = fetchedReprint.job_id

    const job = fetchedReprint
    lastReprintVersionKeyRef.current = `${job.job_id}:${job.review_version}`
    setReprint(job)
    reprintSourceHtmlRef.current = null
    commitHistory({ undoStack: [], reprintFixesDone: {}, blocksRemoved: 0 })
    hasInlineDomEditRef.current = false
    localBodyEditedRef.current = false
    evictedInlineEditRef.current = false
    restoredBodyEditedRef.current = false
    setHasBodyEdited(false)

    const site = ctl.site()
    if (site) {
      site.setTitle(job.title)
      site.setAuthor(job.author)
      site.setSummary(job.summary)
      site.setTags(job.tags || [])
      site.setStrategy(job.source_type === 0 ? 'original' : 'repost')
    }
    ctl.openReprintView(job.title)
    if (contentRef.current) {
      contentRef.current.innerHTML = job.content_html || ''
    }
    reprintOriginsRef.current = bindReprintSource(contentRef.current)
    watchReprintWords(contentRef.current, reprintOriginsRef.current, {}, job.article_check?.fixes, ctl.locateTextFix)
    const domImgs = new Set(collectBodyImages(contentRef.current))
    const externalExtras = (job.candidate_images || []).filter(u => !domImgs.has(u))
    setCoverUrlState(job.cover_url || '')
    setExtraCandidates(externalExtras)
    setCategoryKeyState(job.category_key || '')
    setSourceNameState(job.source_name || '')
    categoryDirtyRef.current = true
    coverDirtyRef.current = true
    sourceDirtyRef.current = true
    setMediaVersion(v => v + 1)
    setReprintLoading(false)
  }, [enabled, publishJobId, fetchedReprint, ctl, state.phase, contentRef, commitHistory])

  // 2c. 自动转载单版本切换（如并发编辑返回新 review_version）时清理旧版本公司选择，严禁跨版本带入。
  const reprintVersionKey = reprint ? `${reprint.job_id}:${reprint.review_version}` : ''
  useEffect(() => {
    const prev = lastReprintVersionKeyRef.current
    if (reprintVersionKey === prev) return
    lastReprintVersionKeyRef.current = reprintVersionKey
    if (prev && reprintVersionKey) {
      resetCompanySelection()
      setPrecheck(p => (p ? { ...p, company_options: undefined, company_ids: undefined } : p))
    }
  }, [reprintVersionKey, resetCompanySelection])

  // 3. 手动贴链接模式：策略变化自动联动默认分类（除非用户手动改过分类）
  const siteStrategy = state.site?.strategy ?? 'repost'
  useEffect(() => {
    if (!enabled || publishJobId !== null || !metaInfo || categoryDirtyRef.current) return
    const nextKey = siteStrategy === 'original' ? metaInfo.default_original_category : metaInfo.default_repost_category
    if (nextKey) setCategoryKeyState(nextKey)
  }, [enabled, publishJobId, metaInfo, siteStrategy])

  // 4. 手动贴链接模式：新稿导入后读取原封面/原摘要/原出处，并异步触发 AI 预填（零官网写操作）。
  // 稿件身份严格绑定稳定导入编号或会话对象引用，绝不依赖可编辑标题，避免改标题反复发 AI 请求或清撤销栈。
  const hasArticle = state.chrome?.view === 'article'
  const importedText = state.site?.imported?.text || ''
  const stateArticleId = state.articleId ?? 0
  useEffect(() => {
    if (!enabled || publishJobId !== null || !ctl) return
    if (!hasArticle) {
      articleEpochRef.current++
      resetProgress()
      coverOpSeqRef.current++
      coverUploadAbortRef.current?.abort()
      coverUploadAbortRef.current = null
      setCoverUploading(false)
      lastManualKeyRef.current = ''
      const history = historyRef.current
      if (history.undoStack.length || history.blocksRemoved) {
        commitHistory({ ...history, undoStack: [], blocksRemoved: 0 })
      }
      hasInlineDomEditRef.current = false
      localBodyEditedRef.current = false
      evictedInlineEditRef.current = false
      restoredBodyEditedRef.current = false
      setHasBodyEdited(false)
      enrichAbortRef.current?.abort()
      enrichAbortRef.current = null
      setConfirmOpen(false)
      setPrecheck(null)
      setConfirmTags(null)
      setLockedTags([])
      resetCompanySelection()
      manualCompanyContextRef.current = null
      setSubmitOutcome(null)
      return
    }
    const session = ctl.articleSession()
    const payload = session?.input?.payload
    let articleKey = ''
    if (stateArticleId > 0) {
      articleKey = `id:${stateArticleId}`
    } else if (typeof session?.articleId === 'number' && session.articleId > 0) {
      articleKey = `id:${session.articleId}`
    } else {
      const token = session?.input && typeof session.input === 'object' ? session.input : session && typeof session === 'object' ? session : null
      if (token) {
        let wid = sessionIdentityRef.current.get(token)
        if (!wid) {
          wid = ++nextSessionIdRef.current
          sessionIdentityRef.current.set(token, wid)
        }
        articleKey = `ref:${wid}`
      } else {
        articleKey = importedText ? `import:${importedText}` : 'manual:active'
      }
    }
    if (!articleKey || articleKey === lastManualKeyRef.current) return
    articleEpochRef.current++
    const enrichEpoch = articleEpochRef.current
    resetProgress()
    coverOpSeqRef.current++
    coverUploadAbortRef.current?.abort()
    coverUploadAbortRef.current = null
    setCoverUploading(false)
    lastManualKeyRef.current = articleKey

    // 切稿时立刻中止上一篇在途预填并关闭旧发布确认弹窗，防止跨稿串状态
    enrichAbortRef.current?.abort()
    const abortController = typeof AbortController === 'function' ? new AbortController() : null
    enrichAbortRef.current = abortController

    // 新稿重置手动直发状态与编辑脏标
    setConfirmOpen(false)
    setPrecheck(null)
    setConfirmTags(null)
    setLockedTags([])
    resetCompanySelection()
    manualCompanyContextRef.current = null
    setSubmitOutcome(null)
    setManualPublished(null)
    const restoredEdited = state.site?.bodyEdited === true
    commitHistory({ ...historyRef.current, undoStack: [], blocksRemoved: 0 })
    hasInlineDomEditRef.current = restoredEdited
    localBodyEditedRef.current = false
    evictedInlineEditRef.current = false
    restoredBodyEditedRef.current = restoredEdited
    setHasBodyEdited(restoredEdited)
    categoryDirtyRef.current = false
    coverDirtyRef.current = false
    sourceDirtyRef.current = false

    const latest = latestManualRef.current
    const payloadCover = typeof payload?.cover_url === 'string' ? payload.cover_url.trim() : ''
    const payloadDigest = typeof payload?.digest === 'string' ? payload.digest.trim() : ''
    const payloadSource = typeof payload?.source_name === 'string' ? payload.source_name.trim() : ''
    const bodyImgs = collectBodyImages(contentRef.current, payloadCover ? [payloadCover] : [])
    // 仅把原稿封面放进额外候选，正文图片每次由 DOM 实时读取，删掉正文图片时候选列表自动同步移除。
    setExtraCandidates(payloadCover ? [payloadCover] : [])
    setCoverUrlState(payloadCover || bodyImgs[0] || '')
    setSourceNameState(payloadSource)
    if (payloadDigest && ctl.site() && !latest.summary.trim()) {
      const site = ctl.site()
      if (site?.applyPrefill) site.applyPrefill({ summary: payloadDigest })
      else site?.setSummary(payloadDigest)
    }
    if (latest.metaInfo) {
      const defaultKey =
        latest.strategy === 'original' ? latest.metaInfo.default_original_category : latest.metaInfo.default_repost_category
      setCategoryKeyState(defaultKey)
    }
    setMediaVersion(v => v + 1)

    const seq = ++enrichSeqRef.current
    const contentHtml = stripInternalSiteFooterMarker(contentRef.current?.innerHTML || '')
    if (!contentHtml.trim()) return

    void (async () => {
      try {
        const res = await authFetch(`${BASE}api/foodtalks/manual/enrich`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortController?.signal,
          body: JSON.stringify({
            title: latest.title,
            source_name: payloadSource,
            source_url: ctl.currentArticleUrl(),
            source_cover_url: payloadCover,
            source_digest: payloadDigest,
            author: latest.author,
            content_html: contentHtml,
            candidate_images: bodyImgs,
          }),
        })
        if (!res.ok || seq !== enrichSeqRef.current || abortController?.signal.aborted || enrichEpoch !== articleEpochRef.current) return
        const enriched = await res.json()
        if (seq !== enrichSeqRef.current || abortController?.signal.aborted || enrichEpoch !== articleEpochRef.current) return
        const hasCompanyMentions = Array.isArray(enriched.company_mentions)
        const hasCompanySubjects = Array.isArray(enriched.company_subjects)
        if (hasCompanyMentions || hasCompanySubjects) {
          manualCompanyContextRef.current = {
            epoch: enrichEpoch,
            ...(hasCompanyMentions
              ? { mentions: (enriched.company_mentions as unknown[]).filter((item): item is string => typeof item === 'string') }
              : {}),
            ...(hasCompanySubjects
              ? { subjects: (enriched.company_subjects as unknown[]).filter((item): item is string => typeof item === 'string') }
              : {}),
          }
        }
        const site = ctl.site()
        if (!coverDirtyRef.current && enriched.cover_url) setCoverUrlState(String(enriched.cover_url))
        if (!sourceDirtyRef.current && enriched.source_name) setSourceNameState(String(enriched.source_name))
        if (!categoryDirtyRef.current && enriched.category_key) setCategoryKeyState(String(enriched.category_key))
        if (site) {
          const editedBody =
            hasInlineDomEditRef.current || localBodyEditedRef.current || restoredBodyEditedRef.current || evictedInlineEditRef.current
          const nextStrategy =
            !editedBody && typeof enriched.source_type === 'number'
              ? enriched.source_type === 0
                ? 'original'
                : 'repost'
              : undefined
          if (site.applyPrefill) {
            site.applyPrefill({
              summary: enriched.summary ? String(enriched.summary) : undefined,
              tags: Array.isArray(enriched.tags) && enriched.tags.length > 0 ? enriched.tags : undefined,
              strategy: nextStrategy,
            })
          } else {
            if (!latestManualRef.current.summary.trim() && enriched.summary) site.setSummary(String(enriched.summary))
            if (Array.isArray(enriched.tags) && enriched.tags.length > 0) site.setTags(enriched.tags)
            if (nextStrategy) site.setStrategy(nextStrategy)
          }
        }
      } catch {
        // AI 预填是加速器，失败或中止静默降级
      }
    })()
  }, [enabled, publishJobId, ctl, hasArticle, stateArticleId, importedText, contentRef, commitHistory])

  useEffect(
    () => () => {
      articleEpochRef.current++
      precheckAbort.current?.abort()
      enrichAbortRef.current?.abort()
      coverUploadAbortRef.current?.abort()
    },
    [],
  )

  // 5. 收集封面候选图（仅在图片结构变化/换稿/删块时重扫，改字不重复扫）
  const candidateImages = useMemo(
    () => collectBodyImages(contentRef.current, [coverUrl, ...extraCandidates]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [coverUrl, extraCandidates, mediaVersion, hasArticle],
  )

  const cancelPendingCoverUpload = useCallback(() => {
    coverOpSeqRef.current++
    coverUploadAbortRef.current?.abort()
    coverUploadAbortRef.current = null
    setCoverUploading(false)
  }, [])

  const setCoverUrl = useCallback(
    (url: string) => {
      // 红线 25（latest-wins）：手动选图立刻作废在途封面上传，晚到响应不得覆写。
      cancelPendingCoverUpload()
      coverDirtyRef.current = true
      setCoverUrlState(url)
    },
    [cancelPendingCoverUpload],
  )

  const uploadCoverFile = useCallback(
    async (file: File) => {
      const epoch = articleEpochRef.current
      coverUploadAbortRef.current?.abort()
      const seq = ++coverOpSeqRef.current
      const abortController = typeof AbortController === 'function' ? new AbortController() : null
      coverUploadAbortRef.current = abortController
      const isStale = () =>
        epoch !== articleEpochRef.current || seq !== coverOpSeqRef.current || Boolean(abortController?.signal.aborted)

      setCoverUploading(true)
      try {
        const dataUrl = await fileToDataUrl(file)
        if (isStale()) return
        const res = await authFetch(`${BASE}api/oss-upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortController?.signal,
          body: JSON.stringify({ base64_images: { cover: dataUrl } }),
        })
        if (isStale()) return
        const json = await res.json().catch(() => null)
        if (isStale()) return
        const uploaded = json?.results?.cover
        if (!res.ok || !uploaded || !/^https?:\/\//i.test(String(uploaded))) {
          throw new Error(json?.error || '封面图片上传失败，请稍后重试')
        }
        coverDirtyRef.current = true
        setCoverUrlState(String(uploaded))
        setExtraCandidates(prev => (prev.includes(String(uploaded)) ? prev : [String(uploaded), ...prev]))
        toast('封面图已更新', 'success')
      } catch (err) {
        if (isStale() || (err as { name?: string })?.name === 'AbortError') return
        toast((err as Error)?.message || '封面上传失败', 'error')
      } finally {
        if (seq === coverOpSeqRef.current) {
          coverUploadAbortRef.current = null
          setCoverUploading(false)
        }
      }
    },
    [toast],
  )

  const setCategoryKey = useCallback((key: string) => {
    categoryDirtyRef.current = true
    setCategoryKeyState(key)
  }, [])

  const setSourceName = useCallback((name: string) => {
    sourceDirtyRef.current = true
    setSourceNameState(name)
  }, [])

  const setPublishTags = useCallback(
    (next: string[]) => {
      const cleaned = mergeLockedPublishTags(lockedTags, next)
      setConfirmTags(cleaned)
      setPrecheck(prev => (prev ? { ...prev, resolved_tags: cleaned } : prev))
      ctl?.site()?.setTags(cleaned)
    },
    [ctl, lockedTags],
  )

  const setPublishCompanyIds = useCallback((next: number[]) => {
    const cleaned = sanitizePublishCompanyIds(next, companyOptionsRef.current)
    companyDirtyRef.current = true
    companyIdsRef.current = cleaned
    setConfirmCompanyIds(cleaned)
    setPrecheck(prev => (prev ? { ...prev, company_ids: cleaned } : prev))
  }, [])

  const searchPublishTags = useCallback(async (query: string, signal?: AbortSignal): Promise<PublishTagOption[]> => {
    const q = query.trim()
    const suffix = q ? `?q=${encodeURIComponent(q)}` : ''
    const res = await authFetch(`${BASE}api/foodtalks/publish/tags${suffix}`, { signal })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      throw new Error(data?.error || 'FoodTalks 标签库暂不可用，请稍后重试')
    }
    const list = Array.isArray(data?.tags) ? (data.tags as PublishTagOption[]) : []
    const out: PublishTagOption[] = []
    const seen = new Set<string>()
    for (const item of list) {
      const name = String(item?.name || '').trim()
      const id = Number(item?.id || 0)
      const key = normalizePublishTagKey(name)
      if (!name || id <= 0 || !key || seen.has(key)) continue
      seen.add(key)
      out.push({ id, name })
    }
    return out
  }, [])

  // 4b. 草稿恢复（session-restore）晚于 articleId 初始化时，补同步已持久化的正文轻编辑标记；
  // 排除本会话实时轻编辑置位（localBodyEditedRef），避免误锁 restoredBodyEditedRef 导致 Cmd+Z 全撤无法归零。
  const siteRestoredBodyEdited = state.site?.bodyEdited === true
  useEffect(() => {
    if (!enabled || publishJobId !== null || !hasArticle || !siteRestoredBodyEdited) return
    if (localBodyEditedRef.current || hasInlineDomEditRef.current) return
    restoredBodyEditedRef.current = true
    hasInlineDomEditRef.current = true
    setHasBodyEdited(true)
  }, [enabled, publishJobId, hasArticle, siteRestoredBodyEdited])

  // 段落转换后，SiteBodyEditor 会连续上报输入和换标签两步，此时 DOM 已是第二步的结果。
  // 在格式条的点击捕获阶段保留输入后的绑定，仅供本次点击里逐字吻合的撤销快照使用。
  useEffect(() => {
    const root = contentRef.current
    if (!enabled || publishJobId === null || !reprint?.can_edit || !root) return
    const doc = root.ownerDocument
    // 原生输入和粘贴以原节点的活动端点为准，删掉它后不能再认领新节点。
    const edited = new WeakSet<Node>()
    // 选中后直接键入不会先发删除事件。替换和删除都保存原位，只有原生撤销将
    // 同一节点恢复到该次输入之前，才能复原其端点。连续退格保留首删前的位置。
    type SavedInput = { node: Node; value: string; ends: [Range, number, number][] }
    const inputs = new WeakMap<Element, { deleting: boolean; saved: SavedInput[] }>()
    const beforeInput = (event: Event) => {
      const block = event.target
      if (!(block instanceof Element)) return
      if (block.firstChild) edited.add(block.firstChild)
      const type = (event as InputEvent).inputType
      if (type === 'historyUndo') return
      const deleting = !!type?.startsWith('delete')
      if (!deleting && type !== 'insertText' && type !== 'insertReplacementText') {
        inputs.delete(block)
        return
      }
      const source = reprintOriginsRef.current
      if (!source || (deleting && inputs.get(block)?.deleting)) return
      const saved: SavedInput[] = []
      const walk = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT)
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        const value = node.nodeValue
        if (!value || !/[0-9０-９]/.test(value)) continue
        const inserted = reprintSpans.get(node)
        const marks = inserted ? [inserted, ...inserted.digits] : source.words.get(node) ?? []
        const ends: [Range, number, number][] = []
        for (const { span } of marks) {
          if (span && span.startContainer === node && span.endContainer === node) {
            ends.push([span, span.startOffset, span.endOffset])
          }
        }
        if (ends.length) saved.push({ node, value, ends })
      }
      inputs.set(block, { deleting, saved })
    }
    const afterInput = (event: Event) => {
      const block = event.target
      const type = (event as InputEvent).inputType
      if (!(block instanceof Element)) return
      if (type !== 'historyUndo') {
        if (event.type !== 'input') inputs.delete(block)
        return
      }
      for (const { node, value, ends } of inputs.get(block)?.saved ?? []) {
        if (!block.contains(node) || node.nodeValue !== value) continue
        for (const [range, start, end] of ends) {
          range.setStart(node, start)
          range.setEnd(node, end)
        }
      }
    }
    // 整段纯文本回写可在一次变动中替换唯一的文字节点。只迁移这次回写前后
    // 原位不变的端点，分步删除再插入、原生选区替换和混排变化都不属于回写。
    const replayText = (records: MutationRecord[]) => {
      const source = reprintOriginsRef.current
      if (!source?.points.size) return
      for (const { target, addedNodes, removedNodes, previousSibling, nextSibling } of records) {
        if (previousSibling || nextSibling || addedNodes.length !== 1 || removedNodes.length !== 1 ||
            !(target instanceof Element) || !target.classList.contains('ed-inline-editing')) continue
        const old = removedNodes[0], node = addedNodes[0]
        const origin = source.parents.get(target)?.[0]
        if (!origin || origin.before || origin.after || edited.has(old) || origin.text !== old.nodeValue) continue
        const before = origin.text, value = node.nodeValue
        const marks = source.words.get(old)
        if (!marks?.length || !value || node.nodeType !== 3 || before === value ||
            (before.length !== value.length && !value.startsWith(before)) ||
            !marks.every(m => m.original === before && before[m.index] === value[m.index])) continue
        source.words.set(node, marks.map(({ point, index }) => ({
          point, index, original: value, span: reprintRange(node, index + 1, index + 1),
        })))
      }
    }
    const Observer = doc.defaultView?.MutationObserver
    const changes = Observer && new Observer(replayText)
    changes?.observe(root, { childList: true, subtree: true })
    const flush = () => { if (changes) replayText(changes.takeRecords()) }
    const recheck = (event: Event) => {
      afterInput(event)
      flush()
      const source = reprintOriginsRef.current
      if (!source?.points.size) return
      const prev = historyRef.current
      const done = bindReprintBlocks(root, source, prev.reprintFixesDone)
      const checkpoint = captureReprintRuns(root, source, done, false)
      // 只刷新下一次入栈要用的原位信息。保留已有撤销栈、完成表和手改标记。
      if (!prev.intact && !hasLostReprintOrigin(checkpoint)) return
      commitHistory({ ...prev, intact: { html: root.innerHTML, checkpoint } })
    }
    root.addEventListener(RECHECK_INLINE_TEXT_EVENT, recheck)
    root.addEventListener('beforeinput', beforeInput, true)
    root.addEventListener('paste', beforeInput, true)
    root.addEventListener('input', afterInput, true)
    root.addEventListener('focusout', afterInput, true)
    root.addEventListener('focusout', flush, true)
    const clear = () => { beforeFormatRef.current = null }
    const capture = (event: MouseEvent) => {
      clear()
      const toolbar = event.target instanceof Element && event.target.closest('.ed-inline-bubble')
      if (!toolbar) return
      flush()
      const source = reprintOriginsRef.current
      const selector = '.ed-inline-editing[contenteditable="true"]'
      const block = root.querySelector(selector)
      if (!source || !block) return
      // 焦点转入该格式条时编辑仍未提交，浏览器可能已收起文字选区。
      const selection = doc.getSelection()
      const selected = selection?.rangeCount && block.contains(selection.getRangeAt(0).commonAncestorContainer)
      if (!selected && !block.contains(doc.activeElement) && !toolbar.contains(doc.activeElement)) return
      // 只在副本去掉 enterEdit 添加的属性，保留原有 class 空白和空属性。
      const copy = doc.createElement('template')
      copy.innerHTML = root.innerHTML
      const editing = copy.content.querySelector(selector)
      const classes = editing?.getAttribute('class')
      if (!editing || !classes) return
      editing.removeAttribute('contenteditable')
      const marker = 'ed-inline-editing'
      if (classes === marker) editing.removeAttribute('class')
      else if (classes.startsWith(marker + ' ')) editing.setAttribute('class', classes.slice(marker.length + 1))
      else return
      const done = historyRef.current.reprintFixesDone
      // 输入可能替换文本节点。趁父段仍在，更新换标签时需要核对的子节点身份。
      bindReprintBlocks(root, source, done)
      beforeFormatRef.current = { source, html: copy.innerHTML, checkpoint: captureReprintRuns(root, source, done, false) }
    }
    doc.addEventListener('click', capture, true)
    doc.addEventListener('click', clear)
    return () => {
      changes?.disconnect()
      root.removeEventListener(RECHECK_INLINE_TEXT_EVENT, recheck)
      root.removeEventListener('beforeinput', beforeInput, true)
      root.removeEventListener('paste', beforeInput, true)
      root.removeEventListener('input', afterInput, true)
      root.removeEventListener('focusout', afterInput, true)
      root.removeEventListener('focusout', flush, true)
      doc.removeEventListener('click', capture, true)
      doc.removeEventListener('click', clear)
      clear()
    }
  }, [enabled, publishJobId, reprint, contentRef, commitHistory])

  // 6. 轻编辑撤销栈
  const pushUndo = useCallback((html: string, kind: UndoSnapshot['kind'], nextFixes?: AppliedFixes) => {
    const prev = historyRef.current
    // 首次编辑前的正文独立于 30 步历史，校对被挤出后仍可核对原稿。
    if (publishJobId !== null && reprintSourceHtmlRef.current === null) {
      reprintSourceHtmlRef.current = reprintOriginsRef.current?.html ?? html
      floorRef.current = { job: reprint?.job_id, version: reprint?.review_version, evicted: false }
    }
    const step: UndoSnapshot = { html, kind, inlineBefore: hasInlineDomEditRef.current }
    if (publishJobId === null) step.manualUndo = ctl?.captureManualUndo?.()
    if (kind === 'proofread') {
      step.fixesBefore = prev.reprintFixesDone
    }
    // 混有手改时无法从原稿回放全篇。只为精确对应的历史快照记下未动的原文编号。
    const root = contentRef.current
    const source = reprintOriginsRef.current
    const format = beforeFormatRef.current
    if (prev.intact && sameReprintHtml(prev.intact.html, html)) step.intactBefore = prev.intact.checkpoint
    else if (kind === 'text' && format && format.source === source && sameReprintHtml(format.html, html)) {
      step.intactBefore = format.checkpoint
    }
    const current = nextFixes ?? prev.reprintFixesDone
    const applied = publishJobId !== null && root && source ? bindReprintBlocks(root, source, current) : current
    const intact = publishJobId !== null && root && source &&
      (kind !== 'proofread' || step.inlineBefore || hasLostReprintOrigin(step.intactBefore))
      ? captureReprintRuns(root, source, applied, kind === 'delete') : null
    const stack = [...prev.undoStack, step]
    if (stack.length > 30) {
      const evicted = stack.shift()
      floorRef.current.evicted = evicted?.kind === 'proofread'
      if (evicted?.kind === 'text' || evicted?.kind === 'delete') evictedInlineEditRef.current = true
    }
    commitHistory({
      undoStack: stack,
      reprintFixesDone: applied,
      intact: intact && root ? { html: root.innerHTML, checkpoint: intact } : undefined,
      blocksRemoved: prev.blocksRemoved + (kind === 'delete' ? 1 : 0),
    })
  }, [commitHistory, publishJobId, reprint, contentRef, ctl])

  // 换稿时让 SiteBodyEditor 解绑旧回调。解绑会提交尚未失焦的段落，不能把旧快照记到新稿。
  // 同篇重排也会换会话对象，只比较稳定编号。仅有预览的降级草稿没有会话。
  const manualArticleId = publishJobId === null ? state.articleId : null
  const isCurrentArticle = useCallback(() => {
    if (manualArticleId == null) return true
    const id = ctl?.articleSession()?.articleId
    if (id) return id === manualArticleId
    return manualArticleId === 0 && ctl?.store.get().chrome?.view === 'article'
  }, [ctl, manualArticleId])

  const recordInlineEdit = useCallback((prevHtml: string, kind: 'text' | 'delete') => {
    if (!isCurrentArticle()) return
    pushUndo(prevHtml, kind)
    hasInlineDomEditRef.current = true
    localBodyEditedRef.current = true
    if (kind === 'delete') setMediaVersion(v => v + 1)
    setHasBodyEdited(true)
    if (publishJobId === null) ctl?.site()?.setBodyEdited?.(true)
  }, [ctl, publishJobId, pushUndo, isCurrentArticle])

  const hasUndoTarget = publishJobId !== null || hasArticle
  const canUndo = hasUndoTarget && undoStack.length > 0
  const undoInlineEdit = useCallback(() => {
    // 同一轮内可能刚完成编辑，栈是否为空以最新的 historyRef 为准。
    if (!hasUndoTarget || !isCurrentArticle()) return false
    const prev = historyRef.current
    const last = prev.undoStack[prev.undoStack.length - 1]
    if (!last || !contentRef.current) return false
    const nextStack = prev.undoStack.slice(0, -1)
    const stillEdited =
      last.inlineBefore ||
      restoredBodyEditedRef.current ||
      evictedInlineEditRef.current ||
      nextStack.some(item => item.kind === 'text' || item.kind === 'delete')
    const root = contentRef.current
    const floor = floorRef.current
    const saved = last.fixesBefore ?? prev.reprintFixesDone
    const sameJob = publishJobId !== null && reprint?.can_edit &&
      reprint.job_id === floor.job && reprint.review_version === floor.version
    const lost = hasLostReprintOrigin(last.intactBefore)
    const replay = sameJob && reprint && !stillEdited && !last.intactBefore?.indices.includes(-1) && Object.keys(saved).length
      ? replayReprintSnapshot(reprint, reprintSourceHtmlRef.current, last.html, saved) : null
    const finishUndo = (nextFixes: AppliedFixes, intact?: ReprintCheckpoint) => {
      hasInlineDomEditRef.current = stillEdited
      commitHistory({
        undoStack: nextStack,
        reprintFixesDone: nextFixes,
        intact: intact ? { html: last.html, checkpoint: intact } : undefined,
        blocksRemoved: last.kind === 'delete' ? Math.max(0, prev.blocksRemoved - 1) : prev.blocksRemoved,
      })
      setHasBodyEdited(stillEdited || Object.keys(nextFixes).length > 0)
      if (!stillEdited && !nextStack.length) {
        localBodyEditedRef.current = false
        if (publishJobId === null) ctl?.site()?.setBodyEdited?.(false)
      }
      if (last.kind === 'delete') setMediaVersion(v => v + 1)
      toast('已撤销上次修改', 'success')
    }
    if (replay) {
      // 普通整页恢复只修复定位上下文。仅在原有 30 步历史下限允许重新单撤。
      const canUndo = !nextStack.length && floor.evicted && reprint?.content_html === reprintSourceHtmlRef.current
      replay.source.lost = new Set(last.intactBefore?.lost)
      for (const edit of Object.values(replay.fresh)) {
        const point = replay.source.origins[edit.run].offset + edit.at
        if (!canUndo || replay.source.lost.has(point)) edit.contextOnly = true
        if (edit.parent.has(replay.body)) edit.parent.add(root)
      }
      const slots = replay.source.parents.get(replay.body)
      if (slots) replay.source.parents.set(root, slots)
      reprintOriginsRef.current = replay.source
      while (root.firstChild) root.removeChild(root.firstChild)
      while (replay.body.firstChild) root.appendChild(replay.body.firstChild)
      // 移入正文会重置 Range。即使当前还不能单撤，也要跟踪此后发生的同文输入。
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if (reprintSpans.has(n)) trackReprintText(n)
    } else {
      const restoreSnapshot = (restore: () => void) => {
        if (historyRef.current !== prev || contentRef.current !== root || !isCurrentArticle()) return
        restore()
        finishUndo(saved)
      }
      const readBlocks = (snapshot: DocumentFragment, bodyOnly: boolean) => {
        const copy = snapshot.ownerDocument.createElement('div')
        copy.append(snapshot)
        scrubTransientMarksAfterUndo(copy)
        const unbind = bindSiteBodyOnly(copy, () => bodyOnly)
        try { return extractBlocksFromSiteContent(copy) } finally { unbind() }
      }
      const html = last.manualUndo
        ? last.manualUndo(last.html, restoreSnapshot, stillEdited || nextStack.length ? readBlocks : undefined)
        : last.html
      if (typeof html === 'boolean') return html
      if (html === null) {
        toast('校对位置已变化，已保留当前正文', 'error')
        return false
      }
      root.innerHTML = withoutSiteFlash(html)
    }
    scrubTransientMarksAfterUndo(root)
    ctl?.syncFailedImageMarks?.()
    const unchanged = (replay || last.intactBefore) && sameReprintHtml(root.innerHTML, last.html)
    const intact = sameJob && unchanged && !replay ? last.intactBefore : undefined
    const nextFixes = replay && unchanged ? replay.fresh : intact ? { ...saved } : saved
    const source = reprintOriginsRef.current
    if (intact && source) reprintOriginsRef.current = rebindIntactReprintRuns(root, source, intact, nextFixes)
    if ((intact || replay) && reprintOriginsRef.current) bindReprintBlocks(root, reprintOriginsRef.current, nextFixes)
    if (!stillEdited && !lost && !Object.keys(nextFixes).length && sameReprintHtml(root.innerHTML, reprintOriginsRef.current?.html)) {
      reprintOriginsRef.current = bindReprintSource(root)
    }
    if (!stillEdited && reprint && (replay || !Object.keys(nextFixes).length)) {
      watchReprintWords(root, reprintOriginsRef.current, nextFixes, reprint.article_check?.fixes, ctl?.locateTextFix)
    }
    finishUndo(nextFixes, intact)
    return true
  }, [hasUndoTarget, isCurrentArticle, commitHistory, contentRef, toast, ctl, publishJobId, reprint])

  // 全局 Cmd/Ctrl+Z 撤销（不在输入框或行内输入中时触发）
  useEffect(() => {
    if (!enabled || !canUndo) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.key.toLowerCase() !== 'z') return
      // 切到后台时编辑器仍挂载。不要拦截当前页面的撤销或消耗隐藏稿件的历史。
      if (!contentRef.current || contentRef.current.closest('[hidden]')) return
      const target = event.target as HTMLElement | null
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      if (undoInlineEdit()) event.preventDefault()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [enabled, canUndo, contentRef, undoInlineEdit])

  // 7. AI 校对（自动转载走后端随单下发的 article_check；手动模式复用 ctl.ftCheck）
  const reprintCheckState: CheckState | null = useMemo(() => {
    if (!reprint) return null
    const raw = reprint.article_check
    if (!raw || raw.status === 'off') {
      if (reprint.risk_level === 'block' || reprint.risk_headline || reprint.has_basis) {
        return {
          status: 'done',
          error: '',
          busy: false,
          fixes: [],
          issues: reprint.risk_headline
            ? [{ reason: reprint.risk_headline, evidence: reprint.machine_review_reason || '', block: reprint.risk_level === 'block' }]
            : [],
          notes: [],
          openCount: 0,
        }
      }
      return null
    }
    const fixes: CheckFix[] = (raw.fixes || []).map((f, idx) => ({
      wrong: f.wrong,
      correct: f.correct,
      evidence: f.evidence,
      spot: null,
      done: !!reprintFixesDone[idx],
      fixable: true,
    }))
    const toIssue = (item: { reason: string; evidence: string; level: string }): CheckIssue => ({
      reason: item.reason,
      evidence: item.evidence,
      block: item.level === 'block',
    })
    const issues = (raw.issues || []).map(toIssue)
    const notes = (raw.notes || []).map(toIssue)
    const openCount = fixes.filter(f => !f.done && f.fixable).length
    return {
      status: raw.status,
      error: raw.error || '',
      busy: false,
      fixes,
      issues,
      notes,
      openCount,
    }
  }, [reprint, reprintFixesDone])

  const titleEl = () => scrollRef.current?.querySelector<HTMLElement>('[data-preview-title]') ?? null

  const reprintCheckActions: CheckCardActions | null = useMemo(() => {
    if (!reprint || !reprintCheckState) return null
    return {
      show: (kind, index) => {
        if (kind === 'fixes') {
          const f = reprintCheckState.fixes[index]
          const root = contentRef.current
          if (!f || !root) return
          const done = historyRef.current.reprintFixesDone
          const source = reprintOriginsRef.current
          for (const el of Array.from(root.querySelectorAll<HTMLElement>('.ed-site-flash'))) clearSiteFlash(el)
          const node = done[index]
            ? collectReprintRuns(root, done).runs.flatMap(run => run.spans)
                .find(span => !span.changed && span.locked === done[index])?.node
            : locateReprintEdit(root, f.wrong, f.correct, f.evidence, done, source, ctl?.locateTextFix)?.node
          for (let el = node?.parentNode; el && el !== root; el = el.parentNode) {
            if (/^(?:P|H[2-4]|LI|FIGCAPTION|TD|TH)$/.test(el.nodeName)) {
              flashReprintBlock(el as HTMLElement)
              return
            }
          }
          // 未动过的原稿仍可查看跨段等无法自动修改的提示。改后不去别段反查同词。
          if (!node && !Object.keys(done).length && intactReprintSource(root, source)) {
            scrollAndFlashText(root, titleEl(), f.evidence, f.wrong)
          }
        } else if (kind === 'issues') {
          const item = reprintCheckState.issues[index]
          if (item) scrollAndFlashText(contentRef.current, titleEl(), item.evidence, item.reason)
        } else {
          const item = reprintCheckState.notes[index]
          if (item) scrollAndFlashText(contentRef.current, titleEl(), item.evidence, item.reason)
        }
      },
      fix: index => {
        const f = reprintCheckState.fixes[index]
        const done = historyRef.current.reprintFixesDone
        if (!f || done[index] || !contentRef.current) return
        const prevHtml = contentRef.current.innerHTML
        const replaced = replaceTextInContent(contentRef.current, f.wrong, f.correct, done, f.evidence, reprintOriginsRef.current, ctl?.locateTextFix)
        if (!replaced) {
          toast('正文中未找到该处原文，可能已被修改', 'warning')
          return
        }
        pushUndo(prevHtml, 'proofread', { ...done, [index]: replaced })
        setHasBodyEdited(true)
      },
      fixAll: () => {
        if (!contentRef.current) return
        const prevHtml = contentRef.current.innerHTML
        let changed = 0
        const done = historyRef.current.reprintFixesDone
        const next = { ...done }
        reprintCheckState.fixes.forEach((f, idx) => {
          if (done[idx] || !contentRef.current) return
          const replaced = replaceTextInContent(contentRef.current, f.wrong, f.correct, next, f.evidence, reprintOriginsRef.current, ctl?.locateTextFix)
          if (replaced) {
            changed++
            next[idx] = replaced
          }
        })
        if (!changed) {
          toast('没有可自动替换的错字', 'warning')
          return
        }
        pushUndo(prevHtml, 'proofread', next)
        setHasBodyEdited(true)
        toast(`已改正 ${changed} 处`, 'success')
      },
      undo: index => {
        const done = historyRef.current.reprintFixesDone
        const record = done[index]
        if (!record || !contentRef.current) return
        const prevHtml = contentRef.current.innerHTML
        if (!undoTextInContent(contentRef.current, record, done, reprintOriginsRef.current)) {
          toast('正文已变化，无法单独撤销这处校对，请按修改顺序撤销', 'warning')
          return
        }
        const next = { ...done }
        delete next[index]
        pushUndo(prevHtml, 'proofread', next)
        if (!Object.keys(next).length && !sameReprintHtml(contentRef.current.innerHTML, reprintSourceHtmlRef.current)) {
          hasInlineDomEditRef.current = true
        }
        setHasBodyEdited(hasInlineDomEditRef.current || Object.keys(next).length > 0)
      },
      setNotesOpen: () => {},
    }
  }, [reprint, reprintCheckState, pushUndo, contentRef, toast, ctl])

  const reprintEditable = !reprint || reprint.can_edit
  const checkState = publishJobId !== null ? (reprintEditable ? reprintCheckState : null) : state.ftCheck
  const checkActions = publishJobId !== null ? (reprintEditable ? reprintCheckActions : null) : ctl?.ftCheckActions() ?? null

  const hasBlockRisk = useMemo(() => {
    if (reprint && reprint.risk_level === 'block') return true
    if (checkState?.issues.some(item => item.block)) return true
    return false
  }, [reprint, checkState])

  // 8. 组装当前待提交的草稿载荷
  const buildDraftPayload = useCallback(
    (confirmed = false) => {
      flushInlineEdit(contentRef.current)
      const meta = state.site?.meta
      const sourceType = (state.site?.strategy ?? 'repost') === 'original' ? 0 : 1
      const history = historyRef.current
      const proofreadApplied = Object.keys(history.reprintFixesDone).length
      const manualCompanyCtx =
        !reprint && manualCompanyContextRef.current?.epoch === articleEpochRef.current
          ? manualCompanyContextRef.current
          : null
      const explicitCompanyIds =
        companyDirtyRef.current && companyIdsRef.current !== null ? companyIdsRef.current.slice() : undefined
      return {
        review_version: reprint?.review_version || '',
        title: (meta?.title || state.chrome?.title || '').trim(),
        summary: (meta?.summary || '').trim(),
        cover_url: coverUrl.trim(),
        tags: confirmed && confirmTags !== null ? confirmTags : sanitizePublishTags(meta?.tags || []),
        author: (meta?.author || '').trim(),
        source_name: sourceName.trim(),
        source_type: sourceType,
        source_url: reprint?.source_url || ctl?.currentArticleUrl() || '',
        category_key: categoryKey,
        content_html: stripInternalSiteFooterMarker(withoutSiteFlash(contentRef.current?.innerHTML || '')),
        proofread_applied: proofreadApplied,
        blocks_removed: history.blocksRemoved,
        confirmed,
        ...(explicitCompanyIds !== undefined ? { company_ids: explicitCompanyIds } : {}),
        ...(manualCompanyCtx?.mentions !== undefined ? { company_mentions: manualCompanyCtx.mentions.slice() } : {}),
        ...(manualCompanyCtx?.subjects !== undefined ? { company_subjects: manualCompanyCtx.subjects.slice() } : {}),
      }
    },
    [state.site, state.chrome?.title, reprint, coverUrl, confirmTags, sourceName, categoryKey, contentRef, ctl],
  )

  // 9. 发布前预检 → 二次确认弹窗
  const openPublishConfirm = useCallback(async (retryRisk?: boolean) => {
    if (!enabled || precheckAbort.current) return
    if (submitEpoch.current !== null || submitOutcome?.kind === 'reconciliation') {
      setConfirmOpen(true)
      return
    }
    const forceRetryRisk = retryRisk === true
    const epoch = articleEpochRef.current
    const versionKeyAtStart = reprint ? `${reprint.job_id}:${reprint.review_version}` : ''
    const controller = new AbortController()
    precheckAbort.current = controller
    const active = () =>
      precheckAbort.current === controller &&
      epoch === articleEpochRef.current &&
      (!versionKeyAtStart || lastReprintVersionKeyRef.current === versionKeyAtStart)
    setConfirmOpen(true)
    setPrecheck(null)
    setProgress({ start: Date.now(), steps: [] })
    setPrecheckLoading(true)
    try {
      const url = reprint ? `${BASE}api/foodtalks/reprints/${reprint.job_id}/precheck` : `${BASE}api/foodtalks/manual/precheck`
      const basePayload = buildDraftPayload()
      const payload = forceRetryRisk ? { ...basePayload, retry_risk: true } : basePayload
      const { ok, data } = await postPublishRequest(url, payload, step => {
        if (active()) recordStep(step)
      }, controller.signal)
      if (!active()) return
      if (!ok || !data || typeof data.can_publish !== 'boolean') {
        throw new Error(data?.error || '发布前核对未完成')
      }
      const result = data as PrecheckResult
      const nextLocked = sanitizePublishTags(result.locked_tags || [])
      const nextCompanyOptions = sanitizePublishCompanyOptions(result.company_options)
      const nextCompanyIds =
        companyDirtyRef.current && companyIdsRef.current !== null
          ? sanitizePublishCompanyIds(companyIdsRef.current, nextCompanyOptions)
          : sanitizePublishCompanyIds(result.company_ids, nextCompanyOptions)
      companyOptionsRef.current = nextCompanyOptions
      companyIdsRef.current = nextCompanyIds
      setConfirmCompanyOptions(nextCompanyOptions)
      setConfirmCompanyIds(nextCompanyIds)
      const hasCompanyPayload = result.company_options !== undefined || result.company_ids !== undefined
      setPrecheck(
        hasCompanyPayload
          ? { ...result, company_options: nextCompanyOptions, company_ids: nextCompanyIds }
          : result,
      )
      setLockedTags(nextLocked)
      setConfirmTags(Array.isArray(result.resolved_tags) ? mergeLockedPublishTags(nextLocked, result.resolved_tags) : null)
      setSubmitOutcome(null)
      setProgress(null)
    } catch (err) {
      if (active()) setProgress(prev => prev && ({ ...prev, error: (err as Error).message || '发布前核对失败' }))
    } finally {
      if (active()) {
        precheckAbort.current = null
        setPrecheckLoading(false)
      }
    }
  }, [enabled, submitOutcome?.kind, reprint, buildDraftPayload, recordStep])

  // 10. 确认发布。重复点击与收起后重开只显示同一次提交的进度。
  const confirmPublish = useCallback(async () => {
    if (!enabled || !precheck || precheckAbort.current || submitEpoch.current !== null || submitOutcome?.kind === 'reconciliation') return
    const epoch = articleEpochRef.current
    submitEpoch.current = epoch
    setProgress({ start: Date.now(), steps: [] })
    setPublishing(true)
    setSubmitOutcome(null)
    try {
      const url = reprint ? `${BASE}api/foodtalks/reprints/${reprint.job_id}/publish` : `${BASE}api/foodtalks/manual/publish`
      const { ok, data } = await postPublishRequest(url, buildDraftPayload(true), step => {
        if (epoch === articleEpochRef.current) recordStep(step)
      })
      if (epoch !== articleEpochRef.current) return
      if (!data || (ok && data.stage !== 'published')) throw new Error('未收到发布结果')
      if (!ok) {
        if (data?.job && reprint) {
          const nextJob = data.job as ReprintJobView
          if (nextJob.job_id !== reprint.job_id || nextJob.review_version !== reprint.review_version) {
            lastReprintVersionKeyRef.current = `${nextJob.job_id}:${nextJob.review_version}`
            resetCompanySelection()
            setPrecheck(prev => (prev ? { ...prev, company_options: undefined, company_ids: undefined } : prev))
          }
          setReprint(nextJob)
        }
        const stage =
          typeof data?.stage === 'string'
            ? data.stage
            : typeof data?.job?.stage === 'string'
              ? data.job.stage
              : ''
        const jobId =
          typeof data?.job_id === 'number'
            ? data.job_id
            : typeof data?.job?.job_id === 'number'
              ? data.job.job_id
              : undefined
        const foodtalksNewsId =
          typeof data?.foodtalks_news_id === 'number'
            ? data.foodtalks_news_id
            : typeof data?.job?.foodtalks_news_id === 'number'
              ? data.job.foodtalks_news_id
              : undefined
        const reconciliation = isReconciliationStage(stage)
        const message =
          (typeof data?.error === 'string' && data.error.trim()) ||
          (reconciliation
            ? '发布请求已送出但官网状态未确认，请先前往 FoodTalks 后台核实，避免重复发布'
            : '发布失败，请核对提示后重试')
        setSubmitOutcome({
          kind: reconciliation ? 'reconciliation' : 'error',
          message,
          stage: stage || undefined,
          jobId,
          foodtalksNewsId,
        })
        // 弹窗仍打开时结果已持久展示在弹窗内，避免再弹重复红色浮条遮挡标题；若在途已关窗则仍需浮条反馈，防止吞掉结果。
        if (!confirmOpenRef.current) {
          toast(message, 'error')
        }
        return
      }
      if (reprint) {
        setReprint(data as ReprintJobView)
      } else {
        setManualPublished(data as ManualPublishedInfo)
      }
      setSubmitOutcome(null)
      setConfirmOpen(false)
      toast('已成功发布到 FoodTalks', 'success')
    } catch {
      if (epoch !== articleEpochRef.current) return
      const message = '未收到完整的发布结果，请先到 FoodTalks 后台按标题核实，避免重复发布'
      setSubmitOutcome({ kind: 'reconciliation', message })
      if (!confirmOpenRef.current) {
        toast(message, 'error')
      }
    } finally {
      if (epoch === articleEpochRef.current) {
        submitEpoch.current = null
        setProgress(null)
        setPublishing(false)
      }
    }
  }, [enabled, precheck, submitOutcome?.kind, reprint, buildDraftPayload, toast, recordStep, resetCompanySelection])

  // 10b. 标为不发（自动转载待审单，提交后后端原子落盘并原位刷新飞书原卡）
  const confirmReject = useCallback(
    async (reason: string, note: string) => {
      if (!enabled || !reprint || rejecting) return
      const cleanedNote = note.trim().replace(/\s+/g, ' ')
      if (!isValidRejectNote(cleanedNote)) {
        toast('请写明具体不发原因，最多 300 字，例如数据已过期或哪篇稿件已报道', 'error')
        return
      }
      setRejecting(true)
      try {
        const res = await authFetch(`${BASE}api/foodtalks/reprints/${reprint.job_id}/reject`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            review_version: reprint.review_version,
            reason,
            reject_note: cleanedNote,
          }),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data) {
          if (data?.job) setReprint(data.job as ReprintJobView)
          toast(data?.error || '标为不发未成功，请核对后重试', 'error')
          return
        }
        setReprint(data as ReprintJobView)
        setRejectOpen(false)
        toast('已标为不发，群卡片将同步更新', 'success')
      } catch (err) {
        toast((err as Error)?.message || '标为不发请求失败', 'error')
      } finally {
        setRejecting(false)
      }
    },
    [enabled, reprint, rejecting, toast],
  )

  // 11. 8 小时内下线
  const confirmUnpublish = useCallback(
    async (reason: string) => {
      if (unpublishing) return
      const targetUrl = reprint
        ? `${BASE}api/foodtalks/reprints/${reprint.job_id}/unpublish`
        : manualPublished
          ? `${BASE}api/foodtalks/manual/${manualPublished.job_id}/unpublish`
          : ''
      if (!targetUrl) return
      setUnpublishing(true)
      try {
        const res = await authFetch(targetUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            lifecycle_version: reprint?.lifecycle_version || manualPublished?.lifecycle_version || '',
            reason,
          }),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok || !data) {
          if (data?.job && reprint) setReprint(data.job as ReprintJobView)
          toast(data?.error || '下线未成功，请核对官网状态', 'error')
          return
        }
        if (reprint) {
          setReprint(data as ReprintJobView)
        } else if (manualPublished) {
          setManualPublished({ ...manualPublished, stage: 'offline', can_unpublish: false })
        }
        setUnpublishOpen(false)
        toast('文章已下线', 'success')
      } catch (err) {
        toast((err as Error)?.message || '下线失败', 'error')
      } finally {
        setUnpublishing(false)
      }
    },
    [unpublishing, reprint, manualPublished, toast],
  )

  // 同站换版还会由 controller 直接提取此容器。容器跨稿复用，取块时再判断当前稿是否为纯正文。
  useEffect(() => {
    const root = contentRef.current
    if (!ctl || channel !== 'ft' || !root) return
    return bindSiteBodyOnly(root, () => ctl.store.get().chrome?.bodyOnly === true)
  }, [ctl, channel, contentRef])

  // 12. 登记跨渠道切账号的外部文章源：自动转载定稿（?publish_job=<id>）和 FoodTalks 预览轻编辑切去公众号时不清空，直接按目标规范重排。
  const transferRef = useRef({
    reprint,
    hasBodyEdited,
    coverUrl,
    sourceName,
    siteMeta: state.site?.meta ?? null,
    siteStrategy: state.site?.strategy ?? 'repost',
    chromeTitle: state.chrome?.title || '',
  })
  transferRef.current = {
    reprint,
    hasBodyEdited,
    coverUrl,
    sourceName,
    siteMeta: state.site?.meta ?? null,
    siteStrategy: state.site?.strategy ?? 'repost',
    chromeTitle: state.chrome?.title || '',
  }

  useEffect(() => {
    if (!ctl || channel !== 'ft') return
    const provide = (): ExternalArticleSnapshot => {
      const cur = transferRef.current
      const isReprintMode = publishJobId !== null
      flushInlineEdit(contentRef.current)
      const hasInlineEdit = () =>
        hasInlineDomEditRef.current ||
        (isReprintMode && reprintOriginsRef.current !== null && contentRef.current !== null &&
          !Object.keys(historyRef.current.reprintFixesDone).length &&
          !sameReprintHtml(contentRef.current.innerHTML, reprintOriginsRef.current.html)) ||
        historyRef.current.undoStack.some(item => item.kind === 'text' || item.kind === 'delete')
      return {
        isReprintMode,
        // 已完成的校对也要让控制器优先选用外部稿件，是否能复用原块另行判断。
        hasBodyEdited: hasInlineEdit() || (isReprintMode && Object.keys(historyRef.current.reprintFixesDone).length > 0),
        buildInput: () => {
          const contentEl = contentRef.current
          flushInlineEdit(contentEl)
          const editedNow = hasInlineEdit()

          if (isReprintMode) {
            const job = cur.reprint
            if (!job) return null
            const title = (cur.siteMeta?.title || job.title || '').trim()
            const author = (cur.siteMeta?.author || job.author || '').trim()
            const digest = (cur.siteMeta?.summary || job.source_digest || job.summary || '').trim()
            const srcName = (cur.sourceName || job.source_name || '').trim()
            const strategy = cur.siteStrategy || (job.source_type === 0 ? 'original' : 'repost')
            const isRepost = strategy === 'repost'
            const provenance = job.provenance
              ? {
                  original: strategy === 'original',
                  ...(strategy === 'repost' && (srcName || job.provenance.source) ? { source: srcName || job.provenance.source } : {}),
                }
              : { original: !isRepost, ...(isRepost && srcName ? { source: srcName } : {}) }

            const done = historyRef.current.reprintFixesDone
            const fixes = (job.article_check?.fixes || [])
              .filter((f, idx) => done[idx]?.wrong === f.wrong && done[idx].correct === f.correct)
              .map(({ wrong, correct, evidence }) => ({ wrong, correct, evidence }))
            const canUseRawBlocks =
              !editedNow && Array.isArray(job.blocks) && job.blocks.length > 0 &&
              fixes.length === Object.keys(done).length &&
              canReplayReprintFixes(job.content_html ?? reprintSourceHtmlRef.current, contentEl, fixes, ctl.fixHtmlLines, job.blocks)
            if (!canUseRawBlocks && !contentEl) return null
            const blocks = canUseRawBlocks ? job.blocks!.slice() : extractBlocksFromSiteContent(contentEl)
            if (!blocks.length) return null
            const appliedFixes = canUseRawBlocks ? fixes : []

            const payload: Json = {
              title,
              blocks,
              ...(job.source_url ? { source: job.source_url } : {}),
              ...(srcName ? { source_name: srcName } : {}),
              ...(author ? { byline: author } : {}),
              provenance,
              ...(cur.coverUrl || job.cover_url ? { cover_url: cur.coverUrl || job.cover_url } : {}),
              ...(digest ? { digest } : {}),
              ...(job.original_source_url ? { original_source_url: job.original_source_url } : {}),
              ...(job.original_title ? { original_title: job.original_title } : {}),
            }
            return {
              input: {
                kind: 'blocks',
                payload,
                isRepost,
                manualStrategy: strategy,
                title,
                displayName: title,
                sourceIsDocx: false,
                bodyOnly: false,
                ...(appliedFixes.length > 0 ? { textFixes: appliedFixes } : {}),
              },
              rawUrlBlocks: blocks.slice(),
              sourceUrl: job.source_url || '',
              inputText: job.source_url || '',
            }
          }

          if (!editedNow) return null
          const blocks = extractBlocksFromSiteContent(contentEl)
          if (!blocks.length) return null
          const session = ctl.articleSession()
          const prevInput = session?.input
          const prevPayload = prevInput?.payload && typeof prevInput.payload === 'object' ? prevInput.payload : null
          const title = (cur.siteMeta?.title || cur.chromeTitle || prevInput?.title || '').trim()
          const hasExplicitSiteAuthor =
            typeof session?.result?.articleMeta?.author === 'string' ||
            typeof session?.articleMeta?.author === 'string'
          const author = (cur.siteMeta?.author || (hasExplicitSiteAuthor ? '' : prevPayload?.byline) || '').trim()
          const srcName = (cur.sourceName || prevPayload?.source_name || '').trim()
          const sourceUrl = ctl.currentArticleUrl() || (typeof prevPayload?.source === 'string' ? prevPayload.source : '')
          const strategy = cur.siteStrategy
          const isRepost = strategy === 'repost'
          const payload: Json = {
            title,
            blocks,
            ...(sourceUrl ? { source: sourceUrl } : {}),
            ...(srcName ? { source_name: srcName } : {}),
            ...(author ? { byline: author } : {}),
            provenance: { original: !isRepost, ...(isRepost && srcName ? { source: srcName } : {}) },
            ...(cur.coverUrl || prevPayload?.cover_url ? { cover_url: cur.coverUrl || prevPayload?.cover_url } : {}),
            ...(cur.siteMeta?.summary || prevPayload?.digest ? { digest: cur.siteMeta?.summary || prevPayload?.digest } : {}),
          }
          return {
            input: {
              kind: 'blocks',
              payload,
              isRepost,
              manualStrategy: strategy,
              title,
              displayName: String(prevInput?.displayName || title),
              sourceIsDocx: false,
              bodyOnly: !!prevInput?.bodyOnly,
            },
            rawUrlBlocks: blocks.slice(),
            sourceUrl,
            inputText: sourceUrl,
          }
        },
      }
    }
    ctl.setExternalArticleSource?.(provide)
    return () => {
      ctl.setExternalArticleSource?.(null)
    }
  }, [ctl, channel, publishJobId, contentRef])

  // 13. 复制正文（自动转载或有原地轻编辑改动时走引擎受控编辑复制口，保留改动并套用本篇最新图片映射与转存门禁）
  const copyCurrentRich = useCallback(async () => {
    if (!ctl) return
    const contentEl = contentRef.current
    flushInlineEdit(contentEl)
    if (reprint || hasBodyEdited || hasInlineDomEditRef.current) {
      const result = await ctl.copyRichHtml(contentEl ?? '')
      if (result === true || (typeof result === 'object' && result !== null && result.ok)) {
        showFoodTalksCopiedToast()
      } else if (typeof result === 'object' && result !== null && result.blocked) {
        if (result.reason !== 'stale' && result.message) toast(result.message, 'warning')
      } else {
        const message = typeof result === 'object' && result !== null && result.message ? result.message : '复制失败，请重试'
        toast(message, 'error')
      }
      return
    }
    ctl.copy()
  }, [ctl, reprint, hasBodyEdited, contentRef, toast])

  const publishedUrl = useMemo(() => {
    if (reprint && reprint.stage === 'published' && reprint.article_url) return reprint.article_url
    if (manualPublished && manualPublished.stage === 'published' && manualPublished.article_url) return manualPublished.article_url
    return ''
  }, [reprint, manualPublished])

  const canUnpublish = useMemo(() => {
    if (reprint) return reprint.stage === 'published' && reprint.can_unpublish
    if (manualPublished) return manualPublished.stage === 'published' && manualPublished.can_unpublish
    return false
  }, [reprint, manualPublished])

  const canInlineEdit = useMemo(() => {
    if (!enabled || !hasArticle) return false
    if (reprint) return reprint.can_edit
    if (manualPublished && manualPublished.stage === 'published') return false
    return true
  }, [enabled, hasArticle, reprint, manualPublished])

  const reprintStatusNote = useMemo(() => {
    if (!reprint || reprint.stage === 'awaiting_review') return ''
    switch (reprint.stage) {
      case 'published':
        return ''
      case 'rejected':
        return formatReprintRejectedNote(reprint, metaInfo?.reject_reasons)
      case 'offline':
        return '这篇稿件已从 FoodTalks 下线'
      case 'superseded_duplicate':
        return 'FoodTalks 已有重复文章，本任务已自动关闭'
      default:
        return reprint.error || `当前状态：${reprint.stage}`
    }
  }, [reprint, metaInfo?.reject_reasons])

  return {
    enabled,
    noPermissionForJob,
    isReprintMode: publishJobId !== null,
    reprintJobId: publishJobId,
    reprintLoading,
    reprintError,
    reprint,
    manualPublished,
    metaInfo,
    coverUrl,
    candidateImages,
    categoryKey,
    sourceName,
    setCoverUrl,
    uploadCoverFile,
    coverUploading,
    setCategoryKey,
    setSourceName,
    publishTags: confirmTags,
    lockedPublishTags: lockedTags,
    setPublishTags,
    searchPublishTags,
    publishCompanyOptions: confirmCompanyOptions,
    publishCompanyIds: confirmCompanyIds,
    setPublishCompanyIds,
    canInlineEdit,
    hasBodyEdited,
    hasBlockRisk,
    checkState,
    checkActions,
    recordInlineEdit,
    undoInlineEdit,
    canUndo,
    proofreadAppliedCount: Object.keys(reprintFixesDone).length,
    blocksRemovedCount: blocksRemoved,
    progress,
    precheckLoading,
    confirmOpen,
    precheck,
    publishing,
    publishSubmitOutcome: submitOutcome,
    openPublishConfirm,
    closePublishConfirm: () => {
      cancelPendingCoverUpload()
      confirmOpenRef.current = false
      setConfirmOpen(false)
      if (submitEpoch.current !== null) return
      resetProgress()
      setConfirmTags(null)
      setLockedTags([])
      setSubmitOutcome(prev => (prev?.kind === 'reconciliation' ? prev : null))
    },
    confirmPublish,
    rejectOpen,
    rejecting,
    openRejectModal: () => setRejectOpen(true),
    closeRejectModal: () => setRejectOpen(false),
    confirmReject,
    unpublishOpen,
    unpublishing,
    openUnpublishModal: () => setUnpublishOpen(true),
    closeUnpublishModal: () => setUnpublishOpen(false),
    confirmUnpublish,
    copyCurrentRich,
    publishedUrl,
    canUnpublish,
    reprintStatusNote,
  }
}
