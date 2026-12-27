import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Drawer, Form, FormItem, Icons, Input, Notice, Radio, RadioGroup, Select, Table, Tag, Tooltip, Upload, openToast, type TableColumn } from 'lark-design'
import { accountVariantsFor } from '../editor/accounts'
import { clone } from '../lib/json'
import { ConfirmIconButton } from '../lib/overlay-trigger'
import { AccountScopedPage, type AccountScope } from './AccountScopedPage'
import { AdminShellPage } from './AdminShellPage'
import { navigate, withAccountParam } from '../lib/route'
import { AccountSelect, EmptyState, NumberField, SaveBar, TextField, attempt, packDisplayLabel } from './common'
import type { AdminKernel, AssetRef, Json } from './kernel'
import { defaultAssetLibraryData } from './rule-data'

// 素材库：二维码、logo、横幅这些图，底部区块和页脚按 {{asset#id}} 引用。素材库存在账号正在用的规则里。

const USAGES = ['qr_group', 'qr_account', 'logo', 'banner', 'avatar', 'decor', 'custom']
const USAGE_LABELS: Record<string, string> = { qr_group: '入群二维码', qr_account: '公众号二维码', logo: '品牌标志', banner: '横幅', avatar: '头像', decor: '装饰图', custom: '其他素材' }

interface Asset {
  id: string
  type: 'image'
  usage: string
  scope: string
  label: string
  url: string
  tags: string[]
  width?: number
  height?: number
  updated_at?: string
}

interface Library {
  schema_version: 1
  assets: Asset[]
}

const nowISO = () => new Date().toISOString()
const positive = (v: unknown) => (Number(v) > 0 ? Math.round(Number(v)) : undefined)

function cleanID(value: unknown) {
  return (
    String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || `asset_${Date.now().toString(36)}`
  )
}

const genID = () => cleanID(`asset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`)

function isSafeURL(value: string) {
  const url = String(value || '').trim()
  // eslint-disable-next-line no-control-regex
  if (!url || /[\x00-\x20\x7F"'<>\\]/.test(url)) return false
  if (url.startsWith('/')) return !url.startsWith('//')
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

function normalizeLibrary(k: AdminKernel, input: Json, scopes: string[]): Library {
  const raw = input && typeof input === 'object' ? input : defaultAssetLibraryData(k)
  const assets: Json[] = Array.isArray(raw.assets) ? raw.assets : []
  return {
    schema_version: 1,
    assets: assets.map((a, i) => ({
      id: cleanID(a.id || `asset_${i}`),
      type: 'image',
      usage: USAGES.includes(a.usage) ? a.usage : 'custom',
      scope: scopes.includes(a.scope) ? a.scope : 'global',
      label: String(a.label || a.id || '未命名素材').slice(0, 80),
      url: String(a.url || '').trim(),
      tags: Array.isArray(a.tags) ? a.tags.map(String).slice(0, 20) : [],
      width: positive(a.width),
      height: positive(a.height),
      updated_at: a.updated_at || undefined,
    })),
  }
}

function validateLibrary(library: Library) {
  const ids = new Set<string>()
  for (const a of library.assets) {
    if (ids.has(a.id)) return `素材 ID 重复：${a.id}`
    ids.add(a.id)
    if (!isSafeURL(a.url)) return `素材链接必须是站内路径或 HTTPS：${a.id}`
  }
  return ''
}

const parseTags = (text: string) =>
  text
    .split(/[，,]/)
    .map(x => x.trim())
    .filter(Boolean)
    .slice(0, 20)

export function AssetsPage() {
  return <AccountScopedPage page={AssetLibrary} />
}

function AssetLibrary({ k, doc, accountID, accountName, s, switchAccount: switchScope }: AccountScope) {
  const packs = useMemo(() => k.listRulePacks(), [k])
  const variants = useMemo(() => accountVariantsFor(packs, k.RULE_PACKS[accountID]), [k, packs, accountID])
  const scopes = useMemo(() => ['global', ...packs.map(p => p.id)], [packs])
  const scopeLabel = (scope: string) => (scope === 'global' ? '共用素材' : k.RULE_PACKS[scope] ? packDisplayLabel(k.RULE_PACKS[scope], k.RULE_PACKS) : scope)

  // 框里显示的是整理过的素材表；有问题（ID 重复、链接不对）的改动只留在这里，不进规则。
  const [library, setLibrary] = useState(() => normalizeLibrary(k, s.working.assets, scopes))
  const librarySource = useRef({ doc, accountID, selectedID: s.selectedID })
  useEffect(() => {
    const previous = librarySource.current
    librarySource.current = { doc, accountID, selectedID: s.selectedID }
    const sameRule = previous.accountID === accountID && previous.selectedID === s.selectedID
    // 校验未通过的输入只存在本地，保存回包也要保留，供继续修正。
    setLibrary(prev => sameRule && previous.doc !== doc && validateLibrary(prev) ? prev : normalizeLibrary(k, s.working.assets, scopes))
  }, [doc, accountID, s.selectedID, k, s.working.assets, scopes])
  const latestLibrary = useRef(library)
  latestLibrary.current = library
  const scopeEpoch = useRef(0)
  useEffect(() => {
    scopeEpoch.current++
  }, [accountID, s.selectedID])
  const problem = validateLibrary(library)
  const commit = (next: Library) => {
    setLibrary(next)
    if (!validateLibrary(next)) s.update({ assets: clone(next) })
  }
  const editAsset = (id: string, patch: Partial<Asset>) =>
    commit({ ...latestLibrary.current, assets: latestLibrary.current.assets.map(a => (a.id === id ? { ...a, ...patch, updated_at: nowISO() } : a)) })

  const [text, setText] = useState('')
  const [scopeFilter, setScopeFilter] = useState('context')
  const [usageFilter, setUsageFilter] = useState('all')
  const [editing, setEditing] = useState('')
  const [uploading, setUploading] = useState('')
  const refs = useMemo(() => k.buildAssetReferenceIndex(doc.presets, library.assets), [k, doc.presets, library.assets])
  const parentScope = k.RULE_PACKS[accountID]?.parentAccountId
  // FoodTalks 各版式共用同一个素材作用域（ft-default），在「什么是系列」下上传的新素材立即可选。
  const effectiveScope = parentScope && scopes.includes(parentScope) ? parentScope : accountID
  const newScope = scopes.includes(effectiveScope) ? effectiveScope : 'global'

  const visible = library.assets.filter(a => {
    // 本号和共用直接复用内核 assetAllowedInScope，保证常规资讯与什么是系列双向看到同一批 FoodTalks 素材（红线 21）。
    if (scopeFilter === 'context' && !k.assetAllowedInScope(a, accountID)) return false
    if (scopeFilter !== 'context' && scopeFilter !== 'all' && a.scope !== scopeFilter) return false
    if (usageFilter !== 'all' && a.usage !== usageFilter) return false
    const q = text.trim().toLowerCase()
    return !q || [a.id, a.label, a.usage, a.scope, ...a.tags].some(v => String(v || '').toLowerCase().includes(q))
  })

  const tagOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const a of library.assets) for (const t of a.tags) if (t.trim()) counts.set(t.trim(), (counts.get(t.trim()) || 0) + 1)
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'))
      .slice(0, 12)
      .map(([tag]) => ({ value: tag, label: tag }))
  }, [library.assets])

  const upload = async (files: File[], replaceID = '') => {
    const file = files[0]
    if (!file) return
    const mine = scopeEpoch.current
    setUploading(replaceID || 'new')
    try {
      const url = await k.uploadAssetFile(file)
      if (scopeEpoch.current !== mine) return
      if (replaceID) editAsset(replaceID, { url })
      else
        commit({
          ...latestLibrary.current,
          assets: [
            { id: genID(), type: 'image', usage: 'custom', scope: newScope, label: file.name.replace(/\.[^.]+$/, ''), url, tags: ['上传'], updated_at: nowISO() },
            ...latestLibrary.current.assets,
          ],
        })
    } catch (e) {
      if (scopeEpoch.current === mine) openToast((e as Error).message || '图片上传失败', { type: 'error' })
    } finally {
      if (scopeEpoch.current === mine) setUploading('')
    }
  }

  const addLink = () => {
    const id = genID()
    commit({
      ...library,
      assets: [{ id, type: 'image', usage: 'custom', scope: newScope, label: '新素材', url: 'https://static.foodtalks.cn/', tags: [], updated_at: nowISO() }, ...library.assets],
    })
    setEditing(id)
  }

  const save = () => attempt(s.saveAndApply, `素材库已保存到「${accountName}」`)

  const switchAccount = async (id: string) => {
    if (await switchScope(id)) setEditing('')
  }

  const columns: TableColumn<Asset>[] = [
    {
      key: 'asset',
      title: '素材',
      render: (_, a) => (
        <span className="admin-asset-cell">
          <span className="admin-thumb">
            <img src={k.siteURL(a.url)} alt="" />
          </span>
          {/* 只写名字：代号编辑看不懂，旧版列表也不显示，要看在编辑抽屉里（真用检查 2026-12-10） */}
          <span className="admin-asset-cell__text">{a.label}</span>
        </span>
      ),
    },
    { key: 'scope', title: '范围', width: 160, render: (_, a) => <Tag color={a.scope === 'global' ? 'neutral' : 'blue'}>{scopeLabel(a.scope)}</Tag> },
    {
      key: 'refs',
      title: '引用',
      width: 140,
      render: (_, a) => {
        const list: AssetRef[] = refs[a.id] || []
        if (!list.length) return <Tag>没被引用</Tag>
        return (
          <Tooltip title={list.map(r => `${r.presetName}：${r.path}`).join('\n')}>
            <Tag color="green">{list.length} 处引用</Tag>
          </Tooltip>
        )
      },
    },
    {
      key: 'actions',
      title: '',
      width: 140,
      align: 'right',
      render: (_, a) => {
        const used = (refs[a.id] || []).length > 0
        return (
          <span className="admin-row-actions">
            <Button size="sm" icon={<Icons.Pencil />} onClick={() => setEditing(a.id)}>
              编辑
            </Button>
            {used ? (
              // 灰掉的按钮指上去不出事件，提示挂在外面一层
              <Tooltip title="还有地方在用，先换掉引用再删">
                <span className="admin-tip-anchor">
                  <Button variant="icon" size="sm" icon={<Icons.Trash />} aria-label={`删除${a.label}`} disabled />
                </span>
              </Tooltip>
            ) : (
              <ConfirmIconButton title={`删除素材「${a.label}」？`} label={`删除${a.label}`} onConfirm={() => commit({ ...library, assets: library.assets.filter(x => x.id !== a.id) })} />
            )}
          </span>
        )
      },
    },
  ]

  const editingAsset = library.assets.find(a => a.id === editing)

  return (
    <AdminShellPage
      extra={
        <SaveBar dirty={s.dirty} busy={s.busy} disabled={s.busy || !s.dirty || !!problem || s.migration} label="保存素材库" onSave={() => void save()} onDiscard={s.discard} />
      }
    >
      <div className="admin-stack">
        <div className="admin-toolbar">
          <AccountSelect packs={packs} value={accountID} onChange={switchAccount} />
          {variants.length > 1 && (
            <RadioGroup type="button" value={accountID} onChange={switchAccount}>
              {variants.map(variant => (
                <Radio key={variant.id} value={variant.id}>
                  {variant.variantLabel || variant.accountName}
                </Radio>
              ))}
            </RadioGroup>
          )}
          <span className="admin-toolbar__end">
            <Button icon={<Icons.Link />} onClick={addLink}>
              添加链接
            </Button>
            <Upload accept="image/*" onSelect={files => void upload(files)}>
              <Button icon={<Icons.FileImage />} loading={uploading === 'new'}>
                上传图片
              </Button>
            </Upload>
          </span>
        </div>
        {s.migration && (
          <Notice
            type="warning"
            title="这个账号的规则还没确认基线，确认后才能保存素材库"
            action={
              <Button size="sm" onClick={() => navigate(withAccountParam('admin/rules', accountID))}>
                去确认
              </Button>
            }
          />
        )}
        {problem && <Notice type="error" title={problem} />}
        <div className="admin-filters">
          <Input aria-label="搜索素材" prefix={<Icons.Search />} allowClear placeholder="搜索素材" value={text} onChange={setText} />
          <Select
            value={scopeFilter}
            onChange={setScopeFilter}
            options={[
              { value: 'context', label: '本号和共用' },
              { value: 'all', label: '全部范围' },
              ...scopes.map(sc => ({ value: sc, label: scopeLabel(sc) })),
            ]}
          />
          <Select value={usageFilter} onChange={setUsageFilter} options={[{ value: 'all', label: '全部用途' }, ...USAGES.map(u => ({ value: u, label: USAGE_LABELS[u] }))]} />
          <Select placeholder="按标签" value={tagOptions.some(o => o.value === text.trim()) ? text.trim() : undefined} onChange={setText} options={tagOptions} />
        </div>
        {visible.length === 0 ? (
          <EmptyState description={library.assets.length ? '没有符合条件的素材' : '还没有素材'} />
        ) : (
          <Table
            columns={columns}
            data={USAGES.flatMap(u => visible.filter(a => a.usage === u))}
            rowKey="id"
            groupBy={a => a.usage}
            groupTitle={(usage, rows) => `${USAGE_LABELS[usage] || usage}（${rows.length}）`}
          />
        )}
      </div>
      <Drawer open={!!editingAsset} onClose={() => setEditing('')} title={editingAsset?.label || '素材'} size={480}>
        {editingAsset && (
          <AssetForm
            asset={editingAsset}
            scopes={scopes}
            scopeLabel={scopeLabel}
            previewURL={k.siteURL(editingAsset.url)}
            uploading={uploading === editingAsset.id}
            onChange={patch => editAsset(editingAsset.id, patch)}
            onUpload={files => void upload(files, editingAsset.id)}
          />
        )}
      </Drawer>
    </AdminShellPage>
  )
}

function AssetForm({
  asset,
  scopes,
  scopeLabel,
  previewURL,
  uploading,
  onChange,
  onUpload,
}: {
  asset: Asset
  scopes: string[]
  scopeLabel: (scope: string) => string
  previewURL: string
  uploading: boolean
  onChange: (patch: Partial<Asset>) => void
  onUpload: (files: File[]) => void
}) {
  return (
    <div className="admin-stack">
      <div className="admin-asset-preview">
        <img src={previewURL} alt="" />
      </div>
      <Upload accept="image/*" onSelect={onUpload}>
        <Button icon={<Icons.Upload />} loading={uploading}>
          上传替换
        </Button>
      </Upload>
      <Form layout="vertical">
        <FormItem label="名称">
          <TextField label="名称" value={asset.label} onChange={label => onChange({ label })} />
        </FormItem>
        <FormItem label="ID">
          <Input aria-label="ID" value={asset.id} disabled />
        </FormItem>
        <FormItem label="用途">
          <Select value={asset.usage} onChange={usage => onChange({ usage })} options={USAGES.map(u => ({ value: u, label: USAGE_LABELS[u] }))} />
        </FormItem>
        <FormItem label="范围">
          <Select value={asset.scope} onChange={scope => onChange({ scope })} options={scopes.map(sc => ({ value: sc, label: scopeLabel(sc) }))} />
        </FormItem>
        <FormItem label="链接">
          <TextField label="链接" value={asset.url} onChange={url => onChange({ url: url.trim() })} />
        </FormItem>
        <div className="admin-pair">
          <FormItem label="宽">
            <NumberField label="宽" allowEmpty min={0} max={5000} step={1} value={asset.width ?? ''} onChange={v => onChange({ width: positive(v) })} />
          </FormItem>
          <FormItem label="高">
            <NumberField label="高" allowEmpty min={0} max={5000} step={1} value={asset.height ?? ''} onChange={v => onChange({ height: positive(v) })} />
          </FormItem>
        </div>
        <FormItem label="标签">
          <TextField label="标签" placeholder="几个标签用逗号隔开" value={asset.tags.join('，')} onChange={t => onChange({ tags: parseTags(t) })} />
        </FormItem>
      </Form>
    </div>
  )
}
