import { useState, type KeyboardEvent } from 'react'
import { AlignLeft, FileText, Link2, PencilLine } from 'lucide-react'
import { Card, Form, FormItem, Input, Notice, Radio, RadioGroup, Select, SettingsRow, Switch, Tag, Textarea, UploadFileList } from 'lark-design'
import { AssetSelect } from '../app/AssetSelect'
import type { EditorController, EditorState } from './controller'
import { DragGrip, useDragSort } from './drag'
import { SITE_AUTHOR_MAX, SITE_SUMMARY_MAX, SITE_TAGS_MAX, type SiteEditor, type SiteFooterView, type SiteSegmentView, type SiteView } from './site'

// FoodTalks 编辑器左栏：导入后收成的一行、排版设置（版式、排版策略、拖尾方案）、文章底部拖尾（总开关与各段）、文章顶部信息（只进预览头）。

const KIND_ICON = { link: <Link2 />, file: <FileText />, text: <AlignLeft /> }

/** 导入后导入区收成一行，点它或右边的笔展开重新导入。 */
export function SiteImportSummary({ ctl, imported }: { ctl: EditorController; imported: NonNullable<SiteView['imported']> }) {
  const expand = () => ctl.site()?.expandImport()
  return (
    <UploadFileList
      type="simple-text"
      files={[{ uid: 'imported', name: imported.text, icon: KIND_ICON[imported.kind] }]}
      onItemClick={expand}
      itemLabel={() => '展开导入框'}
      operations={[{ key: 'expand', icon: <PencilLine />, label: '换一篇', onClick: expand }]}
    />
  )
}

export function SitePanels({ ctl, state, view }: { ctl: EditorController; state: EditorState; view: SiteView }) {
  const site = ctl.site()
  if (!site) return null
  return (
    <>
      <SettingsCard ctl={ctl} state={state} site={site} view={view} />
      {view.footer && <TrailerCard site={site} footer={view.footer} />}
      <MetaCard site={site} view={view} />
    </>
  )
}

/** 整篇排版的高频设置：版式、原创/转载、拖尾方案。摆在最上面，首屏一眼看到。 */
function SettingsCard({ ctl, state, site, view }: { ctl: EditorController; state: EditorState; site: SiteEditor; view: SiteView }) {
  const footer = view.footer
  const variants = state.variants ?? []
  const currentPackId = state.account?.id ?? ''
  return (
    <Card className="ed-ft-card" role="region" aria-label="排版设置">
      <div className="ed-card-head">
        <span className="ed-card-title">排版设置</span>
      </div>
      <div className="ed-bottom-rows">
        {variants.length > 1 && (
          <SettingsRow label="版式">
            <RadioGroup type="button" value={currentPackId} disabled={state.switching} onChange={id => ctl.switchAccount(id)}>
              {variants.map(variant => (
                <Radio key={variant.id} value={variant.id}>
                  {variant.variantLabel || variant.accountName}
                </Radio>
              ))}
            </RadioGroup>
          </SettingsRow>
        )}
        <SettingsRow label="排版策略">
          <RadioGroup type="button" value={view.strategy} onChange={value => site.setStrategy(value === 'repost' ? 'repost' : 'original')}>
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
              disabled={!footer.editable}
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
    </Card>
  )
}

function TrailerCard({ site, footer }: { site: SiteEditor; footer: SiteFooterView }) {
  return (
    <Card className="ed-ft-card" role="region" aria-label="文章底部拖尾">
      <div className="ed-card-head">
        <span className="ed-card-title">文章底部拖尾</span>
        <span className="ed-bottom-master">
          <span id="ed-ft-master-label">本文显示</span>
          <Switch size="sm" aria-labelledby="ed-ft-master-label" checked={footer.enabled} disabled={!footer.editable} onChange={site.setFooterEnabled} />
        </span>
      </div>
      {footer.enabled && footer.missingAssets.length > 0 && (
        <Notice type="warning" title="有启用区块缺少图片素材">
          {footer.missingAssets.map(item => `${item.blockLabel}（${item.assetId}）`).join('、')}
        </Notice>
      )}
      {footer.enabled ? (
        <Segments site={site} footer={footer} />
      ) : (
        <div className="ed-bottom-note">本篇不带底部拖尾，预览和复制都没有。</div>
      )}
    </Card>
  )
}

function MetaCard({ site, view }: { site: SiteEditor; view: SiteView }) {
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
        <FormItem label="标题" required>
          <Input value={meta.title} onChange={site.setTitle} autoComplete="off" />
        </FormItem>
        <FormItem label="作者" required>
          <Input
            value={meta.author}
            onChange={site.setAuthor}
            maxLength={SITE_AUTHOR_MAX}
            autoComplete="off"
            suffix={<span className="ed-ft-count">{`${meta.author.length}/${SITE_AUTHOR_MAX}`}</span>}
          />
        </FormItem>
        <FormItem label="摘要" required>
          <Textarea value={meta.summary} onChange={site.setSummary} rows={4} maxLength={SITE_SUMMARY_MAX} showCount placeholder="请输入文章摘要" />
        </FormItem>
        <FormItem label="标签">
          <div className="ed-ft-tags">
            {meta.tags.map(tag => (
              <Tag key={tag} closable onClose={() => site.setTags(meta.tags.filter(item => item !== tag))}>
                {tag}
              </Tag>
            ))}
            {meta.tags.length < SITE_TAGS_MAX && (
              <Input className="ed-ft-tag-input" size="sm" value={draft} onChange={setDraft} onKeyDown={addTag} placeholder="添加标签" />
            )}
          </div>
        </FormItem>
      </Form>
    </Card>
  )
}

// 各段：提示声明钉在最前、不带把手（拖动只量带 data-drag-key 的），其余按把手拖动排序。
function Segments({ site, footer }: { site: SiteEditor; footer: SiteFooterView }) {
  const drag = useDragSort((key, to) => site.moveSegment(key, to))
  const count = footer.segments.length
  return (
    <div className="ed-ft-segments" role="list" aria-label="拖尾模块" ref={drag.listRef}>
      {footer.tip && (
        <div className="ed-ft-segment" role="listitem">
          <SegmentRow site={site} footer={footer} row={footer.tip} />
        </div>
      )}
      {footer.segments.map((row, index) => (
        <div key={row.key} className={`ed-ft-segment ${drag.itemClass(row.key, index, count)}`} role="listitem" data-drag-key={row.key}>
          <SegmentRow site={site} footer={footer} row={row} onGrip={footer.editable ? event => drag.start(row.key, index, event) : undefined} />
        </div>
      ))}
    </div>
  )
}

function SegmentRow({
  site,
  footer,
  row,
  onGrip,
}: {
  site: SiteEditor
  footer: SiteFooterView
  row: SiteSegmentView
  onGrip?: Parameters<typeof DragGrip>[0]['onPointerDown']
}) {
  const disabled = !footer.editable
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
        onReset={image.overridden ? () => site.resetImage(row.key) : undefined}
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
