import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { autoUpdate, computePosition, flip, offset, shift, size as sizeMiddleware } from '@floating-ui/dom'
import {
  Button,
  Checkbox,
  Drawer,
  Empty,
  EntityTag,
  Form,
  FormItem,
  Icons,
  Input,
  List,
  ListEmpty,
  ListItem,
  Loading,
  Modal,
  Notice,
  RadioCardGroup,
  Select,
  SpinIcon,
  Tag,
  Textarea,
  Upload,
} from 'lark-design'
import { PublishProgressPanel } from './PublishProgressPanel'
import type { SiteMeta, SiteStrategy } from './site'
import {
  MAX_PUBLISH_COMPANIES,
  MAX_PUBLISH_TAGS,
  isValidRejectNote,
  mergeLockedPublishTags,
  normalizePublishCompanyKey,
  normalizePublishTagKey,
  sanitizePublishCompanyIds,
  sanitizePublishCompanyOptions,
  sanitizePublishTags,
  type PrecheckResult,
  type PublishCompanyOption,
  type PublishTagOption,
  type SitePublishController,
} from './site-publish'

// FoodTalks 编辑器弹窗集合：发布设置与确认弹窗（封面移入/轻点更换与上传、分类/来源/标签库直改 + 带真名头像审核人）、自动转载不发弹窗、8 小时内下线弹窗。

const RISK_INCOMPLETE_RE = /风险检查未完成|AI\s*校对未完成|校对未完成|未经.*自动核对/
const DEFAULT_RISK_INCOMPLETE_WARNING = '正文风险检查未完成，本次未经自动核对，请人工通读全文后再决定是否发布。'

export function isPrecheckRiskIncomplete(precheck: PrecheckResult | null | undefined): boolean {
  if (!precheck) return false
  if (precheck.article_check?.status === 'failed') return true
  if (precheck.risk_incomplete === true) return true
  const level = (precheck.risk_level || '').trim()
  if (level && level !== 'pass' && level !== 'warning' && level !== 'block') return true
  return (precheck.warnings || []).some(msg => RISK_INCOMPLETE_RE.test(msg))
}

export function buildPrecheckWarnings(precheck: PrecheckResult | null | undefined): {
  items: string[]
  riskIncomplete: boolean
} {
  if (!precheck) return { items: [], riskIncomplete: false }
  const riskIncomplete = isPrecheckRiskIncomplete(precheck)
  const unresolvedProofread = precheck.unresolved_proofread || 0
  const items: string[] = []
  const seen = new Set<string>()
  let addedIncomplete = false

  const pushUnique = (raw: string) => {
    const msg = String(raw || '').trim()
    if (!msg || seen.has(msg)) return
    if (RISK_INCOMPLETE_RE.test(msg)) {
      if (addedIncomplete) return
      addedIncomplete = true
    }
    seen.add(msg)
    items.push(msg)
  }

  if (unresolvedProofread > 0) {
    pushUnique(`还有 ${unresolvedProofread} 处 AI 校对错字提醒未改正，确认无误可直接发布`)
  }
  for (const w of precheck.warnings || []) {
    pushUnique(w)
  }
  if (riskIncomplete && !addedIncomplete) {
    pushUnique(precheck.article_check?.error || DEFAULT_RISK_INCOMPLETE_WARNING)
  }
  return { items, riskIncomplete }
}

const FALLBACK_CATEGORIES = [
  { key: '52,58', label: '独家专栏 / 有料', primary_id: 52, ids: [52, 58] },
  { key: '53', label: '食品新闻', primary_id: 53, ids: [53] },
  { key: '53,74', label: '食品新闻 / 热点解读', primary_id: 53, ids: [53, 74] },
  { key: '55,93', label: '行业趋势', primary_id: 55, ids: [55, 93] },
  { key: '55,92', label: '独家报道', primary_id: 55, ids: [55, 92] },
]

export function SitePublishModals({
  publish,
  meta,
  strategy,
  mobile = false,
}: {
  publish: SitePublishController
  meta: SiteMeta
  strategy: SiteStrategy
  mobile?: boolean
}) {
  return (
    <>
      {publish.confirmOpen && (publish.progress
        ? <PublishProgressPanel publish={publish} progress={publish.progress} mobile={mobile} strategy={strategy} />
        : <PublishConfirmModal publish={publish} meta={meta} strategy={strategy} mobile={mobile} />)}
      {publish.rejectOpen && <RejectModal publish={publish} mobile={mobile} />}
      {publish.unpublishOpen && <UnpublishModal publish={publish} />}
    </>
  )
}

function CoverFrame({
  src,
  broken,
  onError,
  missing,
  uploading,
  active,
}: {
  src: string
  broken: boolean
  onError: () => void
  missing: boolean
  uploading: boolean
  active: boolean
}) {
  const uploadingVeil = uploading && (
    <div className="ed-pub-cover-uploading" aria-live="polite">
      <SpinIcon className="ed-pub-cover-spin" />
      <span>上传中</span>
    </div>
  )

  if (!src) {
    return (
      <div
        className={[
          'ed-pub-cover ed-pub-cover--empty',
          missing ? 'is-missing' : '',
          active ? 'is-active' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        role="img"
        aria-label="未设封面"
      >
        <Icons.Image />
        <span className="ed-pub-cover-caption">未设封面</span>
        {uploadingVeil}
      </div>
    )
  }
  if (broken) {
    return (
      <div
        className={active ? 'ed-pub-cover ed-pub-cover--broken is-active' : 'ed-pub-cover ed-pub-cover--broken'}
        role="img"
        aria-label="封面加载失败"
      >
        <Icons.Image />
        <span className="ed-pub-cover-caption">加载失败</span>
        {uploadingVeil}
      </div>
    )
  }
  return (
    <div className={active ? 'ed-pub-cover is-active' : 'ed-pub-cover'}>
      <img key={src} className="ed-pub-cover-img" src={src} alt="文章封面" onError={onError} />
      {uploadingVeil}
    </div>
  )
}

function CandidateThumb({ url, index }: { url: string; index: number }) {
  const [failedUrl, setFailedUrl] = useState('')
  if (failedUrl === url) {
    return (
      <div className="ed-pub-candidate ed-pub-candidate--broken" role="img" aria-label={`候选封面 ${index + 1} 加载失败`}>
        <Icons.Image />
        <span>加载失败</span>
      </div>
    )
  }
  return (
    <div className="ed-pub-candidate">
      <img key={url} src={url} alt={`候选封面 ${index + 1}`} loading="lazy" onError={() => setFailedUrl(url)} />
    </div>
  )
}

function AlertItems({ items }: { items: string[] }) {
  if (items.length === 1) return <div className="ed-pub-alert-single">{items[0]}</div>
  return (
    <ul className="ed-pub-alert-list">
      {items.map((item, i) => (
        <li key={i}>{item}</li>
      ))}
    </ul>
  )
}

function ConfirmChip({
  label,
  labelTitle,
  removeLabel,
  color = 'neutral',
  className,
  onRemove,
}: {
  label: string
  labelTitle?: string
  removeLabel?: string
  color?: 'neutral' | 'blue'
  className?: string
  onRemove?: () => void
}) {
  const closeText = removeLabel ?? `删除${label}`
  return (
    <Tag
      size="sm"
      color={color}
      className={['ed-pub-chip', onRemove ? 'ed-pub-chip--closable' : '', className].filter(Boolean).join(' ')}
    >
      <span className="ed-pub-chip-label" title={labelTitle ?? label}>
        {label}
      </span>
      {onRemove && (
        <Button
          variant="icon"
          size="xs"
          icon={<Icons.Close />}
          className="ed-pub-chip-close lark-tag__close-icon"
          aria-label={closeText}
          tooltip={closeText}
          onMouseDown={event => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={event => {
            event.stopPropagation()
            onRemove()
          }}
        />
      )}
    </Tag>
  )
}

function PublishTagEditor({
  tags,
  lockedTags,
  onChange,
  searchTags,
  open,
  onOpenChange,
  mobile,
}: {
  tags: string[]
  lockedTags: string[]
  onChange: (next: string[]) => void
  searchTags?: (query: string, signal?: AbortSignal) => Promise<PublishTagOption[]>
  open: boolean
  onOpenChange: (next: boolean) => void
  mobile: boolean
}) {
  const [query, setQuery] = useState('')
  const [settledQuery, setSettledQuery] = useState<string | null>(null)
  const [options, setOptions] = useState<PublishTagOption[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [feedback, setFeedback] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const [focused, setFocused] = useState(false)
  const [popupStyle, setPopupStyle] = useState<CSSProperties>({ left: 0, top: 0, visibility: 'hidden' })

  const fieldRef = useRef<HTMLDivElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const listWrapRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<(HTMLDivElement | null)[]>([])
  const composingRef = useRef(false)
  const searchSeqRef = useRef(0)
  const latestQueryRef = useRef('')
  const debounceTimerRef = useRef<number | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const selectedKeys = new Set(tags.map(normalizePublishTagKey))
  const lockedKeys = new Set(lockedTags.map(normalizePublishTagKey))
  const atLimit = tags.length >= MAX_PUBLISH_TAGS
  const currentQueryNorm = normalizePublishTagKey(query)
  const resultsCurrent = !searching && settledQuery === currentQueryNorm

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  const runSearch = useCallback(
    async (rawQuery: string) => {
      clearDebounce()
      const trimmed = rawQuery.trim()
      const expectedNorm = normalizePublishTagKey(trimmed)
      if (!searchTags) {
        setOptions([])
        setSettledQuery(null)
        setActiveIndex(-1)
        setSearching(false)
        setSearchError('FoodTalks 标签库暂不可用，请稍后重试')
        return
      }
      abortRef.current?.abort()
      const controller = typeof AbortController === 'function' ? new AbortController() : null
      abortRef.current = controller
      const seq = ++searchSeqRef.current
      setSearching(true)
      setSearchError('')
      setSettledQuery(null)
      setOptions([])
      setActiveIndex(-1)
      try {
        const res = await searchTags(trimmed, controller?.signal)
        if (seq !== searchSeqRef.current || controller?.signal.aborted) return
        if (expectedNorm !== normalizePublishTagKey(latestQueryRef.current)) return
        setOptions(res)
        setSettledQuery(expectedNorm)
        setActiveIndex(-1)
        setFeedback('')
      } catch (err) {
        if (seq !== searchSeqRef.current || controller?.signal.aborted) return
        if ((err as { name?: string })?.name === 'AbortError') return
        if (expectedNorm !== normalizePublishTagKey(latestQueryRef.current)) return
        setOptions([])
        setSettledQuery(null)
        setActiveIndex(-1)
        setFeedback('')
        setSearchError((err as Error)?.message || 'FoodTalks 标签库暂不可用，请稍后重试')
      } finally {
        if (seq === searchSeqRef.current) setSearching(false)
      }
    },
    [clearDebounce, searchTags],
  )

  const scheduleSearch = useCallback(
    (rawQuery: string, delayMs: number) => {
      clearDebounce()
      abortRef.current?.abort()
      searchSeqRef.current++
      setSearching(true)
      setSearchError('')
      setSettledQuery(null)
      setOptions([])
      setActiveIndex(-1)
      if (delayMs <= 0) {
        void runSearch(rawQuery)
        return
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null
        void runSearch(rawQuery)
      }, delayMs)
    },
    [clearDebounce, runSearch],
  )

  // 打开下拉时立即按当前输入拉一次候选；关闭时中止请求并重置状态，避免残留旧结果与旧输入。
  useEffect(() => {
    if (!open) {
      clearDebounce()
      abortRef.current?.abort()
      abortRef.current = null
      searchSeqRef.current++
      latestQueryRef.current = ''
      setQuery('')
      setSettledQuery(null)
      setOptions([])
      setSearching(false)
      setSearchError('')
      setFeedback('')
      setActiveIndex(-1)
      return
    }
    scheduleSearch(latestQueryRef.current, 0)
  }, [open, clearDebounce, scheduleSearch])

  useEffect(
    () => () => {
      clearDebounce()
      abortRef.current?.abort()
    },
    [clearDebounce],
  )

  // 点击外部收起悬浮候选下拉，不误关发布确认主弹窗。
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (fieldRef.current?.contains(target) || dropdownRef.current?.contains(target)) return
      onOpenChange(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open, onOpenChange])

  // 手机端软键盘弹出或可视高度收缩时，把完整标签输入区滚进抽屉正文可视区（底部留 10px，避免下边框被底栏压住）。
  const scrollFieldIntoView = useCallback(() => {
    if (!mobile) return
    const field = fieldRef.current
    if (!field) return
    let scroller: HTMLElement | null = field.parentElement
    while (scroller) {
      const oy = window.getComputedStyle(scroller).overflowY
      if ((oy === 'auto' || oy === 'scroll') && scroller.scrollHeight > scroller.clientHeight) break
      scroller = scroller.parentElement
    }
    if (!scroller) {
      field.scrollIntoView?.({ block: 'nearest' })
      return
    }
    const sRect = scroller.getBoundingClientRect()
    const fRect = field.getBoundingClientRect()
    const pad = 10
    if (fRect.bottom > sRect.bottom - pad) {
      scroller.scrollTop += Math.ceil(fRect.bottom - (sRect.bottom - pad))
    } else if (fRect.top < sRect.top + pad) {
      scroller.scrollTop -= Math.ceil(sRect.top + pad - fRect.top)
    }
  }, [mobile])

  // 悬浮定位（Portal 到 body，绝不撑高弹窗或裁切下方审核人；手机端优先向上展开并随可视高度变化自动滚入输入框、收紧菜单高度）。
  useLayoutEffect(() => {
    if (!open) return
    const reference = fieldRef.current
    const floating = dropdownRef.current
    if (!reference || !floating) return
    let alive = true
    let rafId: number | null = null
    const computePadding = () => {
      const vv = window.visualViewport
      let topInset = vv ? Math.max(8, Math.round(vv.offsetTop) + 8) : 8
      const keyboardInset = vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0
      let bottomBase = 12
      if (mobile) {
        const drawerWrap = reference.closest('.lark-drawer__content__wrapper')
        const drawerFoot = drawerWrap?.querySelector<HTMLElement>('.lark-drawer__footer')
        const footH = drawerFoot ? Math.round(drawerFoot.getBoundingClientRect().height) : 68
        bottomBase = Math.max(76, footH + 10)
        const drawerHead = drawerWrap?.querySelector<HTMLElement>('.lark-drawer__header')
        if (drawerHead) {
          const headBottom = Math.round(drawerHead.getBoundingClientRect().bottom)
          const refTop = Math.round(reference.getBoundingClientRect().top)
          if (refTop - headBottom >= 120) {
            topInset = Math.max(topInset, headBottom + 4)
          }
        }
      }
      return { top: topInset, left: 8, right: 8, bottom: bottomBase + keyboardInset }
    }
    const update = () => {
      const padding = computePadding()
      void computePosition(reference, floating, {
        placement: mobile ? 'top-start' : 'bottom-start',
        strategy: 'fixed',
        middleware: [
          offset(4),
          flip({ padding, fallbackPlacements: mobile ? ['bottom-start'] : ['top-start'] }),
          shift({ padding }),
          sizeMiddleware({
            padding,
            apply({ availableHeight, rects }) {
              if (!alive) return
              const maxH = Math.max(64, Math.min(mobile ? 216 : 240, Math.floor(availableHeight)))
              floating.style.setProperty('--ed-tag-drop-max-h', `${maxH}px`)
              floating.style.width = `${Math.round(rects.reference.width)}px`
            },
          }),
        ],
      }).then(({ x, y }) => {
        if (!alive) return
        setPopupStyle({ left: Math.round(x), top: Math.round(y), visibility: 'visible' })
      })
    }
    const handleViewportChange = () => {
      if (!alive) return
      if (mobile) scrollFieldIntoView()
      update()
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        if (!alive) return
        if (mobile) scrollFieldIntoView()
        update()
      })
    }
    if (mobile) scrollFieldIntoView()
    const stop = autoUpdate(reference, floating, update)
    const vv = window.visualViewport
    window.addEventListener('resize', handleViewportChange)
    vv?.addEventListener('resize', handleViewportChange)
    vv?.addEventListener('scroll', handleViewportChange)
    return () => {
      alive = false
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      stop()
      window.removeEventListener('resize', handleViewportChange)
      vv?.removeEventListener('resize', handleViewportChange)
      vv?.removeEventListener('scroll', handleViewportChange)
    }
  }, [open, mobile, scrollFieldIntoView, tags.length, options.length, feedback, searchError])

  // 方向键切换高亮项时自动把当前项滚进列表可视区，同时保持搜索框焦点。
  useEffect(() => {
    if (!open || activeIndex < 0) return
    const wrap = listWrapRef.current
    const item = itemRefs.current[activeIndex]
    if (!wrap || !item) return
    const itemTop = item.offsetTop
    const itemBottom = itemTop + item.offsetHeight
    const viewTop = wrap.scrollTop
    const viewBottom = viewTop + wrap.clientHeight
    if (itemTop < viewTop) {
      wrap.scrollTop = itemTop
    } else if (itemBottom > viewBottom) {
      wrap.scrollTop = itemBottom - wrap.clientHeight
    }
  }, [open, activeIndex])

  const focusSearchInput = () => {
    const inputEl = fieldRef.current?.querySelector<HTMLInputElement>('input')
    inputEl?.focus()
  }

  const removeTag = (target: string) => {
    const key = normalizePublishTagKey(target)
    if (lockedKeys.has(key)) return
    onChange(mergeLockedPublishTags(lockedTags, tags.filter(t => normalizePublishTagKey(t) !== key)))
    setFeedback('')
  }

  const addTag = (name: string) => {
    const key = normalizePublishTagKey(name)
    if (!key) return
    if (selectedKeys.has(key)) {
      setFeedback(`「${name}」已在当前标签中`)
      return
    }
    if (tags.length >= MAX_PUBLISH_TAGS) {
      setFeedback(`最多选 ${MAX_PUBLISH_TAGS} 个标签，请先移除一个再添加`)
      return
    }
    const next = mergeLockedPublishTags(lockedTags, [...tags, name])
    onChange(next)
    setFeedback('')
    latestQueryRef.current = ''
    setQuery('')
    setActiveIndex(-1)
    if (next.length >= MAX_PUBLISH_TAGS) {
      onOpenChange(false)
    } else if (open) {
      scheduleSearch('', 0)
    }
  }

  const handleCandidateClick = (name: string) => {
    const key = normalizePublishTagKey(name)
    if (!key) return
    if (lockedKeys.has(key)) {
      setFeedback(`「${name}」为本文自动附带标签，不可移除`)
      return
    }
    if (selectedKeys.has(key)) {
      removeTag(name)
      return
    }
    addTag(name)
  }

  const handleQueryChange = (val: string) => {
    latestQueryRef.current = val
    setQuery(val)
    setFeedback('')
    if (mobile) {
      requestAnimationFrame(() => scrollFieldIntoView())
    }
    if (!open) {
      onOpenChange(true)
      return
    }
    scheduleSearch(val, 160)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return

    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) {
        onOpenChange(true)
        return
      }
      if (!resultsCurrent || options.length === 0) return
      setActiveIndex(prev => (prev + 1) % options.length)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open || !resultsCurrent || options.length === 0) return
      setActiveIndex(prev => (prev <= 0 ? options.length - 1 : prev - 1))
      return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()

    const trimmed = query.trim()
    const norm = normalizePublishTagKey(trimmed)

    // 新输入仍在防抖或请求在途时，绝不使用旧候选或旧高亮索引提交；立即发起当前查询并提示等待。
    if (!open) {
      onOpenChange(true)
      return
    }
    if (!resultsCurrent) {
      if (debounceTimerRef.current !== null) {
        void runSearch(trimmed)
      }
      setFeedback('正在查询 FoodTalks 标签库，请稍候从候选列表选择')
      return
    }

    // 方向键已选中当前有效候选：按回车只做添加，绝不误删已选标签。
    if (activeIndex >= 0 && activeIndex < options.length) {
      addTag(options[activeIndex].name)
      return
    }
    if (!trimmed) return

    if (selectedKeys.has(norm)) {
      setFeedback(`「${trimmed}」已在当前标签中`)
      return
    }
    const exact = options.find(opt => normalizePublishTagKey(opt.name) === norm)
    if (exact) {
      addTag(exact.name)
      return
    }
    if (searchError) {
      setFeedback(searchError)
      return
    }
    setFeedback(
      options.length > 0
        ? `「${trimmed}」不在 FoodTalks 标签库中，不会新建标签，请从下方已有标签选择`
        : `标签库中没有「${trimmed}」，发布时不会新建标签`,
    )
  }

  const handleInputFocus = () => {
    setFocused(true)
    if (!open) onOpenChange(true)
    if (mobile) {
      requestAnimationFrame(() => scrollFieldIntoView())
    }
  }

  const placeholder =
    tags.length === 0
      ? '无标签，输入搜索已有标签'
      : atLimit
        ? '已满 3 个，请先移除一个'
        : '搜索添加标签'

  const dropdownNode =
    open &&
    createPortal(
      <div
        ref={dropdownRef}
        className="ed-pub-tag-dropdown"
        style={popupStyle}
        onMouseDown={e => {
          // 保持输入框焦点，滚列表或点选项不触发输入框失焦闪退
          e.preventDefault()
        }}
      >
        {feedback && (
          <div className="ed-pub-tag-feedback" role="status">
            {feedback}
          </div>
        )}
        <div className="ed-pub-tag-list-wrap" ref={listWrapRef}>
          {searching ? (
            <div className="ed-pub-tag-state">
              <Loading size="sm" direction="horizontal" tip="正在查询标签库" />
            </div>
          ) : searchError ? (
            <div className="ed-pub-tag-state ed-pub-tag-state--error">
              <span>{searchError}</span>
              <Button variant="outlined" size="xs" onClick={() => void runSearch(query)}>
                重试
              </Button>
            </div>
          ) : resultsCurrent && options.length > 0 ? (
            <List className="ed-pub-tag-list" role="listbox" aria-label="FoodTalks 可选标签">
              {options.map((opt, idx) => {
                const key = normalizePublishTagKey(opt.name)
                const selected = selectedKeys.has(key)
                const locked = lockedKeys.has(key)
                const disabled = locked || (!selected && atLimit)
                return (
                  <div
                    key={opt.id}
                    ref={el => {
                      itemRefs.current[idx] = el
                    }}
                  >
                    <ListItem
                      role="option"
                      aria-selected={selected}
                      aria-disabled={disabled || undefined}
                      title={opt.name}
                      description={locked ? '本文自动附带，不可移除' : undefined}
                      selected={selected}
                      active={idx === activeIndex}
                      disabled={disabled}
                      onClick={() => handleCandidateClick(opt.name)}
                    />
                  </div>
                )
              })}
            </List>
          ) : (
            <ListEmpty className="ed-pub-tag-empty-list">
              {query.trim()
                ? `标签库中没有匹配「${query.trim()}」的标签，发布时不会新建标签`
                : '暂无可选标签，可输入关键词检索'}
            </ListEmpty>
          )}
        </div>
        <div className="ed-pub-tag-hint">
          最多 {MAX_PUBLISH_TAGS} 个，仅支持选择 FoodTalks 标签库已有标签
        </div>
      </div>,
      document.body,
    )

  return (
    <div className="ed-pub-tag-editor">
      <div
        ref={fieldRef}
        className={focused || open ? 'ed-pub-tag-field is-focused' : 'ed-pub-tag-field'}
        onMouseDown={e => {
          if ((e.target as HTMLElement).closest('.lark-tag__close-icon')) return
          if (!open) onOpenChange(true)
          if ((e.target as HTMLElement).tagName !== 'INPUT') {
            e.preventDefault()
            focusSearchInput()
          }
        }}
      >
        <div className="ed-pub-tag-chips">
          {tags.map(tag => {
            const isLocked = lockedKeys.has(normalizePublishTagKey(tag))
            return (
              <ConfirmChip
                key={tag}
                label={tag}
                labelTitle={isLocked ? `${tag}（本文自动附带，不可移除）` : tag}
                className="ed-pub-tag-chip"
                onRemove={isLocked ? undefined : () => removeTag(tag)}
              />
            )
          })}
          <Input
            size="sm"
            className="ed-pub-tag-inline-input"
            value={query}
            onChange={handleQueryChange}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={() => {
              composingRef.current = false
            }}
            onKeyDown={handleKeyDown}
            onClick={() => {
              if (!open) onOpenChange(true)
            }}
            onFocus={handleInputFocus}
            onBlur={() => setFocused(false)}
            placeholder={placeholder}
            aria-label="搜索 FoodTalks 已有标签"
            aria-expanded={open}
            autoComplete="off"
          />
        </div>
        <span className="ed-pub-tag-counter" aria-label={`已选 ${tags.length} 个，最多 ${MAX_PUBLISH_TAGS} 个`}>
          {tags.length}/{MAX_PUBLISH_TAGS}
        </span>
      </div>
      {dropdownNode}
    </div>
  )
}

function companyActionLabel(opt: PublishCompanyOption, pool: readonly PublishCompanyOption[]): string {
  const key = normalizePublishCompanyKey(opt.word)
  const dupWord = pool.filter(item => normalizePublishCompanyKey(item.word) === key).length > 1
  return dupWord ? opt.name : opt.word
}

function findModalScroller(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null
  while (node && node !== document.body && node !== document.documentElement) {
    if (node.classList.contains('lark-drawer__content') || node.classList.contains('lark-modal__body')) {
      return node
    }
    const oy = window.getComputedStyle(node).overflowY
    if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node
    }
    node = node.parentElement
  }
  return null
}

function scrollCompanyIntoScroller(
  boxEl: HTMLElement | null,
  anchorEl: HTMLElement | null,
  behavior: ScrollBehavior = 'smooth',
) {
  const scroller = findModalScroller(boxEl)
  if (!scroller || !boxEl || scroller.scrollHeight <= scroller.clientHeight) return
  const sRect = scroller.getBoundingClientRect()
  const aRect = (anchorEl || boxEl).getBoundingClientRect()
  const bRect = boxEl.getBoundingClientRect()
  const topPad = 8
  const bottomPad = 12
  let delta = 0
  if (bRect.height <= sRect.height - topPad - bottomPad) {
    if (bRect.bottom > sRect.bottom - bottomPad) {
      delta = Math.ceil(bRect.bottom - (sRect.bottom - bottomPad))
      const maxDelta = Math.max(0, Math.floor(aRect.top - (sRect.top + topPad)))
      delta = Math.min(delta, maxDelta)
    } else if (aRect.top < sRect.top + topPad) {
      delta = -Math.ceil(sRect.top + topPad - aRect.top)
    }
  } else {
    // 窄视窗里展开后整体高于滚动视口时，把标题与列表首部贴到顶部留白处，保证直接看到计数与前 2–4 家候选。
    delta = Math.round(aRect.top - (sRect.top + topPad))
  }
  if (!delta) return
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const targetTop = Math.max(0, Math.min(maxScroll, scroller.scrollTop + delta))
  if (behavior === 'smooth' && typeof scroller.scrollTo === 'function') {
    scroller.scrollTo({ top: targetTop, behavior })
  } else {
    scroller.scrollTop = targetTop
  }
}

function PublishCompanyEditor({
  options,
  selectedIds,
  onChange,
  open,
  onOpenChange,
  pendingReplaceId,
  onPendingReplaceChange,
  mobile,
}: {
  options: PublishCompanyOption[]
  selectedIds: number[]
  onChange: (next: number[]) => void
  open: boolean
  onOpenChange: (next: boolean) => void
  pendingReplaceId: number | null
  onPendingReplaceChange: (next: number | null) => void
  mobile: boolean
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const replaceShelfRef = useRef<HTMLDivElement>(null)
  const wasOpenRef = useRef(false)
  const selectedSet = new Set(selectedIds)
  const selectedOptions = options.filter(opt => selectedSet.has(opt.id))
  const unselectedCount = Math.max(0, options.length - selectedOptions.length)
  const atLimit = selectedIds.length >= MAX_PUBLISH_COMPANIES
  const hasUnselected = unselectedCount > 0
  const pendingReplaceOption =
    open && atLimit && pendingReplaceId !== null && !selectedSet.has(pendingReplaceId)
      ? options.find(opt => opt.id === pendingReplaceId) ?? null
      : null

  // 首次展开时只滚动所在弹窗/抽屉自身容器，不让整页父级跟滚，确保窄视窗直接看到计数与前几家候选。
  useEffect(() => {
    const justOpened = open && !wasOpenRef.current
    wasOpenRef.current = open
    if (!justOpened) return
    const boxEl = boxRef.current
    if (!boxEl) return
    const fieldItem = boxEl.closest<HTMLElement>('.ed-pub-companies-item')
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    scrollCompanyIntoScroller(boxEl, fieldItem, reduceMotion ? 'auto' : 'smooth')
  }, [open])

  // 替换条在所点行正下方展开时，同样只在弹窗/抽屉容器内微调滚动，保证所点行与替换按钮完整可见且底栏可用。
  useEffect(() => {
    if (!pendingReplaceOption) return
    const shelfEl = replaceShelfRef.current
    const scroller = findModalScroller(shelfEl)
    if (!shelfEl || !scroller || scroller.scrollHeight <= scroller.clientHeight) return
    const entryEl = shelfEl.closest<HTMLElement>('.ed-pub-company-entry') || shelfEl
    const sRect = scroller.getBoundingClientRect()
    const eRect = entryEl.getBoundingClientRect()
    const shRect = shelfEl.getBoundingClientRect()
    const topPad = 8
    const bottomPad = 12
    let delta = 0
    if (shRect.bottom > sRect.bottom - bottomPad) {
      delta = Math.ceil(shRect.bottom - (sRect.bottom - bottomPad))
      const maxDelta = Math.max(0, Math.floor(eRect.top - (sRect.top + topPad)))
      delta = Math.min(delta, maxDelta)
    } else if (eRect.top < sRect.top + topPad) {
      delta = -Math.ceil(sRect.top + topPad - eRect.top)
    }
    if (!delta) return
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    const targetTop = Math.max(0, Math.min(maxScroll, scroller.scrollTop + delta))
    const reduceMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!reduceMotion && typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: targetTop, behavior: 'smooth' })
    } else {
      scroller.scrollTop = targetTop
    }
  }, [pendingReplaceOption])

  const toggleOpen = () => {
    const next = !open
    onOpenChange(next)
    if (!next) onPendingReplaceChange(null)
  }

  const removeSelected = (id: number) => {
    onChange(selectedIds.filter(item => item !== id))
    onPendingReplaceChange(null)
  }

  const handleToggle = (opt: PublishCompanyOption) => {
    if (selectedSet.has(opt.id)) {
      removeSelected(opt.id)
      return
    }
    if (atLimit) {
      onPendingReplaceChange(pendingReplaceOption?.id === opt.id ? null : opt.id)
      return
    }
    onChange([...selectedIds, opt.id])
    onPendingReplaceChange(null)
  }

  const handleReplace = (removeId: number, addId: number) => {
    const next = selectedIds.map(id => (id === removeId ? addId : id))
    onChange(next)
    onPendingReplaceChange(null)
  }

  const handleClearAll = () => {
    onChange([])
    onPendingReplaceChange(null)
  }

  const singleSelected = selectedOptions.length === 1 ? selectedOptions[0] : null
  const singleSelectedFullName =
    singleSelected && normalizePublishCompanyKey(singleSelected.name) !== normalizePublishCompanyKey(singleSelected.word)
      ? singleSelected.name
      : ''

  const toggleLabel = open
    ? '收起'
    : selectedOptions.length === 0
      ? `共 ${options.length} 家`
      : unselectedCount > 0
        ? `另有 ${unselectedCount} 家`
        : '详情'

  return (
    <div ref={boxRef} className={open ? 'ed-pub-company-box is-open' : 'ed-pub-company-box'}>
      <div className="ed-pub-company-trigger">
        <div className="ed-pub-company-chips">
          {selectedOptions.map(opt => {
            const titleParts = [opt.name]
            if (opt.primary) titleParts.push('文章主体')
            if (opt.count > 0) titleParts.push(`正文出现 ${opt.count} 次`)
            return (
              <ConfirmChip
                key={opt.id}
                label={opt.word}
                labelTitle={titleParts.join('，')}
                removeLabel={`删除${companyActionLabel(opt, options)}`}
                color={opt.primary ? 'blue' : 'neutral'}
                className="ed-pub-company-chip"
                onRemove={() => removeSelected(opt.id)}
              />
            )
          })}
          {selectedOptions.length === 0 ? (
            <span className="ed-pub-company-placeholder">未关联</span>
          ) : !open && unselectedCount === 0 && singleSelectedFullName ? (
            <span className="ed-pub-company-more" title={singleSelectedFullName}>
              {singleSelectedFullName}
            </span>
          ) : null}
        </div>
        <div className="ed-pub-company-trailing">
          <span
            className="ed-pub-company-counter"
            aria-label={`已选 ${selectedIds.length} 家，最多 ${MAX_PUBLISH_COMPANIES} 家`}
          >
            {selectedIds.length}/{MAX_PUBLISH_COMPANIES}
          </span>
          <Button
            size="xs"
            variant="outlined"
            icon={open ? <Icons.ChevronUp /> : <Icons.ChevronDown />}
            iconPosition="end"
            className="ed-pub-company-toggle"
            aria-expanded={open}
            aria-label={open ? '收起关联公司列表' : '展开关联公司列表'}
            onClick={toggleOpen}
          >
            {toggleLabel}
          </Button>
        </div>
      </div>

      {open && (
        <div className="ed-pub-company-panel">
          <div className="ed-pub-company-bar">
            <span className="ed-pub-company-meta">
              {atLimit && hasUnselected && !pendingReplaceOption
                ? `共 ${options.length} 家，点其他可替换`
                : `共 ${options.length} 家`}
            </span>
            {selectedIds.length > 0 && (
              <Button variant="outlined" size="xs" onClick={handleClearAll}>
                全部取消
              </Button>
            )}
          </div>

          <div className="ed-pub-company-options" role="group" aria-label="可选关联公司">
            {options.map(opt => {
              const selected = selectedSet.has(opt.id)
              const isPending = pendingReplaceOption?.id === opt.id
              const showFullName = normalizePublishCompanyKey(opt.name) !== normalizePublishCompanyKey(opt.word)
              const targetLabel = isPending ? companyActionLabel(opt, options) : ''
              return (
                <div
                  key={opt.id}
                  className={isPending ? 'ed-pub-company-entry is-pending' : 'ed-pub-company-entry'}
                >
                  <Checkbox
                    checked={selected}
                    className={[
                      'ed-pub-company-row',
                      selected ? 'is-selected' : '',
                      isPending ? 'is-pending' : '',
                      mobile ? 'ed-pub-company-row--mobile' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onChange={() => handleToggle(opt)}
                  >
                    <span className={mobile ? 'ed-pub-company-item ed-pub-company-item--mobile' : 'ed-pub-company-item'}>
                      <span className="ed-pub-company-head-inline">
                        <span className="ed-pub-company-word" title={opt.word}>
                          {opt.word}
                        </span>
                        {opt.primary && (
                          <Tag size="xs" color="blue" className="ed-pub-company-primary">
                            主体
                          </Tag>
                        )}
                      </span>
                      {showFullName && (
                        <span className="ed-pub-company-fullname" title={opt.name}>
                          {opt.name}
                        </span>
                      )}
                      {opt.count > 0 && <span className="ed-pub-company-count">{opt.count} 次</span>}
                    </span>
                  </Checkbox>
                  {isPending && (
                    <div ref={replaceShelfRef} className="ed-pub-company-replace-shelf">
                      <div className="ed-pub-company-replace-text" role="status">
                        已满 {MAX_PUBLISH_COMPANIES} 家，替换一家为 <strong>{targetLabel}</strong>，或先取消
                      </div>
                      <div className="ed-pub-company-replace-actions">
                        {selectedOptions.map(sel => {
                          const label = companyActionLabel(sel, selectedOptions)
                          return (
                            <Button
                              key={sel.id}
                              variant="outlined"
                              size={mobile ? 'sm' : 'xs'}
                              onClick={() => handleReplace(sel.id, opt.id)}
                            >
                              替换 {label}
                            </Button>
                          )
                        })}
                        <Button
                          variant="outlined"
                          size={mobile ? 'sm' : 'xs'}
                          onClick={() => onPendingReplaceChange(null)}
                        >
                          暂不替换
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function PublishConfirmModal({
  publish,
  meta,
  strategy,
  mobile = false,
}: {
  publish: SitePublishController
  meta: SiteMeta
  strategy: SiteStrategy
  mobile?: boolean
}) {
  const [coverMenuOpen, setCoverMenuOpen] = useState(false)
  const [pickingCover, setPickingCover] = useState(false)
  const [tagPickerOpen, setTagPickerOpen] = useState(false)
  const [companyPickerOpen, setCompanyPickerOpen] = useState(false)
  const [companyReplaceId, setCompanyReplaceId] = useState<number | null>(null)
  const [failedCoverUrl, setFailedCoverUrl] = useState('')
  const coverSlotRef = useRef<HTMLDivElement>(null)
  const coverMobileBarRef = useRef<HTMLDivElement>(null)
  const submitOutcomeRef = useRef<HTMLDivElement>(null)
  const hoverCloseTimerRef = useRef<number | null>(null)

  const precheck = publish.precheck
  const submitOutcome = publish.publishSubmitOutcome ?? null
  const needsReconciliation = submitOutcome?.kind === 'reconciliation'
  const categories = publish.metaInfo?.categories?.length ? publish.metaInfo.categories : FALLBACK_CATEGORIES
  const candidates = publish.candidateImages
  const selectedIndex = candidates.findIndex(url => url === publish.coverUrl)

  const coverTrimmed = publish.coverUrl.trim()
  const sourceTrimmed = publish.sourceName.trim()
  const missingCover = !coverTrimmed
  const missingRepostSource = strategy === 'repost' && !sourceTrimmed
  const coverBroken = Boolean(coverTrimmed) && failedCoverUrl === coverTrimmed

  // 当用户在弹窗里现场补齐封面或来源出处时，实时消除预检阶段对应的缺失阻断提示，无需关窗重开。
  const serverBlockers = (precheck?.blockers || []).filter(msg => {
    if (!missingCover && msg.includes('封面图')) return false
    if (!missingRepostSource && msg.includes('来源出处')) return false
    return true
  })
  const liveBlockers = [
    ...serverBlockers,
    ...(missingCover && !serverBlockers.some(m => m.includes('封面图')) ? ['请先选择或上传文章封面图'] : []),
    ...(missingRepostSource && !serverBlockers.some(m => m.includes('来源出处')) ? ['转载文章必须填写来源出处'] : []),
  ]

  const { items: warningItems, riskIncomplete } = buildPrecheckWarnings(precheck)
  const publisher = precheck?.publisher || publish.metaInfo?.publisher || publish.reprint?.publisher
  const canConfirm = liveBlockers.length === 0 && !!publisher?.name && !publish.coverUploading

  // 严格保留预检明确返回空数组时不回填编辑页无效候选词的语义；用户就地修改后优先显示最新编辑值，且保留后端声明的自动附带标签。
  const lockedTags = sanitizePublishTags(publish.lockedPublishTags ?? precheck?.locked_tags ?? [])
  const rawTags = publish.publishTags ?? precheck?.resolved_tags ?? meta.tags
  const tags = mergeLockedPublishTags(lockedTags, rawTags)

  const companyOptions = sanitizePublishCompanyOptions(publish.publishCompanyOptions ?? precheck?.company_options ?? [])
  const selectedCompanyIds = sanitizePublishCompanyIds(
    publish.publishCompanyIds ?? precheck?.company_ids ?? [],
    companyOptions,
  )
  const hasPendingCompanyReplace =
    companyPickerOpen &&
    companyReplaceId !== null &&
    selectedCompanyIds.length >= MAX_PUBLISH_COMPANIES &&
    !selectedCompanyIds.includes(companyReplaceId) &&
    companyOptions.some(opt => opt.id === companyReplaceId)

  const clearHoverTimer = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current)
      hoverCloseTimerRef.current = null
    }
  }, [])

  useEffect(() => () => clearHoverTimer(), [clearHoverTimer])

  // 提交失败或出现待核对状态时把持久提示滚入视野，避免窄屏滚在下方漏看说明。
  useEffect(() => {
    if (!submitOutcome) return
    submitOutcomeRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [submitOutcome])

  // 点封面菜单外部只收起封面菜单，不误关主确认面板。
  useEffect(() => {
    if (!coverMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (coverSlotRef.current?.contains(target) || coverMobileBarRef.current?.contains(target)) return
      clearHoverTimer()
      setCoverMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [coverMenuOpen, clearHoverTimer])

  // 子弹层/选图/标签检索/公司展开与替换栏打开时，按 Esc 只收起最内层，不误关发布确认主弹窗。
  useEffect(() => {
    if (!coverMenuOpen && !pickingCover && !tagPickerOpen && !companyPickerOpen && !hasPendingCompanyReplace) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      if (tagPickerOpen) {
        setTagPickerOpen(false)
      } else if (hasPendingCompanyReplace) {
        setCompanyReplaceId(null)
      } else if (companyPickerOpen) {
        setCompanyPickerOpen(false)
        setCompanyReplaceId(null)
      } else if (coverMenuOpen) {
        clearHoverTimer()
        setCoverMenuOpen(false)
      } else if (pickingCover) {
        setPickingCover(false)
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [coverMenuOpen, pickingCover, tagPickerOpen, companyPickerOpen, hasPendingCompanyReplace, clearHoverTimer])

  const handleUploadCover = async (files: File[]) => {
    const file = files[0]
    if (!file) return
    clearHoverTimer()
    setCoverMenuOpen(false)
    setPickingCover(false)
    setFailedCoverUrl('')
    await publish.uploadCoverFile(file)
  }

  const handleCoverMouseEnter = () => {
    if (mobile || pickingCover) return
    clearHoverTimer()
    setCoverMenuOpen(true)
  }

  const handleCoverMouseLeave = () => {
    if (mobile) return
    clearHoverTimer()
    hoverCloseTimerRef.current = window.setTimeout(() => {
      hoverCloseTimerRef.current = null
      setCoverMenuOpen(false)
    }, 120)
  }

  const handleCoverFocus = () => {
    if (mobile || pickingCover) return
    clearHoverTimer()
    setCoverMenuOpen(true)
  }

  const handleCoverBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (mobile) return
    const next = event.relatedTarget as Node | null
    if (!next && document.activeElement === event.currentTarget) return
    if (next && event.currentTarget.contains(next)) return
    clearHoverTimer()
    setCoverMenuOpen(false)
  }

  const handleCoverKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      clearHoverTimer()
      if (pickingCover) {
        setPickingCover(false)
      } else {
        setCoverMenuOpen(v => !v)
      }
    }
  }

  const openCoverPicker = () => {
    clearHoverTimer()
    setCoverMenuOpen(false)
    setTagPickerOpen(false)
    setCompanyPickerOpen(false)
    setCompanyReplaceId(null)
    setPickingCover(true)
  }

  const showDesktopOverlay = !mobile && coverMenuOpen && !pickingCover
  const showMobileBar = mobile && coverMenuOpen && !pickingCover

  const reconciliationBody = submitOutcome && needsReconciliation && (
    <div className={mobile ? 'ed-pub-body ed-pub-body--mobile' : 'ed-pub-body'}>
      <div className={mobile ? 'ed-pub-hero ed-pub-hero--mobile' : 'ed-pub-hero'}>
        <div className="ed-pub-cover-slot ed-pub-cover-slot--readonly">
          <CoverFrame
            src={coverTrimmed}
            broken={coverBroken}
            missing={missingCover}
            uploading={false}
            active={false}
            onError={() => setFailedCoverUrl(coverTrimmed)}
          />
        </div>
        <div className="ed-pub-hero-title-wrap">
          <div
            className={meta.title ? 'ed-pub-title' : 'ed-pub-title ed-pub-title--empty'}
            title={meta.title || undefined}
          >
            {meta.title || '未填写标题'}
          </div>
        </div>
      </div>

      <div ref={submitOutcomeRef} className="ed-pub-alerts">
        <Notice type="warning" className="ed-pub-notice" title="发布结果待核实">
          <div className="ed-pub-outcome-detail">{submitOutcome.message}</div>
        </Notice>
      </div>

      <div className="ed-pub-meta ed-pub-reconcile-meta">
        {submitOutcome.foodtalksNewsId && submitOutcome.foodtalksNewsId > 0 ? (
          <div className="ed-pub-meta-row">
            <span className="ed-pub-meta-label">稿件编号</span>
            <span className="ed-pub-meta-value ed-pub-reconcile-code">#{submitOutcome.foodtalksNewsId}</span>
          </div>
        ) : null}
        {submitOutcome.jobId && submitOutcome.jobId > 0 ? (
          <div className="ed-pub-meta-row">
            <span className="ed-pub-meta-label">任务编号</span>
            <span className="ed-pub-meta-value ed-pub-reconcile-code">#{submitOutcome.jobId}</span>
          </div>
        ) : null}
        <div className="ed-pub-meta-row">
          <span className="ed-pub-meta-label">操作建议</span>
          <span className="ed-pub-meta-value">先到 FoodTalks 后台查看状态，确认结果前勿重复提交</span>
        </div>
      </div>
    </div>
  )

  const body = reconciliationBody || (
    <div className={mobile ? 'ed-pub-body ed-pub-body--mobile' : 'ed-pub-body'}>
      <div className={mobile ? 'ed-pub-hero ed-pub-hero--mobile' : 'ed-pub-hero'}>
        <div
          ref={coverSlotRef}
          className={showDesktopOverlay || showMobileBar ? 'ed-pub-cover-slot is-open' : 'ed-pub-cover-slot'}
          tabIndex={mobile ? undefined : 0}
          aria-label={mobile ? undefined : '文章封面，移入或聚焦可更换封面或上传文件'}
          onMouseEnter={handleCoverMouseEnter}
          onMouseLeave={handleCoverMouseLeave}
          onFocus={handleCoverFocus}
          onBlur={handleCoverBlur}
          onKeyDown={mobile ? undefined : handleCoverKeyDown}
        >
          <CoverFrame
            src={coverTrimmed}
            broken={coverBroken}
            missing={missingCover}
            uploading={publish.coverUploading}
            active={showDesktopOverlay || showMobileBar || pickingCover}
            onError={() => setFailedCoverUrl(coverTrimmed)}
          />
          {!mobile && (
            <div
              className="ed-pub-cover-overlay"
              hidden={!showDesktopOverlay}
              aria-hidden={!showDesktopOverlay}
              role="group"
              aria-label="封面操作"
            >
              <Button
                variant="outlined"
                size="xs"
                icon={<Icons.Image />}
                className="ed-pub-cover-overlay-btn"
                onClick={openCoverPicker}
              >
                更换封面
              </Button>
              <Upload accept="image/*" onSelect={files => void handleUploadCover(files)}>
                <Button
                  variant="outlined"
                  size="xs"
                  icon={<Icons.Upload />}
                  className="ed-pub-cover-overlay-btn"
                  loading={publish.coverUploading}
                >
                  上传文件
                </Button>
              </Upload>
            </div>
          )}
          {mobile && (
            <Button
              variant="outlined"
              size="xs"
              shape="square"
              tooltip={false}
              icon={<Icons.Edit />}
              className="ed-pub-cover-mobile-btn"
              aria-label="修改封面"
              aria-expanded={showMobileBar || pickingCover}
              onClick={() => {
                if (pickingCover) {
                  setPickingCover(false)
                  setCoverMenuOpen(false)
                } else {
                  setCoverMenuOpen(v => !v)
                }
              }}
            />
          )}
        </div>

        <div className="ed-pub-hero-title-wrap">
          <div
            className={meta.title ? 'ed-pub-title' : 'ed-pub-title ed-pub-title--empty'}
            title={meta.title || undefined}
          >
            {meta.title || '未填写标题'}
          </div>
        </div>
      </div>

      {mobile && (
        <div
          ref={coverMobileBarRef}
          className="ed-pub-cover-mobile-bar"
          hidden={!showMobileBar}
          aria-hidden={!showMobileBar}
          role="group"
          aria-label="封面操作"
        >
          <Button variant="outlined" size="sm" icon={<Icons.Image />} onClick={openCoverPicker}>
            更换封面
          </Button>
          <Upload accept="image/*" onSelect={files => void handleUploadCover(files)}>
            <Button variant="outlined" size="sm" icon={<Icons.Upload />} loading={publish.coverUploading}>
              上传文件
            </Button>
          </Upload>
        </div>
      )}

      {pickingCover && (
        <div className="ed-pub-cover-picker" role="region" aria-label="从正文选择封面">
          <div className="ed-pub-cover-picker-head">
            <span className="ed-pub-cover-picker-title">从正文选择封面</span>
            <div className="ed-pub-cover-picker-actions">
              <Upload accept="image/*" onSelect={files => void handleUploadCover(files)}>
                <Button variant="outlined" size="xs" icon={<Icons.Upload />} loading={publish.coverUploading}>
                  上传文件
                </Button>
              </Upload>
              <Button variant="outlined" size="xs" onClick={() => setPickingCover(false)}>
                收起
              </Button>
            </div>
          </div>
          {candidates.length ? (
            <RadioCardGroup
              className="ed-pub-cover-grid"
              columns={3}
              value={selectedIndex >= 0 ? String(selectedIndex) : undefined}
              options={candidates.map((url, i) => ({
                value: String(i),
                title: <CandidateThumb url={url} index={i} />,
              }))}
              onChange={(value: string) => {
                const picked = candidates[Number(value)]
                if (picked) {
                  setFailedCoverUrl('')
                  publish.setCoverUrl(picked)
                  setPickingCover(false)
                }
              }}
            />
          ) : (
            <Empty description="正文里没有可选图片，请直接上传文件" />
          )}
        </div>
      )}

      {(submitOutcome || liveBlockers.length > 0 || warningItems.length > 0) && (
        <div className="ed-pub-alerts">
          {submitOutcome && (
            <div ref={submitOutcomeRef}>
              <Notice type="error" className="ed-pub-notice" title="本次发布未成功">
                <div className="ed-pub-outcome-detail">{submitOutcome.message}</div>
              </Notice>
            </div>
          )}
          {liveBlockers.length > 0 && (
            <Notice type="error" className="ed-pub-notice" title="存在阻断项，暂不可发布">
              <AlertItems items={liveBlockers} />
            </Notice>
          )}
          {warningItems.length > 0 && (
            <Notice
              type="warning"
              className="ed-pub-notice"
              title={
                riskIncomplete && !publish.publishing ? (
                  <span className="ed-pub-notice-head">
                    <span>发布前提醒</span>
                    <Button
                      size="xs"
                      variant="outlined"
                      disabled={publish.precheckLoading}
                      onClick={() => void publish.openPublishConfirm(true)}
                    >
                      重新检查
                    </Button>
                  </span>
                ) : (
                  '发布前提醒'
                )
              }
            >
              <AlertItems items={warningItems} />
            </Notice>
          )}
        </div>
      )}

      <Form layout="vertical" size="md" className="ed-ft-form ed-pub-form">
        <div className={mobile ? 'ed-pub-grid ed-pub-grid--mobile' : 'ed-pub-grid'}>
          <FormItem label="网站分类" required>
            <Select
              value={publish.categoryKey}
              onChange={publish.setCategoryKey}
              placeholder="选择网站分类"
              options={categories.map(c => ({ value: c.key, label: c.label }))}
            />
          </FormItem>
          <FormItem
            label={strategy === 'original' ? '来源出处（选填）' : '来源出处'}
            required={strategy === 'repost'}
            error={missingRepostSource ? '转载文章必须填写来源出处' : undefined}
          >
            <Input
              value={publish.sourceName}
              onChange={publish.setSourceName}
              placeholder={strategy === 'repost' ? '请输入转载来源出处' : '例如：FBIF食品饮料创新'}
              autoComplete="off"
            />
          </FormItem>
        </div>
        <FormItem label="标签" className="ed-pub-tags-item">
          <PublishTagEditor
            tags={tags}
            lockedTags={lockedTags}
            onChange={next => publish.setPublishTags?.(next)}
            searchTags={publish.searchPublishTags}
            open={tagPickerOpen}
            onOpenChange={next => {
              setTagPickerOpen(next)
              if (next) {
                setCompanyPickerOpen(false)
                setCompanyReplaceId(null)
              }
            }}
            mobile={mobile}
          />
        </FormItem>
        {companyOptions.length > 0 && (
          <FormItem label="关联公司" className="ed-pub-companies-item">
            <PublishCompanyEditor
              options={companyOptions}
              selectedIds={selectedCompanyIds}
              onChange={next => publish.setPublishCompanyIds?.(next)}
              open={companyPickerOpen}
              onOpenChange={next => {
                setCompanyPickerOpen(next)
                if (next) setTagPickerOpen(false)
                else setCompanyReplaceId(null)
              }}
              pendingReplaceId={companyReplaceId}
              onPendingReplaceChange={setCompanyReplaceId}
              mobile={mobile}
            />
          </FormItem>
        )}
      </Form>

      <div className="ed-pub-meta">
        <div className="ed-pub-meta-row ed-pub-meta-row--center">
          <span className="ed-pub-meta-label">审核人</span>
          <span className="ed-pub-meta-value">
            {publisher?.name ? (
              <EntityTag name={publisher.name} avatar={publisher.avatar_url} kind="person" size="sm" />
            ) : (
              <span className="ed-confirm-danger">缺少真实姓名</span>
            )}
          </span>
        </div>
      </div>
    </div>
  )

  if (mobile) {
    return (
      <Drawer
        open
        placement="bottom"
        mask
        closable
        size={640}
        className="ed-m-drawer ed-pub-confirm-drawer"
        style={{ height: 'auto', maxHeight: '86dvh' }}
        title="发布到 FoodTalks"
        onClose={publish.closePublishConfirm}
        footer={
          <div className="ed-pub-drawer-foot">
            {needsReconciliation ? (
              <Button
                size="lg"
                variant="outlined"
                className="ed-pub-drawer-close-only"
                onClick={publish.closePublishConfirm}
              >
                关闭弹窗
              </Button>
            ) : (
              <>
                <Button
                  size="lg"
                  variant="outlined"
                  className="ed-pub-drawer-cancel"
                  onClick={publish.closePublishConfirm}
                  disabled={publish.publishing}
                >
                  取消
                </Button>
                <Button
                  size="lg"
                  variant="filled"
                  color="primary"
                  className="ed-pub-drawer-submit"
                  disabled={!canConfirm}
                  loading={publish.publishing}
                  onClick={() => void publish.confirmPublish()}
                >
                  确认发布
                </Button>
              </>
            )}
          </div>
        }
      >
        {body}
      </Drawer>
    )
  }

  return (
    <Modal
      open
      width={560}
      className="ed-pub-confirm-modal"
      title="发布到 FoodTalks"
      onClose={publish.closePublishConfirm}
      footer={
        <div className="ed-modal-foot">
          {needsReconciliation ? (
            <Button variant="outlined" onClick={publish.closePublishConfirm}>
              关闭弹窗
            </Button>
          ) : (
            <>
              <Button variant="outlined" onClick={publish.closePublishConfirm} disabled={publish.publishing}>
                取消
              </Button>
              <Button
                variant="filled"
                color="primary"
                disabled={!canConfirm}
                loading={publish.publishing}
                onClick={() => void publish.confirmPublish()}
              >
                确认发布
              </Button>
            </>
          )}
        </div>
      }
    >
      {body}
    </Modal>
  )
}

function RejectModal({ publish, mobile = false }: { publish: SitePublishController; mobile?: boolean }) {
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [touched, setTouched] = useState(false)
  const reasons = publish.metaInfo?.reject_reasons || [
    { code: 'fact_error', label: '事实错误' },
    { code: 'unsuitable', label: '不适合发' },
    { code: 'duplicate', label: '内容重复' },
    { code: 'other', label: '其他' },
  ]
  const valid = isValidRejectNote(note)
  const noteError = touched && !valid ? '请写明具体原因（最多 300 字，不要只填不合适、重复等泛泛用语）' : undefined
  const btnSize = mobile ? 'lg' : 'md'

  return (
    <Modal
      open
      className="ed-reject-modal"
      style={{ maxHeight: 'min(calc(100dvh - 32px), 680px)' }}
      title="标为不发"
      onClose={publish.closeRejectModal}
      footer={
        <div className="ed-modal-foot">
          <Button size={btnSize} variant="outlined" onClick={publish.closeRejectModal} disabled={publish.rejecting}>
            取消
          </Button>
          <Button
            size={btnSize}
            variant="filled"
            color="danger"
            disabled={!valid}
            loading={publish.rejecting}
            onClick={() => void publish.confirmReject(reason, note)}
          >
            确认不发
          </Button>
        </div>
      }
    >
      <div className="ed-confirm-body">
        <Notice type="info" title="确认后群卡同步变为已不发，不再发布。" />
        <Form layout="vertical" className="ed-ft-form">
          <FormItem label="具体原因" required error={noteError}>
            <Textarea
              value={note}
              onChange={value => {
                setNote(value)
                setTouched(true)
              }}
              placeholder="请写明具体原因，例如数据已过期或哪篇稿件已报道"
              showCount
              maxLength={300}
              rows={3}
              error={!!noteError}
            />
          </FormItem>
          <FormItem label="不发分类（选填）">
            <Select
              value={reason}
              onChange={setReason}
              placeholder="选择原因分类"
              options={reasons.map(r => ({ value: r.code, label: r.label }))}
            />
          </FormItem>
        </Form>
      </div>
    </Modal>
  )
}

function UnpublishModal({ publish }: { publish: SitePublishController }) {
  const [reason, setReason] = useState('')
  const reasons = publish.metaInfo?.reject_reasons || [
    { code: 'fact_error', label: '事实错误' },
    { code: 'unsuitable', label: '不适合发' },
    { code: 'duplicate', label: '内容重复' },
    { code: 'other', label: '其他' },
  ]

  return (
    <Modal
      open
      title="确认从 FoodTalks 下线"
      onClose={publish.closeUnpublishModal}
      footer={
        <div className="ed-modal-foot">
          <Button variant="outlined" onClick={publish.closeUnpublishModal} disabled={publish.unpublishing}>
            取消
          </Button>
          <Button
            variant="filled"
            color="danger"
            loading={publish.unpublishing}
            onClick={() => void publish.confirmUnpublish(reason)}
          >
            确认下线
          </Button>
        </div>
      }
    >
      <div className="ed-confirm-body">
        <Notice type="warning" title="下线后文章将在 FoodTalks 前台隐藏，可在后台核对状态。" />
        {publish.isReprintMode && (
          <Form layout="vertical" className="ed-ft-form">
            <FormItem label="下线原因（选填）">
              <Select
                value={reason}
                onChange={setReason}
                placeholder="选择下线原因"
                options={reasons.map(r => ({ value: r.code, label: r.label }))}
              />
            </FormItem>
          </Form>
        )}
      </div>
    </Modal>
  )
}
