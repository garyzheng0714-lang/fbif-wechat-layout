import { useState } from 'react'
import { Button, Empty, EntityTag, Form, FormItem, Icons, Input, Modal, Notice, RadioCardGroup, Select, Tag, Textarea, Upload } from 'lark-design'
import type { SiteMeta, SiteStrategy } from './site'
import { isValidRejectNote, type SitePublishController } from './site-publish'

// FoodTalks 编辑器弹窗集合：发布设置与确认弹窗（封面/分类/来源就地可改 + 带真名头像责任编辑）、自动转载不发弹窗、8 小时内下线弹窗。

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
      {publish.confirmOpen && <PublishConfirmModal publish={publish} meta={meta} strategy={strategy} />}
      {publish.rejectOpen && <RejectModal publish={publish} mobile={mobile} />}
      {publish.unpublishOpen && <UnpublishModal publish={publish} />}
    </>
  )
}

function PublishConfirmModal({
  publish,
  meta,
  strategy,
}: {
  publish: SitePublishController
  meta: SiteMeta
  strategy: SiteStrategy
}) {
  const [pickingCover, setPickingCover] = useState(false)
  const precheck = publish.precheck
  const categories = publish.metaInfo?.categories?.length ? publish.metaInfo.categories : FALLBACK_CATEGORIES
  const candidates = publish.candidateImages
  const selectedIndex = candidates.findIndex(url => url === publish.coverUrl)

  const coverTrimmed = publish.coverUrl.trim()
  const sourceTrimmed = publish.sourceName.trim()
  const missingCover = !coverTrimmed
  const missingRepostSource = strategy === 'repost' && !sourceTrimmed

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

  const warnings = precheck?.warnings || []
  const unresolvedProofread = precheck?.unresolved_proofread || 0
  const publisher = precheck?.publisher || publish.metaInfo?.publisher || publish.reprint?.publisher
  const canConfirm = liveBlockers.length === 0 && !!publisher?.name && !publish.coverUploading
  const tags = (precheck?.resolved_tags?.length ? precheck.resolved_tags : meta.tags).filter(
    t => t && !['标签1', '标签2', '标签3'].includes(t),
  )

  const handleUploadCover = async (files: File[]) => {
    const file = files[0]
    if (!file) return
    await publish.uploadCoverFile(file)
    setPickingCover(false)
  }

  return (
    <Modal
      open
      title="发布到 FoodTalks"
      onClose={publish.closePublishConfirm}
      footer={
        <div className="ed-modal-foot">
          <Button variant="outlined" onClick={publish.closePublishConfirm} disabled={publish.publishing}>
            取消
          </Button>
          <Button variant="filled" color="primary" disabled={!canConfirm} loading={publish.publishing} onClick={() => void publish.confirmPublish()}>
            确认发布
          </Button>
        </div>
      }
    >
      <div className="ed-confirm-body">
        <div className="ed-confirm-hero">
          {coverTrimmed ? (
            <img className="ed-confirm-cover" src={coverTrimmed} alt="文章封面" />
          ) : (
            <div className="ed-confirm-cover ed-confirm-cover--empty">
              <Icons.Image />
            </div>
          )}
          <div className="ed-confirm-head-info">
            <div className="ed-confirm-title">{meta.title || '未填写标题'}</div>
            <div className="ed-confirm-cover-actions">
              <Button variant="outlined" size="sm" onClick={() => setPickingCover(v => !v)}>
                {pickingCover ? '收起封面选择' : '更换封面'}
              </Button>
              <Upload accept="image/*" onSelect={files => void handleUploadCover(files)}>
                <Button variant="outlined" size="sm" icon={<Icons.Upload />} loading={publish.coverUploading}>
                  上传本地图
                </Button>
              </Upload>
            </div>
          </div>
        </div>

        {pickingCover && (
          <div className="ed-inline-cover-picker">
            {candidates.length ? (
              <RadioCardGroup
                className="ed-cover-grid"
                columns={3}
                value={selectedIndex >= 0 ? String(selectedIndex) : undefined}
                options={candidates.map((url, i) => ({
                  value: String(i),
                  title: <img src={url} alt="" loading="lazy" />,
                }))}
                onChange={(value: string) => {
                  const picked = candidates[Number(value)]
                  if (picked) {
                    publish.setCoverUrl(picked)
                    setPickingCover(false)
                  }
                }}
              />
            ) : (
              <Empty description="正文里没有可选图片，请直接上传本地图" />
            )}
          </div>
        )}

        <Form layout="vertical" className="ed-ft-form ed-confirm-form">
          <div className="ed-confirm-grid">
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
        </Form>

        <div className="ed-confirm-rows">
          <div className="ed-confirm-row">
            <span className="ed-confirm-label">标签</span>
            <span className="ed-confirm-value ed-confirm-tags">
              {tags.length ? tags.map(t => <Tag key={t} size="sm">{t}</Tag>) : <span className="ed-confirm-muted">无标签</span>}
            </span>
          </div>
          <div className="ed-confirm-row">
            <span className="ed-confirm-label">责任编辑</span>
            <span className="ed-confirm-value">
              {publisher?.name ? (
                <EntityTag name={publisher.name} avatar={publisher.avatar_url} kind="person" size="sm" />
              ) : (
                <span className="ed-confirm-danger">缺少真实姓名</span>
              )}
            </span>
          </div>
        </div>

        {liveBlockers.length > 0 && (
          <Notice type="error" title="存在阻断项，暂不可发布">
            <ul className="ed-confirm-list">
              {liveBlockers.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </Notice>
        )}

        {(warnings.length > 0 || unresolvedProofread > 0) && (
          <Notice type="warning" title="发布前提醒">
            <ul className="ed-confirm-list">
              {unresolvedProofread > 0 && <li>还有 {unresolvedProofread} 处 AI 校对错字提醒未改正，确认无误可直接发布</li>}
              {warnings.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </Notice>
        )}
      </div>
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
