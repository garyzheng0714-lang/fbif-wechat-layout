import { useEffect, useState, type KeyboardEvent } from 'react'
import { Card, Collapse, Form, FormItem, Icons, Input, Notice, Radio, RadioGroup, Select, SettingsRow, Switch, Tag, Textarea, UploadFileList } from 'lark-design'
import { AssetSelect } from '../app/AssetSelect'
import { CheckCard } from './CheckCard'
import type { EditorController, EditorState } from './controller'
import { DragGrip, useDragSort } from './drag'
import { SITE_AUTHOR_MAX, SITE_SUMMARY_MAX, SITE_TAGS_MAX, type SiteEditor, type SiteFooterView, type SiteSegmentView, type SiteView } from './site'
import type { ReprintJobView, SitePublishController } from './site-publish'

// FoodTalks 编辑器左栏：
//   - 导入后收成的一行（自动转载单显示原文标题与查看原文入口）；
//   - AI 校对（按需出现，零问题自动隐藏，不展示选稿依据）；
//   - 文章顶部信息（保持原样 4 项：标题、作者、摘要、标签，不塞封面/分类/来源与红星号）；
//   - 排版设置与文章底部拖尾（排好版后默认折叠成清爽单行，空态默认展开）。

const KIND_ICON = { link: <Icons.Link />, file: <Icons.FileText />, text: <Icons.AlignLeft /> }

/** 导入后导入区收成一行，点它或右边的笔展开重新导入。 */
export function SiteImportSummary({ ctl, imported }: { ctl: EditorController; imported: NonNullable<SiteView['imported']> }) {
  const expand = () => ctl.site()?.expandImport()
  return (
    <UploadFileList
      type="simple-text"
      files={[{ uid: 'imported', name: imported.text, icon: KIND_ICON[imported.kind] }]}
      onItemClick={expand}
      itemLabel={() => '展开导入框'}
      operations={[{ key: 'expand', icon: <Icons.Edit />, label: '换一篇', onClick: expand }]}
    />
  )
}

/** 自动转载单顶部收起的一行：显示原文标题或链接，并提供查看原文入口。 */
export function ReprintImportSummary({ job }: { job: ReprintJobView }) {
  const label = job.title || job.source_url || `自动转载 #${job.job_id}`
  const openSource = () => {
    if (job.source_url) window.open(job.source_url, '_blank', 'noopener,noreferrer')
  }
  return (
    <UploadFileList
      type="simple-text"
      files={[{ uid: `reprint-${job.job_id}`, name: label, icon: <Icons.Link /> }]}
      onItemClick={job.source_url ? openSource : undefined}
      itemLabel={() => '查看原文'}
      operations={job.source_url ? [{ key: 'source', icon: <Icons.ExternalLink />, label: '查看原文', onClick: openSource }] : []}
    />
  )
}

export function SitePanels({
  ctl,
  state,
  view,
  publish,
  hideCheck = false,
}: {
  ctl: EditorController
  state: EditorState
  view: SiteView
  publish?: SitePublishController | null
  hideCheck?: boolean
}) {
  const site = ctl.site()
  const hasArticle = state.chrome?.view === 'article'
  // 还没导入/排版文章时，左栏只保留账号选择与导入框，不展示空的正文信息、排版设置与底部拖尾干扰视线（与公众号空态一致）。
  if (!site || !hasArticle) return null
  const readOnly = !!publish?.enabled && publish.isReprintMode && !!publish.reprint && !publish.reprint.can_edit

  if (publish?.enabled) {
    return (
      <>
        {!hideCheck && publish.checkState && publish.checkActions && (
          <CheckCard
            actions={publish.checkActions}
            check={publish.checkState}
            blockNotice={publish.hasBlockRisk ? '存在阻断级风险项，请先修改正文消除风险后再发布' : ''}
            hideWhenClean
          />
        )}
        <MetaCard site={site} view={view} readOnly={readOnly} />
        <SettingsCard ctl={ctl} state={state} site={site} view={view} readOnly={readOnly} defaultCollapsed />
        {view.footer && <TrailerCard site={site} footer={view.footer} readOnly={readOnly} defaultCollapsed />}
      </>
    )
  }

  return (
    <>
      <SettingsCard ctl={ctl} state={state} site={site} view={view} defaultCollapsed />
      {view.footer && <TrailerCard site={site} footer={view.footer} defaultCollapsed />}
      <MetaCard site={site} view={view} />
    </>
  )
}

/** 整篇排版的高频设置：版式、原创/转载、拖尾方案。有文章时默认折叠成清爽单行。 */
function SettingsCard({
  ctl,
  state,
  site,
  view,
  readOnly = false,
  defaultCollapsed = false,
}: {
  ctl: EditorController
  state: EditorState
  site: SiteEditor
  view: SiteView
  readOnly?: boolean
  defaultCollapsed?: boolean
}) {
  const [open, setOpen] = useState(!defaultCollapsed)
  useEffect(() => {
    setOpen(!defaultCollapsed)
  }, [defaultCollapsed])

  const footer = view.footer
  const variants = state.variants ?? []
  const currentPackId = state.account?.id ?? ''
  const strategyLabel = view.strategy === 'original' ? '原创' : '转载'
  const presetLabel = footer
    ? footer.presetOverride
      ? footer.presets.find(p => p.id === footer.presetOverride)?.name || '自定义'
      : footer.autoPreset?.name || '自动匹配'
    : ''
  const summary = presetLabel ? `${strategyLabel} / ${presetLabel}` : strategyLabel

  const body = (
    <div className="ed-bottom-rows">
      {variants.length > 1 && (
        <SettingsRow label="版式">
          <RadioGroup type="button" value={currentPackId} disabled={state.switching || readOnly} onChange={id => ctl.switchAccount(id)}>
            {variants.map(variant => (
              <Radio key={variant.id} value={variant.id}>
                {variant.variantLabel || variant.accountName}
              </Radio>
            ))}
          </RadioGroup>
        </SettingsRow>
      )}
      <SettingsRow label="排版策略">
        <RadioGroup type="button" value={view.strategy} disabled={readOnly} onChange={value => site.setStrategy(value === 'repost' ? 'repost' : 'original')}>
          <Radio value="original">原创</Radio>
          <Radio value="repost">转载</Radio>
        </RadioGroup>
      </SettingsRow>
      {footer && footer.presets.length > 1 && (
        <SettingsRow label="拖尾方案" htmlFor="ed-ft-preset">
          <Select
            id="ed-ft-preset"
            className="ed-ft-preset-select"
            size="sm"
            disabled={!footer.editable || readOnly}
            value={footer.presetOverride}
            onChange={value => site.setPreset(value)}
            options={[
              { value: '', label: footer.autoPreset?.name ? `自动（${footer.autoPreset.name}）` : '自动匹配' },
              ...footer.presets.map(preset => ({ value: preset.id, label: preset.name })),
            ]}
          />
        </SettingsRow>
      )}
    </div>
  )

  return (
    <Card className="ed-ft-card ed-ft-fold-card">
      <Collapse
        className="ed-ft-collapse"
        iconPosition="right"
        activeKeys={open ? ['settings'] : []}
        onChange={keys => setOpen(keys.includes('settings'))}
        items={[
          {
            key: 'settings',
            header: <span className="ed-card-title">排版设置</span>,
            extra: !open ? <span className="ed-ft-fold-summary">{summary}</span> : undefined,
            content: body,
          },
        ]}
      />
    </Card>
  )
}

function TrailerCard({
  site,
  footer,
  readOnly = false,
  defaultCollapsed = false,
}: {
  site: SiteEditor
  footer: SiteFooterView
  readOnly?: boolean
  defaultCollapsed?: boolean
}) {
  const [open, setOpen] = useState(!defaultCollapsed)
  useEffect(() => {
    setOpen(!defaultCollapsed)
  }, [defaultCollapsed])

  const editable = footer.editable && !readOnly
  const summary = footer.enabled ? '已开启' : '已关闭'
  const body = (
    <div className="ed-ft-trailer-body">
      <SettingsRow label="本文显示">
        <Switch size="sm" aria-label="本文显示" checked={footer.enabled} disabled={!editable} onChange={site.setFooterEnabled} />
      </SettingsRow>
      {footer.enabled && footer.missingAssets.length > 0 && (
        <Notice type="warning" title="有启用区块缺少图片素材">
          {footer.missingAssets.map(item => `${item.blockLabel}（${item.assetId}）`).join('、')}
        </Notice>
      )}
      {footer.enabled ? (
        <Segments site={site} footer={footer} readOnly={readOnly} />
      ) : (
        <div className="ed-bottom-note">本篇不带底部拖尾，预览和复制都没有。</div>
      )}
    </div>
  )

  return (
    <Card className="ed-ft-card ed-ft-fold-card">
      <Collapse
        className="ed-ft-collapse"
        iconPosition="right"
        activeKeys={open ? ['trailer'] : []}
        onChange={keys => setOpen(keys.includes('trailer'))}
        items={[
          {
            key: 'trailer',
            header: <span className="ed-card-title">文章底部拖尾</span>,
            extra: !open ? <span className="ed-ft-fold-summary">{summary}</span> : undefined,
            content: body,
          },
        ]}
      />
    </Card>
  )
}

/** 文章顶部信息：保持原样 4 项（标题、作者、摘要、标签）；封面、网站分类、来源出处收进「发布到 FoodTalks」弹窗。 */
function MetaCard({
  site,
  view,
  readOnly = false,
}: {
  site: SiteEditor
  view: SiteView
  readOnly?: boolean
}) {
  const { meta } = view
  const [draft, setDraft] = useState('')
  const addTag = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
    event.preventDefault()
    const tag = draft.trim()
    if (!tag) return
    site.setTags([...meta.tags.filter(item => item !== tag), tag])
    setDraft('')
  }
  return (
    <Card className="ed-ft-card" role="region" aria-label="文章顶部信息">
      <div className="ed-card-head">
        <span className="ed-card-title">文章顶部信息</span>
      </div>
      <Form layout="vertical" className="ed-ft-form">
        <FormItem label="标题">
          <Input value={meta.title} onChange={site.setTitle} disabled={readOnly} autoComplete="off" />
        </FormItem>
        <FormItem label="作者">
          <Input
            value={meta.author}
            onChange={site.setAuthor}
            disabled={readOnly}
            maxLength={SITE_AUTHOR_MAX}
            autoComplete="off"
            suffix={<span className="ed-ft-count">{`${meta.author.length}/${SITE_AUTHOR_MAX}`}</span>}
          />
        </FormItem>
        <FormItem label="摘要">
          <Textarea value={meta.summary} onChange={site.setSummary} disabled={readOnly} rows={4} maxLength={SITE_SUMMARY_MAX} showCount placeholder="请输入文章摘要" />
        </FormItem>
        <FormItem label="标签">
          <div className="ed-ft-tags">
            {meta.tags.map(tag => (
              <Tag key={tag} closable={!readOnly} onClose={() => site.setTags(meta.tags.filter(item => item !== tag))}>
                {tag}
              </Tag>
            ))}
            {readOnly && meta.tags.length === 0 && <span className="ed-confirm-muted">无标签</span>}
            {!readOnly && meta.tags.length < SITE_TAGS_MAX && (
              <Input className="ed-ft-tag-input" size="sm" value={draft} onChange={setDraft} onKeyDown={addTag} placeholder="添加标签" />
            )}
          </div>
        </FormItem>
      </Form>
    </Card>
  )
}

// 各段：提示声明钉在最前、不带把手（拖动只量带 data-drag-key 的），其余按把手拖动排序。
function Segments({ site, footer, readOnly = false }: { site: SiteEditor; footer: SiteFooterView; readOnly?: boolean }) {
  const drag = useDragSort((key, to) => site.moveSegment(key, to))
  const count = footer.segments.length
  const editable = footer.editable && !readOnly
  return (
    <div className="ed-ft-segments" role="list" aria-label="拖尾模块" ref={drag.listRef}>
      {footer.tip && (
        <div className="ed-ft-segment" role="listitem">
          <SegmentRow site={site} footer={footer} row={footer.tip} readOnly={readOnly} />
        </div>
      )}
      {footer.segments.map((row, index) => (
        <div key={row.key} className={`ed-ft-segment ${drag.itemClass(row.key, index, count)}`} role="listitem" data-drag-key={row.key}>
          <SegmentRow site={site} footer={footer} row={row} readOnly={readOnly} onGrip={editable ? event => drag.start(row.key, index, event) : undefined} />
        </div>
      ))}
    </div>
  )
}

function SegmentRow({
  site,
  footer,
  row,
  readOnly = false,
  onGrip,
}: {
  site: SiteEditor
  footer: SiteFooterView
  row: SiteSegmentView
  readOnly?: boolean
  onGrip?: Parameters<typeof DragGrip>[0]['onPointerDown']
}) {
  const disabled = !footer.editable || readOnly
  const label = (
    <span className="ed-ft-segment-label">
      {onGrip ? <DragGrip onPointerDown={onGrip} /> : <span className="ed-grip-space" aria-hidden="true" />}
      {row.label}
    </span>
  )
  let detail = null
  if (row.image) {
    const image = row.image
    detail = (
      <AssetSelect
        value={image.value}
        thumb={image.thumb}
        assets={footer.assets}
        emptyLabel={false}
        disabled={disabled}
        onChange={ref => site.setImage(row.key, ref)}
        onReset={!disabled && image.overridden ? () => site.resetImage(row.key) : undefined}
      />
    )
  } else if (row.bdCard) {
    detail = (
      <AssetSelect
        value={row.bdCard.value}
        thumb={row.bdCard.thumb}
        assets={row.bdCard.options}
        emptyLabel="按规则默认"
        disabled={disabled}
        onChange={site.setBdCard}
      />
    )
  }
  return (
    <SettingsRow label={label} detail={row.checked ? detail : null}>
      <Switch size="sm" aria-label={row.label} checked={row.checked} disabled={disabled} onChange={checked => site.setSegment(row.key, checked)} />
    </SettingsRow>
  )
}
