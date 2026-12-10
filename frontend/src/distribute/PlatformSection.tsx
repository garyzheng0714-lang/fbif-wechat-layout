import { useRef, useState } from 'react'
import { ExternalLink, ImageUp } from 'lucide-react'
import {
  Avatar,
  Button,
  Form,
  FormItem,
  Notice,
  PageSection,
  Popconfirm,
  RadioCardGroup,
  SpinIcon,
  Tag,
  Textarea,
  Upload,
  type NoticeType,
  type TagStatus,
} from 'lark-design'
import { sitePath } from '../lib/kernel'
import {
  coverChoices,
  coverReady,
  coverTooSmall,
  fieldCounter,
  fieldValue,
  sameTitle,
  selectedCover,
  showsSummary,
  type Field,
} from './rules'
import type { Draft, Platform } from './types'

const TAG_COLOR: Record<string, TagStatus | 'neutral'> = { green: 'success', blue: 'info', orange: 'warning', red: 'error', grey: 'neutral' }
const NOTICE_TYPE: Record<string, NoticeType> = { green: 'success', blue: 'info', orange: 'warning', red: 'error', grey: 'info' }

interface Props {
  platform: Platform
  draft: Draft
  articleTitle: string
  /** 正拖着图片、松手就传给这个平台。 */
  dropTarget: boolean
  onDraft: (patch: Draft) => void
  onSave: () => Promise<void>
  onUpload: (file: File) => void
  onActive: () => void
}

export function PlatformSection({ platform, draft, articleTitle, dropTarget, onDraft, onSave, onUpload, onActive }: Props) {
  return (
    <div data-account={platform.account} onFocus={onActive} onPointerDown={onActive}>
      <PageSection
        variant="card"
        editing={dropTarget}
        icon={
          <Avatar size={28} shape="square" color="neutral" src={platform.icon ? sitePath(platform.icon) : undefined} alt="">
            {platform.name.slice(0, 1)}
          </Avatar>
        }
        title={platform.name}
        extra={<Tag color={TAG_COLOR[platform.tone] ?? 'neutral'}>{platform.status}</Tag>}
      >
        {platform.editable ? (
          <EditForm platform={platform} draft={draft} onDraft={onDraft} onSave={onSave} onUpload={onUpload} />
        ) : (
          readOnlyBody(platform, articleTitle)
        )}
      </PageSection>
    </div>
  )
}

/** 已推出去、不能再改的平台：平台上的标题（和本文不同才写）、文章或后台链接、原因。 */
function readOnlyBody(platform: Platform, articleTitle: string) {
  const ownTitle = platform.title && !sameTitle(platform.title, articleTitle) ? platform.title : ''
  const link = platform.url
    ? { href: platform.url, text: '查看文章' }
    : platform.draft_url
      ? { href: platform.draft_url, text: `去${platform.name}草稿箱查看` }
      : platform.manage_url
        ? { href: platform.manage_url, text: `去${platform.name}后台查看` }
        : null
  if (!ownTitle && !link && !platform.reason) return null
  return (
    <>
      {ownTitle && <div className="dist-platform-title">{ownTitle}</div>}
      {platform.reason && <Notice type={NOTICE_TYPE[platform.tone] ?? 'info'}>{platform.reason}</Notice>}
      {link && (
        <div>
          <Button size="sm" icon={<ExternalLink />} iconPosition="end" href={link.href} target="_blank">
            {link.text}
          </Button>
        </div>
      )}
    </>
  )
}

function EditForm({ platform, draft, onDraft, onSave, onUpload }: Pick<Props, 'platform' | 'draft' | 'onDraft' | 'onSave' | 'onUpload'>) {
  const inputs = useRef<Partial<Record<Field, HTMLTextAreaElement | null>>>({})
  const [confirming, setConfirming] = useState(false)
  const fields: Field[] = showsSummary(platform) ? ['title', 'summary'] : ['title']
  const states = Object.fromEntries(fields.map(field => [field, fieldCounter(platform, fieldValue(platform, draft, field), field)]))
  const selected = selectedCover(platform, draft)
  const ready = coverReady(platform, selected)
  const choices = coverChoices(platform)

  // 点保存先查字数：不合要求就停在那一栏，不弹确认。
  const openConfirm = (next: boolean) => {
    if (!next) return setConfirming(false)
    const invalid = fields.find(field => states[field].invalid)
    if (invalid) return inputs.current[invalid]?.focus()
    setConfirming(true)
  }

  const applySuggestion = (field: Field, value: string) => {
    onDraft({ [field]: value })
    requestAnimationFrame(() => inputs.current[field]?.focus())
  }

  const coverNotice = draft.coverError ? (
    <Notice type="error">{draft.coverError}</Notice>
  ) : ready ? null : (
    <Notice type="warning">{platform.cover?.url ? '现在的封面太小' : '还没有封面'}，选一张大图或上传</Notice>
  )

  return (
    <>
      {platform.reason && !platform.needs_fix && <Notice type={NOTICE_TYPE[platform.tone] ?? 'info'}>{platform.reason}</Notice>}
      <Form layout="vertical">
        {fields.map(field => {
          const state = states[field]
          const max = field === 'title' ? platform.title_max : platform.summary_max
          const suggested = field === 'title' ? platform.title_suggested : platform.summary_suggested
          const value = fieldValue(platform, draft, field)
          const count = max > 0 ? `${state.length} / ${max}` : `${state.length} 字`
          return (
            <FormItem
              key={field}
              label={field === 'title' ? '标题' : '摘要'}
              help={<span className={state.invalid ? 'dist-help dist-help--error' : 'dist-help'}>{state.invalid ? `${state.text}，${count}` : count}</span>}
              extra={
                suggested && suggested !== value ? (
                  <Notice
                    type="info"
                    action={
                      <Button size="sm" onClick={() => applySuggestion(field, suggested)}>
                        用这个
                      </Button>
                    }
                  >
                    建议：{suggested}
                  </Notice>
                ) : undefined
              }
            >
              <Textarea
                ref={el => {
                  inputs.current[field] = el
                }}
                name={field}
                rows={field === 'title' ? 2 : 3}
                value={value}
                error={state.invalid}
                aria-invalid={state.invalid}
                onChange={next => onDraft({ [field]: next })}
              />
            </FormItem>
          )
        })}
        <FormItem label="封面">
          <div className="dist-cover">
            {coverNotice}
            {choices.length > 0 && (
              <RadioCardGroup
                columns={2}
                value={choices.some(image => image.url === selected && !coverTooSmall(platform, image)) ? selected : undefined}
                onChange={(url: string) => onDraft({ coverURL: url, coverError: '' })}
                options={choices.map(image => {
                  const small = coverTooSmall(platform, image)
                  return {
                    value: image.url,
                    icon: <img className="dist-cover-thumb" src={image.url} alt="" loading="lazy" referrerPolicy="no-referrer" />,
                    title: image.width && image.height ? `${image.width}×${image.height}` : '尺寸未知',
                    badge: small ? (
                      <Tag size="sm" color="error">太小</Tag>
                    ) : image.current ? (
                      <Tag size="sm">现在</Tag>
                    ) : image.uploaded ? (
                      <Tag size="sm" color="blue">上传</Tag>
                    ) : undefined,
                    disabled: small,
                  }
                })}
              />
            )}
            <Upload
              accept="image/*"
              disabled={draft.uploading}
              drag={{
                icon: draft.uploading ? <SpinIcon /> : <ImageUp />,
                title: draft.uploading ? '正在上传…' : '上传图片',
                description: draft.uploading ? undefined : platform.cover_min_width ? `点选、拖入或粘贴，至少 ${platform.cover_min_width}×${platform.cover_min_height}` : '点选、拖入或粘贴',
              }}
              onSelect={files => files[0] && onUpload(files[0])}
            />
          </div>
        </FormItem>
        <div className="dist-actions">
          {draft.error && <Notice type="error">{draft.error}</Notice>}
          <Popconfirm
            open={confirming}
            onOpenChange={openConfirm}
            title={`确认${platform.action}？`}
            description="检查通过就公开发布"
            okText="同步"
            onConfirm={onSave}
          >
            <Button variant="filled" color="primary" loading={draft.saving}>
              {draft.saving ? '正在保存…' : `保存并${platform.action}`}
            </Button>
          </Popconfirm>
        </div>
      </Form>
    </>
  )
}
