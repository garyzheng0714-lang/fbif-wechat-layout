import { useMemo, useState } from 'react'
import {
  Button,
  Checkbox,
  Collapse,
  ColorPicker,
  Form,
  FormItem,
  Notice,
  Select,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Upload,
  openToast,
  type TableColumn,
} from 'lark-design'
import { ArrowDown, ArrowUp, ImageUp, Plus, Trash2 } from 'lucide-react'
import { AssetSelect } from '../app/AssetSelect'
import { assetIdOf } from '../lib/assets'
import { hasSegmentLabel, segmentLabel } from '../lib/footer-segments'
import { EmptyState, NumberField, TextAreaField, TextField } from './common'
import type { AdminKernel, BlockFieldDef, BlockTypeDef, Json } from './kernel'

// 底部区块（页脚默认结构）：bottom_blocks 模块的后台默认。
// 两种结构：schema_version≥2 时原创、转载各一套放在 presets[]，按页签切换编辑哪一套；否则顶层 blocks/order 一套。

const KIND_LABEL: Record<string, string> = { text: '文字', image: '图片', recommendations: '推荐文章', spacer: '间距' }
const KIND_ORDER = ['text', 'image', 'recommendations', 'spacer']

const isObj = (v: unknown): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v)
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v ?? null))
const isV2 = (m: Json) => Number(m?.schema_version) >= 2 && Array.isArray(m?.presets)

function assetsOf(lib: Json): Json[] {
  if (Array.isArray(lib)) return lib
  return isObj(lib) && Array.isArray(lib.assets) ? lib.assets : []
}

function inScope(asset: Json, scope: string) {
  const s = asset?.scope || 'global'
  return s === 'global' || s === scope
}

/** 整理成能编辑的样子（照旧版 normalizeModuleShape）。 */
function shape(raw: Json): Json {
  const mod = isObj(raw) ? clone(raw) : { schema_version: 2, enabled: false, presets: [] }
  const fix = (p: Json, i: number) => {
    if (!isObj(p.blocks)) p.blocks = {}
    if (!Array.isArray(p.order)) p.order = Object.keys(p.blocks)
    if (!String(p.id || '').trim()) p.id = `preset_${i + 1}`
  }
  if (isV2(mod)) {
    mod.schema_version = 2
    delete mod.blocks
    delete mod.order
    delete mod.gap
    mod.presets = mod.presets.map((p: Json, i: number) => {
      if (!isObj(p)) return { id: `preset_${i + 1}`, name: `预设${i + 1}`, order: [], blocks: {} }
      fix(p, i)
      return p
    })
    return mod
  }
  if (!isObj(mod.blocks)) mod.blocks = {}
  if (!Array.isArray(mod.order)) mod.order = Object.keys(mod.blocks)
  return mod
}

export function blockDisplayLabel(block: Json, type: BlockTypeDef | null, assetLibrary: Json, scope: string, blockID = ''): string {
  const custom = String(block?.display_name || '').trim()
  if (custom && custom !== String(type?.label || '').trim()) return custom
  if (hasSegmentLabel(blockID)) return segmentLabel(blockID)
  const f = isObj(block?.fields) ? block.fields : {}
  const title = typeof f.title === 'string' ? f.title.replace(/^[\s/]+|[\s/]+$/g, '').trim() : ''
  if (title) return title
  const intro = String(f.intro_text || f.caption || '').trim()
  if (intro) return intro
  const id = assetIdOf(f.image)
  const asset = assetsOf(assetLibrary).find(a => a?.id === id && inScope(a, scope))
  if (asset) return String(asset.label || '').trim()
  return custom || type?.label || block?.type || ''
}

interface Props {
  k: AdminKernel
  module: Json
  channel: 'mp' | 'ft'
  scope: string
  assetLibrary: Json
  onChange: (module: Json) => void
  onAddAsset: (asset: Json) => void
}

interface Row {
  id: string
  block: Json
  type: BlockTypeDef | null
  label: string
  index: number
}

export function BlocksEditor({ k, module, channel, scope, assetLibrary, onChange, onAddAsset }: Props) {
  const mod = useMemo(() => shape(module), [module])
  const [presetIndex, setPresetIndex] = useState(0)
  const [addType, setAddType] = useState('')
  const [expanded, setExpanded] = useState<string[]>([])
  const v2 = isV2(mod)
  const activeIndex = v2 && presetIndex < mod.presets.length ? presetIndex : 0
  const layerOf = (m: Json) => (isV2(m) ? (m.presets[activeIndex] ?? { blocks: {}, order: [] }) : m)
  const layer = layerOf(mod)

  /** 改一下：拿一份副本给 mutate 改，改完交出去。 */
  const edit = (mutate: (layer: Json, mod: Json) => void) => {
    const next = shape(mod)
    mutate(layerOf(next), next)
    onChange(shape(next))
  }
  const editBlock = (id: string, mutate: (block: Json) => void) =>
    edit(L => {
      if (L.blocks[id]) mutate(L.blocks[id])
    })

  const types = k.blockTypesForChannel(channel)
  const addOptions = KIND_ORDER.flatMap(kind =>
    types.filter(t => (t.kind ?? 'image') === kind).map(t => ({ value: t.type, label: `${KIND_LABEL[kind]}：${t.label}`, text: t.label })),
  )

  const addBlock = () => {
    const type = k.getBlockType(addType)
    if (!type) return
    let newID = ''
    edit(L => {
      let id = type.type
      for (let i = 2; L.blocks[id]; i++) id = `${type.type}_${i}`
      newID = id
      L.blocks[id] = { type: type.type, display_name: type.label || type.type, enabled: true, fields: k.defaultFieldsForType(type.type) }
      L.order.push(id)
    })
    setExpanded(prev => [...prev, newID])
  }

  const move = (id: string, delta: number) =>
    edit(L => {
      const from = L.order.indexOf(id)
      const to = from + delta
      if (from < 0 || to < 0 || to >= L.order.length) return
      ;[L.order[from], L.order[to]] = [L.order[to], L.order[from]]
    })

  const remove = (id: string) => {
    edit(L => {
      delete L.blocks[id]
      L.order = L.order.filter((x: string) => x !== id)
    })
    setExpanded(prev => prev.filter(x => x !== id))
  }

  const order: string[] = layer.order.filter((id: string) => layer.blocks[id])
  const rows: Row[] = order.map((id, index) => {
    const block = layer.blocks[id]
    const type = k.getBlockType(block.type)
    return { id, block, type, index, label: blockDisplayLabel(block, type, assetLibrary, scope, id) || id }
  })

  const columns: TableColumn<Row>[] = [
    {
      key: 'enabled',
      title: '默认显示',
      width: 96,
      render: (_, row) => (
        <Switch size="sm" aria-label={`${row.label}默认显示`} checked={row.block.enabled !== false} onChange={on => editBlock(row.id, b => (b.enabled = on))} />
      ),
    },
    { key: 'label', title: '区块', render: (_, row) => row.label },
    {
      key: 'kind',
      title: '类型',
      width: 120,
      render: (_, row) => <Tag size="sm">{KIND_LABEL[row.type?.kind ?? ''] ?? row.type?.label ?? row.block.type}</Tag>,
    },
    {
      key: 'actions',
      title: '',
      width: 132,
      align: 'right',
      render: (_, row) => (
        <span className="admin-row-actions">
          <Tooltip title="上移">
            <Button variant="icon" size="sm" icon={<ArrowUp />} aria-label={`上移${row.label}`} disabled={row.index === 0} onClick={() => move(row.id, -1)} />
          </Tooltip>
          <Tooltip title="下移">
            <Button variant="icon" size="sm" icon={<ArrowDown />} aria-label={`下移${row.label}`} disabled={row.index === rows.length - 1} onClick={() => move(row.id, 1)} />
          </Tooltip>
          <Tooltip title="删除">
            <Button variant="icon" size="sm" icon={<Trash2 />} aria-label={`删除${row.label}`} onClick={() => remove(row.id)} />
          </Tooltip>
        </span>
      ),
    },
  ]

  return (
    <div className="admin-stack">
      <div className="admin-toolbar">
        <span className="admin-switch-label">
          <Switch aria-label="新文章默认显示" checked={mod.enabled !== false} onChange={on => edit((_, m) => (m.enabled = on))} />
          <span>{channel === 'ft' ? '新文章默认显示网站页脚' : '新文章默认显示底部区块'}</span>
        </span>
        {!v2 && (
          <span className="admin-switch-label">
            <Switch aria-label="模块间默认空行" checked={mod.gap !== 'none'} onChange={on => edit((_, m) => (m.gap = on ? 'blank_line' : 'none'))} />
            <span>模块间默认空行</span>
          </span>
        )}
        <span className="admin-toolbar__end">
          <Select placeholder="选择区块类型" value={addType || undefined} onChange={setAddType} options={addOptions} />
          <Button icon={<Plus />} disabled={!addType} onClick={addBlock}>
            添加区块
          </Button>
        </span>
      </div>
      {v2 && mod.presets.length > 1 && (
        <Tabs
          activeKey={String(activeIndex)}
          onChange={key => {
            setPresetIndex(Number(key))
            setExpanded([])
          }}
          items={mod.presets.map((p: Json, i: number) => ({ key: String(i), label: p.name || p.id || `预设${i + 1}` }))}
        />
      )}
      {rows.length === 0 ? (
        <EmptyState description="还没有区块" />
      ) : (
        <Table
          columns={columns}
          data={rows}
          rowKey="id"
          expandable={{
            expandedRowKeys: expanded,
            onExpandedRowsChange: keys => setExpanded(keys.map(String)),
            expandedRowRender: row => (
              <BlockFields
                k={k}
                id={row.id}
                block={row.block}
                type={row.type}
                scope={scope}
                assetLibrary={assetLibrary}
                onEdit={mutate => editBlock(row.id, mutate)}
                onAddAsset={onAddAsset}
              />
            ),
          }}
        />
      )}
      <Collapse
        items={[
          {
            key: 'json',
            header: '高级：直接改 JSON',
            content: <RawJSON value={mod} onApply={next => onChange(shape(next))} />,
          },
        ]}
      />
    </div>
  )
}

function BlockFields({
  k,
  id,
  block,
  type,
  scope,
  assetLibrary,
  onEdit,
  onAddAsset,
}: {
  k: AdminKernel
  id: string
  block: Json
  type: BlockTypeDef | null
  scope: string
  assetLibrary: Json
  onEdit: (mutate: (block: Json) => void) => void
  onAddAsset: (asset: Json) => void
}) {
  const isMore = block.type === 'more_articles'
  const values = isObj(block.fields) ? block.fields : {}
  const fields = type?.fields ?? []
  const setField = (key: string, value: Json) =>
    onEdit(b => {
      if (!isObj(b.fields)) b.fields = {}
      b.fields[key] = value
    })
  return (
    <Form layout="horizontal" labelWidth={128} className="admin-block-fields">
      <FormItem label="前台可改">
        <span className="admin-switch-label">
          <Checkbox
            checked={isMore || block.frontend_editable === true}
            disabled={isMore}
            onChange={on =>
              onEdit(b => {
                if (on) b.frontend_editable = true
                else delete b.frontend_editable
              })
            }
          >
            {isMore ? '更多文章在编辑器里一直能改' : '编辑器里能给这块换图'}
          </Checkbox>
        </span>
      </FormItem>
      <FormItem label="模块名称">
        <TextField
          label="模块名称"
          placeholder={blockDisplayLabel({ ...block, display_name: '' }, type, assetLibrary, scope, id)}
          value={block.display_name || ''}
          onChange={text =>
            onEdit(b => {
              const name = text.trim()
              if (name) b.display_name = name
              else delete b.display_name
            })
          }
        />
      </FormItem>
      {fields.map(field => (
        <FormItem key={field.key} label={field.label || field.key} help={field.tooltip}>
          <BlockField k={k} field={field} value={field.key in values ? values[field.key] : field.default} scope={scope} assetLibrary={assetLibrary} onChange={v => setField(field.key, v)} onAddAsset={onAddAsset} />
        </FormItem>
      ))}
    </Form>
  )
}

function BlockField({
  k,
  field,
  value,
  scope,
  assetLibrary,
  onChange,
  onAddAsset,
}: {
  k: AdminKernel
  field: BlockFieldDef
  value: Json
  scope: string
  assetLibrary: Json
  onChange: (value: Json) => void
  onAddAsset: (asset: Json) => void
}) {
  const label = field.label || field.key
  switch (field.type) {
    case 'longText':
      return <TextAreaField label={label} value={String(value ?? '')} onChange={onChange} />
    case 'rich_text':
      return <TextAreaField code label={label} value={String(value ?? '')} onChange={onChange} />
    case 'html_lines':
      return <TextAreaField code label={label} rows={6} value={Array.isArray(value) ? value.join('\n') : ''} onChange={text => onChange(text.split('\n'))} />
    case 'number':
      return (
        <NumberField
          label={label}
          value={value}
          min={field.min}
          max={field.max}
          onChange={text => {
            const n = Number(text)
            onChange(Number.isFinite(n) ? n : field.default || 0)
          }}
        />
      )
    case 'color':
      return <ColorPicker value={String(value || '')} onChange={onChange} />
    case 'select':
      return <Select value={String(value ?? '')} onChange={onChange} options={(field.options ?? []).map(o => ({ value: String(o.value), label: o.label || o.value }))} />
    case 'switch':
      return <Switch aria-label={label} checked={!!value} onChange={onChange} />
    case 'image':
      return <ImageField k={k} value={String(value ?? '')} scope={scope} assetLibrary={assetLibrary} onChange={onChange} onAddAsset={onAddAsset} />
    default:
      return <TextField label={label} value={String(value ?? '')} onChange={onChange} />
  }
}

/** 从素材库选图（只列共用和本账号的），也能当场上传新图入库。 */
function ImageField({
  k,
  value,
  scope,
  assetLibrary,
  onChange,
  onAddAsset,
}: {
  k: AdminKernel
  value: string
  scope: string
  assetLibrary: Json
  onChange: (value: string) => void
  onAddAsset: (asset: Json) => void
}) {
  const [uploading, setUploading] = useState(false)
  const assets = assetsOf(assetLibrary).filter(a => isObj(a) && a.url && inScope(a, scope))
  const upload = async (files: File[]) => {
    const file = files[0]
    if (!file) return
    setUploading(true)
    try {
      const asset = await k.uploadAssetIntoLibrary({ file, scope, uploadFn: k.uploadAssetFile })
      onAddAsset(asset)
      onChange(`{{asset#${asset.id}}}`)
      openToast('已上传并放进素材库', { type: 'success' })
    } catch (e) {
      openToast((e as Error).message || '图片上传失败', { type: 'error' })
    } finally {
      setUploading(false)
    }
  }
  return (
    <AssetSelect
      value={value}
      thumb={k.resolveAssetThumb(value, assetLibrary, scope)}
      assets={assets.map(a => ({ id: a.id, label: a.label || a.id, thumb: k.siteURL(a.url) }))}
      onChange={onChange}
      extra={
        <Upload accept="image/*" onSelect={files => void upload(files)}>
          <Button icon={<ImageUp />} loading={uploading}>
            上传新图
          </Button>
        </Upload>
      }
    />
  )
}

/** 兜底：整块 JSON 直接改，校验通过才换上。 */
export function RawJSON({ value, onApply, validate }: { value: Json; onApply: (next: Json) => void; validate?: (next: Json) => string }) {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  const shown = text ?? JSON.stringify(value, null, 2)
  const apply = () => {
    try {
      const parsed = JSON.parse(shown)
      if (!isObj(parsed)) throw new Error('最外层必须是对象')
      const problem = validate?.(parsed)
      if (problem) throw new Error(problem)
      setError('')
      setText(null)
      onApply(parsed)
    } catch (e) {
      setError(`没有应用：${(e as Error).message}`)
    }
  }
  return (
    <div className="admin-stack">
      <TextAreaField code label="JSON" rows={12} value={shown} onChange={setText} />
      {error && <Notice type="error" title={error} />}
      <span>
        <Button onClick={apply}>应用 JSON</Button>
      </span>
    </div>
  )
}

