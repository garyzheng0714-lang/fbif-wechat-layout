import { useMemo, useState } from 'react'
import { Button, Checkbox, CheckboxGroup, Collapse, Form, FormItem, Icons, Input, Modal, Notice, Radio, RadioGroup, Textarea } from 'lark-design'
import { authFetch, type CurrentUser } from '../lib/auth'
import { BASE } from '../lib/kernel'
import type { EditorController, EditorState } from './controller'
import type { SitePublishController } from './site-publish'

// Shift Left 上下文智能反馈弹窗（公众号与 FoodTalks 编辑器共用）：
//   - 按当前操作自动猜默认反馈类型，支持一键切换；
//   - 自动采集全量复现现场（身份/页面/规则/原始粘贴快照/预览 HTML 快照/校对与报错），用户点两下即可交完；
//   - 选稿质量与选稿漏选由后端自动同步回 FoodTalks-资讯订阅，其余全量落盘便于直接复现。

export type FeedbackKind = 'selection' | 'layout' | 'missed' | 'proofread' | 'error' | 'publish' | 'suggestion'

const SELECTION_OPINIONS: { value: string; label: string }[] = [
  { value: 'right', label: '选得好' },
  { value: 'edit', label: '值得发但要改' },
  { value: 'advert', label: '广告软文' },
  { value: 'weak', label: '价值偏低' },
  { value: 'not_reprint', label: '不适合转载' },
  { value: 'other', label: '其他' },
]

const QUICK_TAGS: Record<Exclude<FeedbackKind, 'selection' | 'missed' | 'suggestion'>, string[]> = {
  layout: ['多余色块或杂项', '标题或层级乱了', '图片丢失或变形', '上下标或格式丢失', '拖尾不对', '其他排版问题'],
  proofread: ['漏检错字', '误报正常词', '风险判定过严', '风险判定过松', '改正后格式错位'],
  error: ['链接抓不到', '图片上传失败', '飞书文档导入失败', '发布或下线失败'],
  publish: ['封面或分类不准', '来源出处不对', '官网排版偏差', '下线或状态同步异常'],
}

const KIND_LABELS: Record<FeedbackKind, string> = {
  selection: '选稿质量',
  layout: '排版效果',
  missed: '选稿漏选',
  proofread: 'AI 校对',
  error: '导入或发布报错',
  publish: '发布与同步',
  suggestion: '功能建议',
}

function truncateUtf8(raw: string, maxBytes = 64 * 1024): string {
  if (!raw) return ''
  const encoder = new TextEncoder()
  if (encoder.encode(raw).length <= maxBytes) return raw
  let lo = 0
  let hi = raw.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (encoder.encode(raw.slice(0, mid)).length <= maxBytes) lo = mid
    else hi = mid - 1
  }
  return raw.slice(0, lo)
}

function getLastError(state: EditorState, publish?: SitePublishController | null): string {
  const chrome = state.chrome
  if (chrome?.error) return chrome.error
  if (chrome?.retry?.visible && chrome.status) return chrome.status
  if (publish?.reprintError) return publish.reprintError
  if (state.rule.state === 'failed' && state.rule.message) return state.rule.message
  return ''
}

export function predictFeedbackKind(channel: 'mp' | 'ft', state: EditorState, publish?: SitePublishController | null): FeedbackKind {
  if (getLastError(state, publish)) return 'error'
  if (channel === 'ft' && publish?.isReprintMode) return 'selection'
  if (channel === 'ft' && publish?.publishedUrl && !publish.isReprintMode) return 'publish'
  if (state.chrome?.view === 'article') return 'layout'
  return 'suggestion'
}

function availableKinds(channel: 'mp' | 'ft', state: EditorState, publish?: SitePublishController | null, hasError = false): FeedbackKind[] {
  const hasArticle = state.chrome?.view === 'article'
  if (channel === 'ft' && publish?.isReprintMode) {
    return hasError ? ['error', 'selection', 'layout', 'proofread', 'suggestion'] : ['selection', 'layout', 'proofread', 'suggestion']
  }
  if (hasArticle) {
    const list: FeedbackKind[] = ['layout']
    if (channel === 'ft') list.push('missed')
    list.push('proofread')
    if (channel === 'ft' && publish?.publishedUrl) list.push('publish')
    if (hasError) list.unshift('error')
    list.push('suggestion')
    return list
  }
  return hasError ? ['error', 'suggestion', 'layout'] : ['suggestion', 'error', 'layout']
}

function detectImportKind(state: EditorState, publish?: SitePublishController | null): string {
  if (publish?.isReprintMode) return 'reprint'
  if (state.feishu.selection) return 'feishu'
  if (state.chrome?.file) return 'file'
  const siteImported = state.site?.imported
  if (siteImported) return siteImported.kind
  if (state.chrome?.view === 'article') return 'text'
  return 'empty'
}

function buildCheckSummary(state: EditorState, publish?: SitePublishController | null): string {
  const check = publish?.checkState || state.ftCheck || state.mp?.check
  if (!check) return ''
  const parts = [`status=${check.status}`]
  if (check.fixes.length) parts.push(`错字 ${check.fixes.length} 处`)
  if (check.issues.length) parts.push(`风险 ${check.issues.length} 条`)
  if (check.notes.length) parts.push(`待核 ${check.notes.length} 条`)
  if (check.error) parts.push(`错误：${check.error}`)
  return parts.join(' / ')
}

export function EditorFeedbackModal({
  open,
  onClose,
  channel,
  user,
  ctl,
  state,
  publish,
  contentRef,
  toast,
}: {
  open: boolean
  onClose: () => void
  channel: 'mp' | 'ft'
  user: CurrentUser
  ctl: EditorController
  state: EditorState
  publish?: SitePublishController | null
  contentRef: React.RefObject<HTMLDivElement | null>
  toast: (message: string, type?: 'error' | 'warning' | 'success') => void
}) {
  const lastError = getLastError(state, publish)
  const initialKind = useMemo(() => predictFeedbackKind(channel, state, publish), [channel, state, publish])
  const kinds = useMemo(() => availableKinds(channel, state, publish, !!lastError), [channel, state, publish, lastError])

  const detectedSourceUrl = useMemo(() => {
    const raw = publish?.reprint?.source_url || ctl.currentArticleUrl() || ''
    if (/^https?:\/\//i.test(raw.trim())) return raw.trim()
    const imported = state.site?.imported
    if (imported?.kind === 'link' && /^https?:\/\//i.test(imported.text.trim())) return imported.text.trim()
    return ''
  }, [publish, ctl, state.site?.imported])

  const [kind, setKind] = useState<FeedbackKind>(initialKind)
  const [opinion, setOpinion] = useState<string>('right')
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [missedUrl, setMissedUrl] = useState<string>(detectedSourceUrl)
  const [note, setNote] = useState<string>('')
  const [submitting, setSubmitting] = useState(false)

  const snapshotInfo = useMemo(() => {
    const rawPaste = ctl.lastRawPaste() || state.chrome?.input?.text || ''
    const previewHtml = contentRef.current?.innerHTML || ''
    const importKind = detectImportKind(state, publish)
    const editFields: string[] = []
    if (publish?.hasBodyEdited) editFields.push('body')
    if (publish?.proofreadAppliedCount) editFields.push('proofread')
    const nowText = new Date().toLocaleString('zh-CN', { hour12: false })
    return {
      rawPaste,
      previewHtml,
      importKind,
      editFields,
      nowText,
      checkSummary: buildCheckSummary(state, publish),
    }
  }, [ctl, state, publish, contentRef])

  if (!open) return null

  const quickTags = kind === 'layout' || kind === 'proofread' || kind === 'error' || kind === 'publish' ? QUICK_TAGS[kind] : null
  const activeUrl = kind === 'missed' ? missedUrl.trim() : detectedSourceUrl
  const missingMissedUrl = kind === 'missed' && !/^https?:\/\/\S+$/i.test(activeUrl)
  const hasSelection = kind === 'selection' ? !!opinion : selectedTags.length > 0
  const canSubmit = !submitting && !missingMissedUrl && (hasSelection || note.trim().length > 0)

  const handleKindChange = (next: string) => {
    setKind(next as FeedbackKind)
    setSelectedTags([])
  }

  const handleSubmit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    try {
      const siteMeta = state.site?.meta
      const footerPreset = state.site?.footer?.presetOverride || state.site?.footer?.presetId || ''
      const payload = {
        kind,
        opinion: kind === 'selection' ? opinion : undefined,
        tags: selectedTags,
        note: note.trim(),
        context: {
          page_url: location.href,
          channel,
          account_id: state.account?.id || '',
          account_name: state.account?.accountName || '',
          strategy: state.site?.strategy || '',
          footer_preset: footerPreset,
          rule_version: state.rule.state,
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          user_agent: navigator.userAgent,
          import_kind: snapshotInfo.importKind,
          source_url: activeUrl,
          file_name: state.chrome?.file?.name || state.feishu.selection?.title || '',
          raw_paste_snapshot: truncateUtf8(snapshotInfo.rawPaste),
          publish_job_id: publish?.reprint?.job_id || publish?.manualPublished?.job_id || 0,
          publish_job_stage: publish?.reprint?.stage || publish?.manualPublished?.stage || '',
          title: (siteMeta?.title || state.chrome?.title || '').trim(),
          author: (siteMeta?.author || '').trim(),
          summary: (siteMeta?.summary || '').trim(),
          tags: siteMeta?.tags || [],
          cover_url: publish?.coverUrl || '',
          category_key: publish?.categoryKey || '',
          source_name: publish?.sourceName || '',
          preview_html_snapshot: truncateUtf8(snapshotInfo.previewHtml),
          check_summary: snapshotInfo.checkSummary,
          edit_fields: snapshotInfo.editFields,
          edit_summary:
            publish && (publish.proofreadAppliedCount || publish.blocksRemovedCount)
              ? { proofread_applied: publish.proofreadAppliedCount, blocks_removed: publish.blocksRemovedCount }
              : undefined,
          foodtalks_news_id: publish?.reprint?.foodtalks_news_id || publish?.manualPublished?.foodtalks_news_id || 0,
          article_url: publish?.publishedUrl || '',
          last_error: lastError,
        },
      }
      const res = await authFetch(`${BASE}api/editor/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        toast(data?.error || '反馈提交失败，请稍后重试', 'error')
        return
      }
      if (data?.feed_sync_status === 'synced') {
        toast('反馈已提交，并已同步至选稿系统', 'success')
      } else {
        toast('反馈已提交，感谢你的反馈', 'success')
      }
      onClose()
    } catch (err) {
      toast((err as Error)?.message || '反馈提交失败', 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open
      title="提交反馈"
      onClose={onClose}
      footer={
        <div className="ed-modal-foot">
          <Button variant="outlined" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="filled" color="primary" disabled={!canSubmit} loading={submitting} onClick={() => void handleSubmit()}>
            提交反馈
          </Button>
        </div>
      }
    >
      <div className="ed-feedback-body">
        <div className="ed-feedback-kinds">
          <RadioGroup type="button" value={kind} onChange={handleKindChange}>
            {kinds.map(k => (
              <Radio key={k} value={k}>
                {KIND_LABELS[k]}
              </Radio>
            ))}
          </RadioGroup>
        </div>

        {kind === 'error' && lastError && <Notice type="error" title="已自动带入当前报错" >{lastError}</Notice>}

        <Form layout="vertical" className="ed-ft-form">
          {kind === 'selection' && (
            <FormItem label="这篇自动转载的选稿判断">
              <RadioGroup value={opinion} onChange={setOpinion} className="ed-feedback-radios">
                {SELECTION_OPINIONS.map(opt => (
                  <Radio key={opt.value} value={opt.value}>
                    {opt.label}
                  </Radio>
                ))}
              </RadioGroup>
            </FormItem>
          )}

          {quickTags && (
            <FormItem label="具体问题（可多选）">
              <CheckboxGroup value={selectedTags} onChange={setSelectedTags} className="ed-feedback-checks">
                {quickTags.map(tag => (
                  <Checkbox key={tag} value={tag}>
                    {tag}
                  </Checkbox>
                ))}
              </CheckboxGroup>
            </FormItem>
          )}

          {kind === 'missed' && (
            <FormItem
              label="漏选文章链接"
              required
              error={missingMissedUrl ? '请填写以 http:// 或 https:// 开头的文章链接' : undefined}
            >
              <Input
                value={missedUrl}
                onChange={setMissedUrl}
                placeholder="https://mp.weixin.qq.com/s/..."
                autoComplete="off"
              />
            </FormItem>
          )}

          <FormItem label={kind === 'suggestion' ? '具体建议或问题描述' : '补充说明（选填）'}>
            <Textarea
              value={note}
              onChange={setNote}
              rows={3}
              maxLength={1000}
              showCount
              placeholder={
                kind === 'selection'
                  ? '补充一句原因，例如为什么好、哪里像软文，会直接反馈给选稿算法'
                  : kind === 'missed'
                    ? '说明这篇文章为什么值得自动选稿收录'
                    : kind === 'layout'
                      ? '补充哪个段落或图片不对，不填也会自动附带当前排版现场'
                      : '请描述你遇到的情况或希望改进的地方'
              }
            />
          </FormItem>
        </Form>

        <div className="ed-feedback-auto-box">
          <div className="ed-feedback-auto-hint">
            <Icons.Info />
            <span>提交时会自动附带当前链接、原始输入、排版结果与操作记录，无需截图</span>
          </div>
          <Collapse
            className="ed-check-notes"
            items={[
              {
                key: 'ctx',
                header: '查看将附带的现场摘要',
                content: (
                  <div className="ed-feedback-ctx-list">
                    <div>操作人：{user.name || user.id} / {snapshotInfo.nowText}</div>
                    <div>编辑器：{channel === 'ft' ? 'FoodTalks' : '公众号'} / {state.account?.accountName || state.account?.id || '默认'}</div>
                    <div>导入方式：{snapshotInfo.importKind}{activeUrl ? ` / ${activeUrl}` : ''}</div>
                    <div>数据快照：原始输入 {snapshotInfo.rawPaste.length} 字 / 预览 HTML {snapshotInfo.previewHtml.length} 字符</div>
                    {publish?.reprint && <div>转载任务：#{publish.reprint.job_id}（{publish.reprint.stage}）</div>}
                    {lastError && <div>最近报错：{lastError}</div>}
                  </div>
                ),
              },
            ]}
          />
        </div>
      </div>
    </Modal>
  )
}
