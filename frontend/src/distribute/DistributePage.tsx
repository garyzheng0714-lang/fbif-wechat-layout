import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, Empty, Icons, Illustration, Loading, ShellPage, openToast, type IllustrationScene } from 'lark-design'
import { errorText, isOffline, type ApiError } from '../lib/api'
import { PlatformSection } from './PlatformSection'
import { LINK_ERRORS, loadView, readLink, saveDraft, uploadCover } from './request'
import { outcomeText, showsSummary, stillWorking, typedText } from './rules'
import type { Draft, DistributeView, Platform, SaveBody } from './types'
import './distribute.css'

const POLL_MS = 4000
const POLL_LIMIT = 45 // 约 3 分钟后不再自动刷新
const UPLOAD_TYPES = new Set(['image/jpeg', 'image/png'])

type Failure = { scene: IllustrationScene; title: string; description?: string; retry?: boolean }

function failureOf(error: unknown): Failure {
  if (isOffline(error)) return { scene: 'error', title: '连不上服务', description: '请稍后再试', retry: true }
  const { status, message } = error as ApiError
  if (status === 403) return { scene: 'noPermission', title: LINK_ERRORS[403] }
  if (status === 404) return { scene: 'notFound', title: LINK_ERRORS[404] }
  // 稿子本身的原因（创新周报、不是原创……）点重试也没用，只有服务出错才给重试
  return { scene: 'error', title: message, retry: status >= 500 }
}

function imageFile(list: FileList | null | undefined): File | null {
  return Array.from(list ?? []).find(file => String(file.type || '').startsWith('image/')) ?? null
}

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

export function DistributePage({ search }: { search: string }) {
  const link = useMemo(() => readLink(search), [search])
  const [view, setView] = useState<DistributeView | null>(null)
  const [failure, setFailure] = useState<Failure | null>(link.job ? null : { scene: 'notFound', title: '链接不完整', description: '请从审核卡里重新打开' })
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [dropAccount, setDropAccount] = useState<string | null>(null)
  const polls = useRef(0)
  const viewRef = useRef(view)
  const draftsRef = useRef(drafts)
  const activeAccount = useRef<string | null>(null)
  viewRef.current = view
  draftsRef.current = drafts

  const patchDraft = useCallback((account: string, patch: Draft) => {
    setDrafts(current => ({ ...current, [account]: { ...current[account], ...patch } }))
  }, [])

  const load = useCallback(async () => {
    if (!link.job) return
    setFailure(null)
    setView(null)
    try {
      setView(await loadView(link))
    } catch (error) {
      setFailure(failureOf(error))
    }
  }, [link])

  useEffect(() => {
    void load()
  }, [load])

  // 同步、发布、平台审核还没出结果时隔一会儿再取（最多 POLL_LIMIT 次），取不到就不再取。
  useEffect(() => {
    if (!view || !stillWorking(view.platforms) || polls.current >= POLL_LIMIT) return
    const timer = setTimeout(() => {
      polls.current += 1
      loadView(link).then(setView, () => {})
    }, POLL_MS)
    return () => clearTimeout(timer)
  }, [view, link])

  const settle = useCallback((next: DistributeView) => {
    polls.current = 0
    setView(next)
  }, [])

  const save = useCallback(
    async (platform: Platform) => {
      const account = platform.account
      const draft = draftsRef.current[account] ?? {}
      const body: SaveBody = { account, title: draft.title ?? platform.title }
      if (showsSummary(platform)) body.summary = draft.summary ?? platform.summary
      if (draft.coverURL && draft.coverURL !== platform.cover?.url) body.cover_url = draft.coverURL
      patchDraft(account, { saving: true, error: '' })
      try {
        const next = await saveDraft(link, body)
        const now = next.platforms.find(item => item.account === account)
        setDrafts(current => {
          const latest = current[account]
          if (now?.editable && latest) {
            const kept: Draft = {}
            if (latest.title !== undefined && latest.title !== body.title && latest.title !== now.title) kept.title = latest.title
            if (latest.summary !== undefined && latest.summary !== (draft.summary ?? body.summary) && latest.summary !== now.summary) kept.summary = latest.summary
            if (latest.coverURL !== undefined && latest.coverURL !== draft.coverURL && latest.coverURL !== now.cover?.url) kept.coverURL = latest.coverURL
            if (Object.keys(kept).length) return { ...current, [account]: kept }
          }
          const rest = { ...current }
          delete rest[account]
          return rest
        })
        settle(next)
        openToast(outcomeText('已保存', now), { type: now?.needs_fix ? 'warning' : 'success', duration: now?.needs_fix ? 6000 : 3000 })
      } catch (error) {
        patchDraft(account, { saving: false, error: errorText(error, { offline: '连不上服务，没有保存，请稍后再试', status: LINK_ERRORS }) })
      }
    },
    [link, patchDraft, settle],
  )

  const upload = useCallback(
    async (platform: Platform, file: File) => {
      const account = platform.account
      const draft = draftsRef.current[account] ?? {}
      if (draft.uploading) return
      if (!UPLOAD_TYPES.has(file.type)) {
        patchDraft(account, { coverError: '只支持 JPG、PNG 图片' })
        return
      }
      // 页面里已改好、合要求的标题、摘要随图一起交
      const text = typedText(platform, draft)
      const form = new FormData()
      form.append('account', account)
      for (const [field, value] of Object.entries(text)) form.append(field, value)
      form.append('file', file)
      patchDraft(account, { uploading: true, coverError: '', error: '' })
      try {
        const next = await uploadCover(link, form)
        const now = next.platforms.find(item => item.account === account)
        // 一起交的以服务端为准；没带上的（还不合要求）和上传时接着改的留着
        const latest = draftsRef.current[account] ?? {}
        const kept: Draft = {}
        if (latest.title !== undefined && latest.title !== now?.title && latest.title !== text.title) kept.title = latest.title
        if (latest.summary !== undefined && latest.summary !== now?.summary && latest.summary !== text.summary) kept.summary = latest.summary
        setDrafts(current => ({ ...current, [account]: kept }))
        settle(next)
        openToast(outcomeText('封面已换上', now), { type: now?.needs_fix ? 'warning' : 'success', duration: now?.needs_fix ? 6000 : 3000 })
      } catch (error) {
        patchDraft(account, { uploading: false, coverError: errorText(error, { offline: '连不上服务，图片没有上传', status: LINK_ERRORS }) })
      }
    },
    [link, patchDraft, settle],
  )

  // 整页接住拖入、粘贴的图片：落在哪个平台就传给哪个；只有一个能改的就是它；否则是刚操作过的，再否则第一个缺封面的。
  // 落在上传框里的由上传框自己接（它会标记 defaultPrevented），这里不再传一遍。
  const uploadRef = useRef(upload)
  uploadRef.current = upload
  useEffect(() => {
    const targetOf = (node: EventTarget | null): Platform | null => {
      const editable = (viewRef.current?.platforms ?? []).filter(platform => platform.editable)
      const section = node instanceof Element ? node.closest('[data-account]') : null
      const account = section?.getAttribute('data-account') ?? activeAccount.current
      return (
        editable.find(platform => platform.account === account) ??
        (editable.length === 1 ? editable[0] : editable.find(platform => platform.cover_issue)) ??
        null
      )
    }
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return
      event.preventDefault()
      const target = targetOf(event.target)
      if (event.dataTransfer) event.dataTransfer.dropEffect = target ? 'copy' : 'none'
      setDropAccount(target?.account ?? null)
    }
    const onDragLeave = (event: DragEvent) => {
      if (!event.relatedTarget) setDropAccount(null)
    }
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return
      setDropAccount(null)
      if (event.defaultPrevented) return
      event.preventDefault()
      const target = targetOf(event.target)
      const file = imageFile(event.dataTransfer?.files)
      if (target && file) void uploadRef.current(target, file)
    }
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented) return
      const file = imageFile(event.clipboardData?.files)
      if (!file) return // 粘贴文字照常进输入框
      const target = targetOf(document.activeElement)
      if (!target) return
      event.preventDefault()
      void uploadRef.current(target, file)
    }
    document.addEventListener('dragover', onDragOver)
    document.addEventListener('dragleave', onDragLeave)
    document.addEventListener('drop', onDrop)
    document.addEventListener('paste', onPaste)
    return () => {
      document.removeEventListener('dragover', onDragOver)
      document.removeEventListener('dragleave', onDragLeave)
      document.removeEventListener('drop', onDrop)
      document.removeEventListener('paste', onPaste)
    }
  }, [])

  if (failure) {
    return (
      <ShellPage className="dist-page">
        <Illustration
          className="dist-state"
          scene={failure.scene}
          title={failure.title}
          description={failure.description}
          footer={failure.retry ? <Button onClick={() => void load()}>重新读取</Button> : undefined}
        />
      </ShellPage>
    )
  }
  if (!view) {
    return (
      <ShellPage className="dist-page">
        <Loading className="dist-state" tip="正在读取…" />
      </ShellPage>
    )
  }

  const { job, platforms } = view
  return (
    <ShellPage
      className="dist-page"
      title={`#${job.id} ${job.title || ''}`.trim()}
      extra={
        job.site_url ? (
          <Button size="sm" icon={<Icons.ExternalLink />} iconPosition="end" href={job.site_url} target="_blank">
            FoodTalks
          </Button>
        ) : undefined
      }
    >
      {platforms.length === 0 ? (
        <Empty className="dist-state" title="没有配置分发平台" />
      ) : (
        platforms.map(platform => (
          <PlatformSection
            key={platform.account}
            platform={platform}
            draft={drafts[platform.account] ?? {}}
            articleTitle={job.title}
            dropTarget={dropAccount === platform.account}
            onDraft={patch => patchDraft(platform.account, patch)}
            onSave={() => save(platform)}
            onUpload={file => void upload(platform, file)}
            onActive={() => {
              activeAccount.current = platform.account
            }}
          />
        ))
      )}
    </ShellPage>
  )
}
