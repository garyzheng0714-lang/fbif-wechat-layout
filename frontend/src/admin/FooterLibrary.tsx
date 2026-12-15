import { useMemo, useState } from 'react'
import { Button, Checkbox, Collapse, Form, FormItem, Input, Notice, PageSection, Popconfirm, Switch, Table, Tag, type TableColumn } from 'lark-design'
import { ArrowDown, ArrowUp, Plus, RotateCcw } from 'lucide-react'
import { AssetSelect } from '../app/AssetSelect'
import type { AssetOption } from '../lib/assets'
import { clone } from '../lib/json'
import { ConfirmIconButton } from '../lib/overlay-trigger'
import { RawJSON } from './BlocksEditor'
import { TextAreaField } from './common'
import type { AdminKernel, Json } from './kernel'
import { defaultFooterData } from './rule-data'

// 页脚内容库（只有 FoodTalks 网站账号）：旧版页脚兼容内容。片段的 HTML、顺序、哪些预设带哪些片段、默认用哪个预设。

const extractImgSrc = (lines: string[]) => lines.join('\n').match(/<img[^>]+src\s*=\s*["']([^"']+)["']/i)?.[1] ?? null
const replaceImgSrc = (lines: string[], src: string) => lines.map(l => l.replace(/(<img[^>]+src\s*=\s*["'])([^"']+)(["'])/i, `$1${src}$3`))

/** 缺的部分按默认页脚库补上（只用来显示，改了才写回）：缺的片段用默认内容，没有默认的给空片段；缺顺序、预设也补上。 */
function filled(k: AdminKernel, raw: Json) {
  const base = defaultFooterData(k)
  const state = clone(raw || {})
  if (!state.segments) state.segments = {}
  if (!Array.isArray(state.segment_order)) state.segment_order = base.segment_order
  if (!Array.isArray(state.presets)) state.presets = base.presets
  if (state.enabled == null) state.enabled = base.enabled
  if (!state.active_preset_id) state.active_preset_id = base.active_preset_id
  const keys = [...new Set<string>([...state.segment_order, ...k.FOOTER_SEGMENT_ORDER_DEFAULT, ...Object.keys(state.segments)])].filter(x => x && x !== 'tip')
  for (const key of keys) {
    if (!state.segments[key]) state.segments[key] = base.segments[key] || { html_lines: [] }
    if (!Array.isArray(state.segments[key].html_lines)) state.segments[key].html_lines = []
  }
  const ordered: string[] = state.segment_order.length ? [...state.segment_order] : [...base.segment_order]
  for (const key of keys) if (!ordered.includes(key)) ordered.push(key)
  return { state, order: ordered.filter(x => x !== 'tip') }
}

function validateFooterData(k: AdminKernel, data: Json): string {
  if (data.segments !== undefined && (!data.segments || typeof data.segments !== 'object' || Array.isArray(data.segments))) return 'segments 必须是对象'
  for (const [key, segment] of Object.entries<Json>(data.segments || {})) {
    if (!segment || typeof segment !== 'object' || !Array.isArray(segment.html_lines)) return `片段 ${key} 的 html_lines 必须是数组`
    const error = k.validateFooterHTMLLines(segment.html_lines)
    if (error) return `片段 ${key}：内容不安全：${error}`
  }
  if (data.presets !== undefined && !Array.isArray(data.presets)) return 'presets 必须是数组'
  return ''
}

export function FooterLibrary({
  k,
  scope,
  footer,
  original,
  assetLibrary,
  onChange,
}: {
  k: AdminKernel
  /** 页脚里的图按哪一组素材取，和 FoodTalks 页脚渲染同一组。 */
  scope: string
  footer: Json
  original: Json
  assetLibrary: Json
  onChange: (footer: Json) => void
}) {
  const { state, order } = useMemo(() => filled(k, footer), [k, footer])
  const dirty = JSON.stringify(footer) !== JSON.stringify(original)
  const emit = (mutate: (next: Json) => void) => {
    const next = clone(state)
    mutate(next)
    onChange(next)
  }
  const activePreset = state.presets.find((p: Json) => p.id === state.active_preset_id) || {}
  const previewHTML = state.enabled ? k.buildFooterHtml(activePreset.segments || {}, state, assetLibrary, scope) : ''
  const imageAssets: AssetOption[] = k
    .normalizeAssets(assetLibrary)
    .filter(a => a.type === 'image' && k.assetAllowedInScope(a, scope))
    .map(a => ({ id: a.id, label: a.label || a.id, thumb: k.siteURL(a.url) }))
  const thumbOf = (src: string) => k.resolveAssetThumb(src, assetLibrary, scope)

  const move = (key: string, delta: number) =>
    emit(next => {
      const list = [...order]
      const from = list.indexOf(key)
      const to = from + delta
      if (from < 0 || to < 0 || to >= list.length) return
      ;[list[from], list[to]] = [list[to], list[from]]
      next.segment_order = list
    })

  const presetColumns: TableColumn<Json>[] = [
    {
      key: 'name',
      title: '预设名',
      width: 180,
      render: (_, p, i) => <PresetName value={p.name} onChange={name => emit(next => (next.presets[i].name = name))} />,
    },
    ...['tip', ...order].map(key => ({
      key,
      title: k.segmentLabel(key),
      align: 'center' as const,
      render: (_: unknown, p: Json, i: number) => (
        <Checkbox
          aria-label={`${p.name}：${k.segmentLabel(key)}`}
          checked={!!p.segments?.[key]}
          onChange={on =>
            emit(next => {
              next.presets[i].segments = { ...(next.presets[i].segments || {}), [key]: on }
            })
          }
        />
      ),
    })),
    {
      key: 'default',
      title: '默认',
      width: 112,
      render: (_, p) =>
        p.id === state.active_preset_id ? (
          <Tag color="blue">当前默认</Tag>
        ) : (
          <Button size="sm" onClick={() => emit(next => (next.active_preset_id = p.id))}>
            设为默认
          </Button>
        ),
    },
    {
      key: 'delete',
      title: '',
      width: 56,
      align: 'right',
      render: (_, p, i) => (
        <ConfirmIconButton
          title={`删除预设「${p.name}」？`}
          label={`删除预设${p.name}`}
          onConfirm={() =>
            emit(next => {
              next.presets = next.presets.filter((_: Json, j: number) => j !== i)
              if (next.active_preset_id === p.id && next.presets.length) next.active_preset_id = next.presets[0].id
            })
          }
        />
      ),
    },
  ]

  return (
    <div className="admin-stack">
      <div className="admin-toolbar">
        <span className="admin-switch-label">
          <Switch aria-label="默认输出页脚" checked={state.enabled === true} onChange={on => emit(next => (next.enabled = on))} />
          <span>默认输出页脚</span>
        </span>
        <span className="admin-toolbar__end">
          <Button icon={<RotateCcw />} disabled={!dirty} onClick={() => onChange(clone(original))}>
            撤销页脚改动
          </Button>
        </span>
      </div>
      <div className="admin-params">
        <div className="admin-params__form">
          <Collapse
            items={order.map((key, index) => ({
              key,
              header: (
                <span className="admin-inline">
                  <span>{k.segmentLabel(key)}</span>
                  {k.FOOTER_SEGMENTS_DEFAULT[key] && JSON.stringify(state.segments[key].html_lines) !== JSON.stringify(k.FOOTER_SEGMENTS_DEFAULT[key].html_lines) && (
                    <Tag size="sm" color="orange">
                      已改
                    </Tag>
                  )}
                </span>
              ),
              content: (
                <SegmentEditor
                  k={k}
                  segKey={key}
                  lines={state.segments[key].html_lines}
                  defaults={k.FOOTER_SEGMENTS_DEFAULT[key] || original?.segments?.[key]}
                  imageAssets={imageAssets}
                  thumbOf={thumbOf}
                  onLines={lines => emit(next => (next.segments[key].html_lines = lines))}
                  onMove={order.length > 1 ? delta => move(key, delta) : undefined}
                  first={index === 0}
                  last={index === order.length - 1}
                />
              ),
            }))}
          />
        </div>
        <aside className="admin-params__preview">
          <PageSection title="页脚预览" variant="card">
            {previewHTML ? <div className="admin-footer-preview" dangerouslySetInnerHTML={{ __html: previewHTML }} /> : <Notice type="info" title="现在默认不输出页脚" />}
          </PageSection>
        </aside>
      </div>
      <PageSection
        title="预设"
        variant="plain"
        extra={
          <Button
            size="sm"
            icon={<Plus />}
            onClick={() =>
              emit(next => {
                next.presets.push({
                  id: `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                  name: '新预设',
                  segments: Object.fromEntries(['tip', ...order].map(key => [key, false])),
                })
              })
            }
          >
            新增预设
          </Button>
        }
      >
        <Table columns={presetColumns} data={state.presets} rowKey="id" scroll={{ x: 'max-content' }} />
      </PageSection>
      <Collapse
        items={[
          {
            key: 'json',
            header: '高级：直接改 JSON',
            content: <RawJSON value={state} validate={data => validateFooterData(k, data)} onApply={onChange} />,
          },
        ]}
      />
    </div>
  )
}

function PresetName({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <Input size="sm" aria-label="预设名称" value={value} onChange={onChange} />
}

function SegmentEditor({
  k,
  segKey,
  lines,
  defaults,
  imageAssets,
  thumbOf,
  onLines,
  onMove,
  first,
  last,
}: {
  k: AdminKernel
  segKey: string
  lines: string[]
  defaults: Json
  imageAssets: AssetOption[]
  thumbOf: (src: string) => string
  onLines: (lines: string[]) => void
  /** 调整这一段在页脚里的位置；只有一段时不给。 */
  onMove?: (delta: -1 | 1) => void
  first: boolean
  last: boolean
}) {
  const [imgError, setImgError] = useState('')
  const [htmlError, setHtmlError] = useState('')
  const [imgText, setImgText] = useState<string | null>(null)
  const [htmlText, setHtmlText] = useState<string | null>(null)
  const src = extractImgSrc(lines)
  const savedHTMLError = k.validateFooterHTMLLines(lines)

  const commitImg = () => {
    if (imgText == null) return
    const url = imgText.trim()
    if (!url) return setImgError('请输入图片链接')
    if (!k.isSafeFooterURL(url)) return setImgError('图片链接只允许 HTTPS 或站内路径')
    setImgError('')
    setImgText(null)
    onLines(replaceImgSrc(lines, url))
  }
  const commitHTML = () => {
    if (htmlText == null) return
    const next = htmlText.split('\n')
    const error = k.validateFooterHTMLLines(next)
    if (error) return setHtmlError(`内容不安全：${error}`)
    setHtmlError('')
    setHtmlText(null)
    onLines(next)
  }

  return (
    <Form layout="horizontal" labelWidth={200} className="admin-param-form">
      {src != null && (
        <FormItem label="图片链接" help={imgError}>
          <Input aria-label={`${k.segmentLabel(segKey)}图片链接`} error={!!imgError} value={imgText ?? src} onChange={setImgText} onBlur={commitImg} />
        </FormItem>
      )}
      {src != null && imageAssets.length > 0 && (
        <FormItem label="从素材库选图">
          <AssetSelect
            value={src}
            thumb={thumbOf(src)}
            assets={imageAssets}
            emptyLabel={false}
            placeholder="保持当前链接"
            onChange={ref => onLines(replaceImgSrc(lines, ref))}
          />
        </FormItem>
      )}
      <FormItem label="HTML 内容" help={htmlError || (savedHTMLError ? `内容不安全：${savedHTMLError}` : undefined)}>
        <TextAreaField code label={`${k.segmentLabel(segKey)}HTML 内容`} rows={6} value={htmlText ?? lines.join('\n')} onChange={setHtmlText} onBlur={commitHTML} />
      </FormItem>
      {/* 折叠面板的标题整条是按钮，里面不能再放按钮，调顺序放在展开后的面板里 */}
      {(onMove || defaults) && (
        <FormItem label=" ">
          <span className="admin-row-actions">
            {onMove && (
              <>
                <Button size="sm" icon={<ArrowUp />} disabled={first} onClick={() => onMove(-1)}>
                  上移
                </Button>
                <Button size="sm" icon={<ArrowDown />} disabled={last} onClick={() => onMove(1)}>
                  下移
                </Button>
              </>
            )}
            {defaults && (
              <Popconfirm title={`把「${k.segmentLabel(segKey)}」重置为默认内容？`} okText="重置" onConfirm={() => onLines(clone(defaults.html_lines))}>
                <Button size="sm" icon={<RotateCcw />}>
                  重置为默认
                </Button>
              </Popconfirm>
            )}
          </span>
        </FormItem>
      )}
    </Form>
  )
}
