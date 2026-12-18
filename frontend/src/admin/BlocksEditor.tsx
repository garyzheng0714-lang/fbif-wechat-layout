import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  Checkbox,
  Collapse,
  ColorPicker,
  Form,
  FormItem,
  Notice,
  PageSection,
  Popconfirm,
  Radio,
  RadioGroup,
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
import { ArrowDown, ArrowUp, Check, Copy, ImageUp, Plus, Trash2 } from 'lucide-react'
import { AssetSelect } from '../app/AssetSelect'
import { replaceFirstAssetToken } from '../editor/site'
import { assetRef } from '../lib/assets'
import { clone, isObj } from '../lib/json'
import { EmptyState, NumberField, TextAreaField, TextField } from './common'
import type { AdminKernel, BlockFieldDef, BlockTypeDef, Json } from './kernel'

// 底部区块（公众号「页脚默认结构」/ FoodTalks「底部拖尾」）：统一 bottom_blocks v2 模块。
// FoodTalks 渠道采用「顶部选方案 + 左边改设置和区块 + 右边固定白底实时预览」，并用最新引用防慢网传图竞态（红线 25）。

const KIND_LABEL: Record<string, string> = { text: '文字', image: '图片', recommendations: '推荐文章', spacer: '间距' }
const KIND_ORDER = ['text', 'image', 'recommendations', 'spacer']
const ASSET_TOKEN_RE = /\{\{asset(?:#|:)[a-z0-9_-]+\}\}/i

const TIP_MODE_OPTIONS = [
  { value: 'always', label: '始终显示' },
  { value: 'repost_only', label: '仅转载显示' },
  { value: 'never', label: '不显示' },
]

/** 整理成 v2 可编辑结构（v1 单布局已在服务端迁移并退役）。 */
function shape(raw: Json): Json {
  const mod = isObj(raw) ? clone(raw) : { schema_version: 2, enabled: false, presets: [] }
  const fixPreset = (p: Json, i: number) => {
    if (!isObj(p.blocks)) p.blocks = {}
    if (!Array.isArray(p.order)) p.order = Object.keys(p.blocks)
    if (!String(p.id || '').trim()) p.id = `preset_${i + 1}`
    delete p.show_tip
    return p
  }
  const presets = Array.isArray(mod.presets)
    ? mod.presets.map((p: Json, i: number) =>
        isObj(p) ? fixPreset(p, i) : { id: `preset_${i + 1}`, name: `方案${i + 1}`, order: [], blocks: {} },
      )
    : []
  const out: Json = {
    schema_version: 2,
    enabled: mod.enabled !== false,
    presets,
  }
  if (typeof mod.active_preset_id === 'string' && mod.active_preset_id.trim()) {
    out.active_preset_id = mod.active_preset_id.trim()
  }
  return out
}

function parseSourceList(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of String(text || '').split(/[，,]/)) {
    const item = raw.trim()
    if (!item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
    if (out.length >= 20) break
  }
  return out
}

/** 不可循环复用的方案编号，避免删方案再新建后误撞旧草稿/旧缓存。 */
function uniqueSchemeID(prefix: string, presets: Json[]): string {
  const used = new Set(presets.map(p => String(p?.id || '')))
  const base =
    String(prefix || 'scheme')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^[_-]+|[_-]+$/g, '')
      .slice(0, 32) || 'scheme'
  for (let i = 0; i < 16; i++) {
    const stamp = Date.now().toString(36)
    const rand = Math.random().toString(36).slice(2, 6)
    const candidate = `${base}_${stamp}_${rand}`.slice(0, 64)
    if (!used.has(candidate)) return candidate
  }
  return `${base}_${Date.now().toString(36)}`.slice(0, 64)
}

function uniquePresetName(base: string, presets: Json[]): string {
  const raw = String(base || '').trim() || '新拖尾方案'
  const used = new Set(presets.map(p => String(p?.name || '').trim()).filter(Boolean))
  if (!used.has(raw)) return raw
  for (let i = 2; ; i++) {
    const candidate = `${raw} ${i}`
    if (!used.has(candidate)) return candidate
  }
}

function uniqueCopyPresetName(name: string, presets: Json[]): string {
  const raw = String(name || '').trim() || '拖尾方案'
  const base = raw.replace(/\s*副本(?:\s+\d+)?$/, '').trim() || raw
  return uniquePresetName(`${base} 副本`, presets)
}

function resolveTokenToAssetValue(k: AdminKernel, token: string, assetLibrary: Json, scope: string): string {
  const match = /^\{\{asset(?::([a-z0-9_-]+)|#([a-z0-9_-]+))\}\}$/i.exec(token.trim())
  if (!match) return token
  const [, usage, id] = match
  if (id) return assetRef(id)
  const found = k.normalizeAssets(assetLibrary).find(a => k.assetAllowedInScope(a, scope) && String(a.usage || '') === usage)
  return found ? assetRef(String(found.id)) : token
}

function blockThumbToken(block: Json): string {
  if (!isObj(block?.fields)) return ''
  if (block.type === 'titled_image' || block.type === 'image') return String(block.fields.image || '').trim()
  if (block.type === 'rich_html' && Array.isArray(block.fields.html_lines)) {
    return block.fields.html_lines.map(String).join('\n').match(ASSET_TOKEN_RE)?.[0] ?? ''
  }
  return ''
}

function tipModeOf(preset: Json): 'always' | 'repost_only' | 'never' {
  return preset?.tip_mode === 'repost_only' || preset?.tip_mode === 'never' ? preset.tip_mode : 'always'
}

function findSourceConflicts(k: AdminKernel, presets: Json[]): string[] {
  const owners = new Map<string, string>()
  const conflicts = new Set<string>()
  for (const preset of presets) {
    if (!Array.isArray(preset?.match_sources)) continue
    const pid = String(preset.id || '')
    for (const raw of preset.match_sources) {
      const display = String(raw || '').trim()
      const norm = k.normalizeSourceName(display)
      if (!norm) continue
      const prev = owners.get(norm)
      if (prev && prev !== pid) conflicts.add(display)
      else owners.set(norm, pid)
    }
  }
  return [...conflicts]
}

interface Props {
  k: AdminKernel
  sessionKey?: string
  module: Json
  channel: 'mp' | 'ft'
  scope: string
  assetLibrary: Json
  ruleConfig?: Json
  ruleBehavior?: Json
  onChange: (module: Json) => void
  onPatchModule?: (updater: (current: Json) => Json) => void
  onAddAsset: (asset: Json) => void
}

interface Row {
  id: string
  block: Json
  type: BlockTypeDef | null
  label: string
  thumb: string
  index: number
}

export function BlocksEditor({
  k,
  sessionKey = '',
  module,
  channel,
  scope,
  assetLibrary,
  ruleConfig,
  ruleBehavior,
  onChange,
  onPatchModule,
  onAddAsset,
}: Props) {
  const mod = useMemo(() => shape(module), [module])
  const [presetIndex, setPresetIndex] = useState(0)
  const [addType, setAddType] = useState('')
  const [expanded, setExpanded] = useState<string[]>([])
  const [previewMode, setPreviewMode] = useState<'original' | 'repost'>('original')

  // 最新态与会话纪元：慢网图片上传晚回来时校验账号/规则未切换，并只补目标块的图片字段（红线 25）。
  const latestRef = useRef({ mod, sessionKey })
  latestRef.current = { mod, sessionKey }
  const sessionEpochRef = useRef(0)
  useEffect(() => {
    sessionEpochRef.current++
    setPresetIndex(0)
    setExpanded([])
  }, [sessionKey])

  const hasActivePreset = mod.presets.length > 0
  const activeIndex = presetIndex < mod.presets.length ? presetIndex : 0
  const layer: Json = mod.presets[activeIndex] ?? { id: '', blocks: {}, order: [] }

  const patchModule = (updater: (current: Json) => Json) => {
    if (onPatchModule) onPatchModule(current => shape(updater(shape(current))))
    else onChange(shape(updater(shape(latestRef.current.mod))))
  }

  /** 改当前方案：基于最新模块副本做变更，不丢异步期间的其他改动。 */
  const edit = (mutate: (targetLayer: Json, targetMod: Json) => void) => {
    const targetPresetId = String(layer.id || '')
    patchModule(next => {
      const targetLayer =
        (targetPresetId ? next.presets.find((p: Json) => String(p?.id || '') === targetPresetId) : null) ??
        next.presets[activeIndex] ?? { blocks: {}, order: [] }
      mutate(targetLayer, next)
      return next
    })
  }

  const editBlock = (id: string, mutate: (block: Json) => void) =>
    edit(L => {
      if (L.blocks[id]) mutate(L.blocks[id])
    })

  /** 供异步上传完成回写：按发起时的 (sessionKey, epoch, presetId, blockId) 精确回写，切规则或删块自动放弃。 */
  const captureUploadGuard = (presetId: string, blockId: string) => {
    const capturedSession = sessionKey
    const capturedEpoch = sessionEpochRef.current
    return {
      isLive: () => latestRef.current.sessionKey === capturedSession && sessionEpochRef.current === capturedEpoch,
      commitBlock: (asset: Json, mutate: (block: Json) => void) => {
        if (latestRef.current.sessionKey !== capturedSession || sessionEpochRef.current !== capturedEpoch) return false
        onAddAsset(asset)
        patchModule(next => {
          const preset = next.presets.find((p: Json) => String(p?.id || '') === presetId)
          if (preset?.blocks?.[blockId]) mutate(preset.blocks[blockId])
          return next
        })
        return true
      },
    }
  }

  const types = k.blockTypesForChannel(channel)
  const addOptions = KIND_ORDER.flatMap(kind =>
    types.filter(t => (t.kind ?? 'image') === kind).map(t => ({ value: t.type, label: `${KIND_LABEL[kind]}：${t.label}`, text: t.label })),
  )

  const addBlock = () => {
    const type = k.getBlockType(addType)
    if (!type || !hasActivePreset) return
    let newID = ''
    edit(L => {
      let id = type.type
      for (let i = 2; L.blocks[id]; i++) id = `${type.type}_${i}`
      newID = id
      const editableByDefault = type.type === 'titled_image' || type.type === 'image'
      L.blocks[id] = {
        type: type.type,
        display_name: type.label || type.type,
        enabled: true,
        ...(editableByDefault ? { frontend_editable: true } : {}),
        fields: k.defaultFieldsForType(type.type),
      }
      L.order.push(id)
    })
    if (newID) setExpanded(prev => [...prev, newID])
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

  // ---- FoodTalks 多套拖尾方案操作 ----

  const addPreset = () => {
    const next = shape(latestRef.current.mod)
    const id = uniqueSchemeID('scheme', next.presets)
    const name = uniquePresetName('新拖尾方案', next.presets)
    const cur = next.presets[activeIndex]
    const blocks: Record<string, Json> = {
      titled_image: {
        type: 'titled_image',
        display_name: '标题配图',
        enabled: true,
        frontend_editable: true,
        fields: { ...k.defaultFieldsForType('titled_image'), title: '关注公众号' },
      },
    }
    const order = ['titled_image']
    if (isObj(cur?.blocks?.logo)) {
      blocks.logo = clone(cur.blocks.logo)
      order.push('logo')
    }
    if (isObj(cur?.blocks?.more_info)) {
      blocks.more_info = clone(cur.blocks.more_info)
      order.push('more_info')
    }
    next.presets.push({ id, name, tip_mode: 'repost_only', order, blocks })
    if (!next.active_preset_id) next.active_preset_id = id
    onChange(shape(next))
    setPresetIndex(next.presets.length - 1)
    setExpanded([])
  }

  const duplicatePreset = () => {
    const next = shape(latestRef.current.mod)
    const cur = next.presets[activeIndex]
    if (!isObj(cur)) return
    const copy = clone(cur)
    copy.id = uniqueSchemeID(`${cur.id || 'scheme'}_copy`, next.presets)
    copy.name = uniqueCopyPresetName(cur.name || cur.id, next.presets)
    delete copy.match_repost
    delete copy.match_sources
    next.presets.push(copy)
    onChange(shape(next))
    setPresetIndex(next.presets.length - 1)
    setExpanded([])
  }

  const setDefaultPreset = () => {
    if (!layer?.id) return
    edit((_, m) => {
      m.active_preset_id = layer.id
    })
  }

  const deletePreset = () => {
    const next = shape(latestRef.current.mod)
    if (next.presets.length <= 1) return
    const removedId = next.presets[activeIndex]?.id
    next.presets.splice(activeIndex, 1)
    if (!next.active_preset_id || next.active_preset_id === removedId) {
      next.active_preset_id = next.presets[0]?.id || ''
    }
    onChange(shape(next))
    setPresetIndex(Math.max(0, activeIndex - 1))
    setExpanded([])
  }

  const order: string[] = Array.isArray(layer.order) ? layer.order.filter((id: string) => layer.blocks?.[id]) : []
  const rows: Row[] = order.map((id, index) => {
    const block = layer.blocks[id]
    const type = k.getBlockType(block.type)
    const token = blockThumbToken(block)
    return {
      id,
      block,
      type,
      index,
      label: k.blockDisplayLabel(block, type, assetLibrary, scope, id) || id,
      thumb: token ? k.resolveAssetThumb(token, assetLibrary, scope) : '',
    }
  })

  const isDefaultPreset = mod.presets.length > 0 && (mod.active_preset_id || mod.presets[0]?.id) === layer.id
  const sourceConflicts = useMemo(() => (channel === 'ft' ? findSourceConflicts(k, mod.presets) : []), [channel, k, mod.presets])
  const missingAssets = useMemo(() => {
    if (!hasActivePreset || mod.enabled === false || !layer?.id) return []
    return k.findMissingBottomBlockAssets(mod, { enabled: true }, assetLibrary, scope, { presetId: layer.id })
  }, [assetLibrary, hasActivePreset, k, layer?.id, mod, scope])

  const previewTipHtml = useMemo(() => {
    if (channel !== 'ft' || !hasActivePreset || mod.enabled === false || !layer?.id) return ''
    const previewConfig = {
      ...(ruleConfig || {}),
      behavior: ruleBehavior || {},
      modules: { asset_library: assetLibrary, bottom_blocks: mod },
      _bottomBlocksPresetId: layer.id,
    }
    const sourceHint = previewMode === 'repost' ? '' : Array.isArray(layer.match_sources) ? String(layer.match_sources[0] || '') : ''
    return k.renderSiteTipPreviewHtml(previewConfig, {
      isRepost: previewMode === 'repost',
      sourceName: sourceHint,
      title: '文章标题示例',
    })
  }, [assetLibrary, channel, hasActivePreset, k, layer?.id, layer?.match_sources, mod, previewMode, ruleBehavior, ruleConfig])

  const previewBlocksHtml = useMemo(() => {
    if (channel !== 'ft' || !hasActivePreset || mod.enabled === false || !layer?.id) return ''
    return k.renderBottomBlocksHtml(
      mod,
      { enabled: true },
      k.siteBlockRenderers(assetLibrary, k.SITE_FOOTER_ASSET_SCOPE),
      { presetId: layer.id },
    )
  }, [assetLibrary, channel, hasActivePreset, k, layer?.id, mod])

  const columns: TableColumn<Row>[] = [
    {
      key: 'enabled',
      title: '默认显示',
      width: 92,
      render: (_, row) => (
        <Switch size="sm" aria-label={`${row.label}默认显示`} checked={row.block.enabled !== false} onChange={on => editBlock(row.id, b => (b.enabled = on))} />
      ),
    },
    {
      key: 'label',
      title: '区块',
      render: (_, row) => (
        <span className="admin-block-cell">
          {row.thumb && (
            <span className="admin-block-thumb">
              <img src={row.thumb} alt="" />
            </span>
          )}
          <span className="admin-block-cell__label">{row.label}</span>
        </span>
      ),
    },
    {
      key: 'kind',
      title: '类型',
      width: 100,
      render: (_, row) => <Tag size="sm">{KIND_LABEL[row.type?.kind ?? ''] ?? row.type?.label ?? row.block.type}</Tag>,
    },
    {
      key: 'actions',
      title: '',
      width: 120,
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

  const blocksTableAndAdd = (
    <div className="admin-stack admin-stack--tight">
      {missingAssets.length > 0 && (
        <Notice type="warning" title="当前方案有启用区块缺少图片素材">
          {missingAssets.map(item => `${item.blockId}（${item.assetId}）`).join('、')}
        </Notice>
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
                presetId={String(layer.id || '')}
                block={row.block}
                type={row.type}
                scope={scope}
                assetLibrary={assetLibrary}
                onEdit={mutate => editBlock(row.id, mutate)}
                captureUploadGuard={captureUploadGuard}
              />
            ),
          }}
        />
      )}
      {hasActivePreset && (
        <div className="admin-toolbar">
          <Select placeholder="选择区块类型" value={addType || undefined} onChange={setAddType} options={addOptions} />
          <Button icon={<Plus />} disabled={!addType} onClick={addBlock}>
            添加区块
          </Button>
        </div>
      )}
    </div>
  )

  const validateRawJSON = (next: Json) => {
    if (Number(next.schema_version) !== 2) return 'schema_version 必须为 2'
    if (!Array.isArray(next.presets)) return 'presets 必须是数组'
    if (next.enabled !== false && next.presets.length === 0) return '启用时至少需要一套方案'
    const validTipModes = new Set(['always', 'repost_only', 'never'])
    const ids = new Set<string>()
    for (let i = 0; i < next.presets.length; i++) {
      const preset = next.presets[i]
      if (!isObj(preset)) return `presets[${i}] 必须是对象`
      const pid = String(preset.id || '').trim()
      if (!pid) return `presets[${i}] 缺少 id`
      if (ids.has(pid)) return `presets[${i}] 的 id「${pid}」重复`
      ids.add(pid)
      if (preset.tip_mode !== undefined && !validTipModes.has(String(preset.tip_mode))) {
        return `presets[${i}].tip_mode 只能是 always、repost_only 或 never`
      }
      if (!isObj(preset.blocks)) return `presets[${i}].blocks 必须是对象`
      if (!Array.isArray(preset.order)) return `presets[${i}].order 必须是数组`
      for (const [bid, rawBlock] of Object.entries(preset.blocks)) {
        if (!isObj(rawBlock)) return `presets[${i}].blocks.${bid} 必须是对象`
        if (!k.getBlockType(String(rawBlock.type || ''))) return `presets[${i}].blocks.${bid} 的类型「${String(rawBlock.type || '')}」不存在`
      }
    }
    return ''
  }

  return (
    <div className="admin-stack">
      <div className="admin-toolbar">
        <span className="admin-switch-label">
          <Switch aria-label="新文章默认显示" checked={mod.enabled !== false} onChange={on => edit((_, m) => (m.enabled = on))} />
          <span>{channel === 'ft' ? '新文章默认显示底部拖尾' : '新文章默认显示底部区块'}</span>
        </span>
        {channel === 'ft' && (
          <span className="admin-toolbar__end">
            <Button icon={<Plus />} onClick={addPreset}>
              新增方案
            </Button>
          </span>
        )}
      </div>

      {(mod.presets.length > 1 || (channel === 'ft' && mod.presets.length > 0)) && (
        <Tabs
          activeKey={String(activeIndex)}
          onChange={key => {
            setPresetIndex(Number(key))
            setExpanded([])
          }}
          items={mod.presets.map((p: Json, i: number) => ({ key: String(i), label: p.name || p.id || `方案${i + 1}` }))}
        />
      )}

      {channel === 'ft' ? (
        <div className="admin-blocks-split">
          <div className="admin-stack">
            {mod.presets.length > 0 && (
              <div className="admin-scheme-bar">
                <div className="admin-toolbar">
                  <span className="admin-inline">
                    <span className="admin-scheme-title">方案设置</span>
                    {isDefaultPreset && <Tag color="blue">默认方案</Tag>}
                  </span>
                  <span className="admin-toolbar__end admin-wrap">
                    {!isDefaultPreset && (
                      <Button size="sm" icon={<Check />} onClick={setDefaultPreset}>
                        设为默认
                      </Button>
                    )}
                    <Button size="sm" icon={<Copy />} onClick={duplicatePreset}>
                      复制方案
                    </Button>
                    {mod.presets.length <= 1 ? (
                      <Tooltip title="至少保留一套方案">
                        <span className="admin-tip-anchor">
                          <Button size="sm" color="danger" icon={<Trash2 />} disabled>
                            删除方案
                          </Button>
                        </span>
                      </Tooltip>
                    ) : (
                      <Popconfirm
                        title={`删除拖尾方案「${layer.name || layer.id}」？`}
                        description="删除后该方案下的区块配置将一并移除。"
                        okType="danger"
                        okText="删除"
                        onConfirm={deletePreset}
                      >
                        <Button size="sm" color="danger" icon={<Trash2 />}>
                          删除方案
                        </Button>
                      </Popconfirm>
                    )}
                  </span>
                </div>
                {sourceConflicts.length > 0 && (
                  <Notice type="error" title={`自动匹配来源号冲突：${sourceConflicts.join('、')} 不能同时出现在多个方案`} />
                )}
                <Form key={layer.id} layout="horizontal" labelWidth={112} className="admin-block-fields">
                  <FormItem label="方案名称">
                    <TextField label="方案名称" value={String(layer.name ?? '')} onChange={name => edit(L => (L.name = name))} />
                  </FormItem>
                  <FormItem label="提示声明">
                    <Select
                      aria-label="提示声明"
                      value={tipModeOf(layer)}
                      onChange={mode =>
                        edit(L => {
                          L.tip_mode = mode
                          delete L.show_tip
                        })
                      }
                      options={TIP_MODE_OPTIONS}
                    />
                  </FormItem>
                  <FormItem label="自动匹配来源号">
                    <TextField
                      label="自动匹配来源号"
                      placeholder="如 FBIF食品创新展，多个用逗号隔开"
                      value={Array.isArray(layer.match_sources) ? layer.match_sources.join('，') : ''}
                      onChange={text =>
                        edit(L => {
                          const list = parseSourceList(text)
                          if (list.length) L.match_sources = list
                          else delete L.match_sources
                        })
                      }
                    />
                  </FormItem>
                </Form>
              </div>
            )}
            {blocksTableAndAdd}
          </div>
          {mod.presets.length > 0 && (
            <aside className="admin-blocks-preview">
              <PageSection
                title="效果预览"
                variant="card"
                accent={false}
                extra={
                  <RadioGroup type="button" value={previewMode} onChange={v => setPreviewMode(v === 'repost' ? 'repost' : 'original')}>
                    <Radio value="original">原创</Radio>
                    <Radio value="repost">转载</Radio>
                  </RadioGroup>
                }
              >
                <div className="admin-footer-preview" role="region" aria-label="底部拖尾预览">
                  {mod.enabled === false ? (
                    <div className="admin-muted">新文章默认关闭底部拖尾</div>
                  ) : (
                    <>
                      {previewTipHtml && <div className="admin-footer-preview__tip" dangerouslySetInnerHTML={{ __html: previewTipHtml }} />}
                      {previewBlocksHtml ? (
                        <div dangerouslySetInnerHTML={{ __html: previewBlocksHtml }} />
                      ) : (
                        !previewTipHtml && <div className="admin-muted">当前方案暂无启用内容</div>
                      )}
                    </>
                  )}
                </div>
              </PageSection>
            </aside>
          )}
        </div>
      ) : (
        blocksTableAndAdd
      )}

      <Collapse
        items={[
          {
            key: 'json',
            header: '高级：直接改 JSON',
            content: <RawJSON value={mod} validate={validateRawJSON} onApply={next => onChange(shape(next))} />,
          },
        ]}
      />
    </div>
  )
}

function BlockFields({
  k,
  id,
  presetId,
  block,
  type,
  scope,
  assetLibrary,
  onEdit,
  captureUploadGuard,
}: {
  k: AdminKernel
  id: string
  presetId: string
  block: Json
  type: BlockTypeDef | null
  scope: string
  assetLibrary: Json
  onEdit: (mutate: (block: Json) => void) => void
  captureUploadGuard: (
    presetId: string,
    blockId: string,
  ) => { isLive: () => boolean; commitBlock: (asset: Json, mutate: (block: Json) => void) => boolean }
}) {
  const isMore = block.type === 'more_articles'
  const isRichHtml = block.type === 'rich_html'
  const values = isObj(block.fields) ? block.fields : {}
  const fields = type?.fields ?? []
  const htmlLines: string[] = isRichHtml && Array.isArray(values.html_lines) ? values.html_lines.map(String) : []
  const richAssetToken = isRichHtml ? htmlLines.join('\n').match(ASSET_TOKEN_RE)?.[0] ?? '' : ''
  const htmlError = isRichHtml && htmlLines.length ? k.validateFooterHTMLLines(htmlLines) : ''
  const setField = (key: string, value: Json) =>
    onEdit(b => {
      if (!isObj(b.fields)) b.fields = {}
      b.fields[key] = value
    })
  return (
    <Form layout="horizontal" labelWidth={120} className="admin-block-fields">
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
          placeholder={k.blockDisplayLabel({ ...block, display_name: '' }, type, assetLibrary, scope, id)}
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
      {richAssetToken && (
        <FormItem label="配图素材">
          <ImageField
            k={k}
            value={resolveTokenToAssetValue(k, richAssetToken, assetLibrary, scope)}
            thumbToken={richAssetToken}
            scope={scope}
            assetLibrary={assetLibrary}
            emptyLabel={false}
            onChange={ref => {
              if (!ref) return
              setField('html_lines', replaceFirstAssetToken(htmlLines, ref))
            }}
            uploadForField={file => {
              const guard = captureUploadGuard(presetId, id)
              return {
                isLive: guard.isLive,
                commit: asset =>
                  guard.commitBlock(asset, b => {
                    const curLines = Array.isArray(b.fields?.html_lines) ? b.fields.html_lines.map(String) : []
                    if (!isObj(b.fields)) b.fields = {}
                    b.fields.html_lines = replaceFirstAssetToken(curLines, assetRef(String(asset.id)))
                  }),
                file,
              }
            }}
          />
        </FormItem>
      )}
      {fields.map(field => (
        <FormItem key={field.key} label={field.label || field.key} help={field.tooltip}>
          <div className="admin-stack admin-stack--tight">
            <BlockField
              k={k}
              field={field}
              value={field.key in values ? values[field.key] : field.default}
              scope={scope}
              assetLibrary={assetLibrary}
              onChange={v => setField(field.key, v)}
              uploadForField={file => {
                const guard = captureUploadGuard(presetId, id)
                return {
                  isLive: guard.isLive,
                  commit: asset =>
                    guard.commitBlock(asset, b => {
                      if (!isObj(b.fields)) b.fields = {}
                      b.fields[field.key] = assetRef(String(asset.id))
                    }),
                  file,
                }
              }}
            />
            {field.type === 'html_lines' && htmlError && <Notice type="error" title={htmlError} />}
          </div>
        </FormItem>
      ))}
    </Form>
  )
}

interface UploadCommit {
  isLive: () => boolean
  commit: (asset: Json) => boolean
  file: File
}

function BlockField({
  k,
  field,
  value,
  scope,
  assetLibrary,
  onChange,
  uploadForField,
}: {
  k: AdminKernel
  field: BlockFieldDef
  value: Json
  scope: string
  assetLibrary: Json
  onChange: (value: Json) => void
  uploadForField: (file: File) => UploadCommit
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
      return <ImageField k={k} value={String(value ?? '')} scope={scope} assetLibrary={assetLibrary} onChange={onChange} uploadForField={uploadForField} />
    default:
      return <TextField label={label} value={String(value ?? '')} onChange={onChange} />
  }
}

/** 从素材库选图（只列共用和本账号的），也能当场上传新图入库（带会话与纪元守卫）。 */
function ImageField({
  k,
  value,
  thumbToken,
  scope,
  assetLibrary,
  emptyLabel,
  onChange,
  uploadForField,
}: {
  k: AdminKernel
  value: string
  thumbToken?: string
  scope: string
  assetLibrary: Json
  emptyLabel?: string | false
  onChange: (value: string) => void
  uploadForField: (file: File) => UploadCommit
}) {
  const [uploading, setUploading] = useState(false)
  const mountedRef = useRef(true)
  useEffect(
    () => () => {
      mountedRef.current = false
    },
    [],
  )
  const assets = k.normalizeAssets(assetLibrary).filter(a => a.url && k.assetAllowedInScope(a, scope))
  const upload = async (files: File[]) => {
    const file = files[0]
    if (!file) return
    const task = uploadForField(file)
    setUploading(true)
    try {
      const asset = await k.uploadAssetIntoLibrary({ file, scope, uploadFn: k.uploadAssetFile })
      if (!task.isLive()) return
      if (task.commit(asset)) openToast('已上传并放进素材库', { type: 'success' })
    } catch (e) {
      if (task.isLive()) openToast((e as Error).message || '图片上传失败', { type: 'error' })
    } finally {
      if (mountedRef.current) setUploading(false)
    }
  }
  return (
    <AssetSelect
      value={value}
      thumb={k.resolveAssetThumb(thumbToken ?? value, assetLibrary, scope)}
      assets={assets.map(a => ({ id: a.id, label: a.label || a.id, thumb: k.siteURL(a.url) }))}
      emptyLabel={emptyLabel}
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
