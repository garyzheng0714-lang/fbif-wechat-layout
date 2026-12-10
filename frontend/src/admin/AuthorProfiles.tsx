import { useState } from 'react'
import { Button, Checkbox, Form, FormItem, Select, Switch } from 'lark-design'
import { Plus } from 'lucide-react'
import { EmptyState, NumberField, TextField } from './common'
import type { AdminKernel, Json } from './kernel'

// 文章默认方案（只有公众号）：作者命中某组名字时，新文章默认显示哪些底部区块、二级标题多大。

const isObj = (v: unknown): v is Record<string, Json> => !!v && typeof v === 'object' && !Array.isArray(v)

function uniqueProfileID(module: Json, base = 'author_default') {
  const used = new Set(Object.keys(isObj(module.author_aliases) ? module.author_aliases : {}))
  for (const p of module.profiles ?? []) if (p?.id) used.add(String(p.id))
  let id = base
  for (let n = 2; used.has(id); n++) id = `${base}_${n}`
  return id
}

/** 照旧版 ensureEditableProfiles：至少有一个方案，每个方案都有自己的别名组。 */
function editable(k: AdminKernel, raw: Json): Json {
  const m = k.normalizeArticleFooterDefaultsData(raw)
  if (!isObj(m.author_aliases)) m.author_aliases = {}
  if (!Array.isArray(m.profiles)) m.profiles = []
  if (!m.profiles.length) {
    m.profiles = [{ id: 'author_default', name: '新作者默认', match: { author_alias_group: 'author_default' }, block_visibility: {} }]
  }
  m.profiles.forEach((p: Json, i: number) => {
    if (!isObj(p)) return
    if (!p.id) p.id = uniqueProfileID(m, `author_default_${i + 1}`)
    if (!isObj(p.match)) p.match = {}
    if (!String(p.match.author_alias_group || '').trim()) p.match.author_alias_group = p.id
    if (!Array.isArray(m.author_aliases[p.match.author_alias_group])) m.author_aliases[p.match.author_alias_group] = []
    if (!isObj(p.block_visibility)) p.block_visibility = {}
  })
  return m
}

function blockEntries(bottomBlocks: Json): [string, Json][] {
  const presets = Array.isArray(bottomBlocks?.presets) ? bottomBlocks.presets : []
  const preset = presets.find((p: Json) => p?.id === bottomBlocks?.active_preset_id) || presets[0] || {}
  const blocks = isObj(preset.blocks) ? preset.blocks : {}
  const order: string[] = Array.isArray(preset.order) ? preset.order.filter((id: string) => blocks[id]) : Object.keys(blocks)
  return order.map(id => [id, blocks[id]])
}

function blockLabel(id: string, block: Json) {
  const display = String(block?.display_name || '').trim()
  if (display) return display
  const f = isObj(block?.fields) ? block.fields : {}
  const title = String(f.title || f.intro_text || '').replace(/^[\s/]+|[\s/]+$/g, '').trim()
  if (title) return title
  if (block?.type === 'spacer') return '间距'
  if (block?.type === 'more_articles') return '更多文章'
  return id
}

const parseAliases = (text: string) =>
  text
    .split(/[\n,，]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 20)

export function AuthorProfiles({ k, module, bottomBlocks, onChange }: { k: AdminKernel; module: Json; bottomBlocks: Json; onChange: (module: Json) => void }) {
  const [selectedID, setSelectedID] = useState('')
  const view = editable(k, module)
  const profile = view.profiles.find((p: Json) => p?.id === selectedID) || view.profiles[0]
  const group = profile.match.author_alias_group
  const visibility = profile.block_visibility

  /** 改当前方案：在整理过的副本上改，改完交出去。 */
  const update = (mutate: (m: Json, p: Json, group: string) => void) => {
    const next = editable(k, module)
    const p = next.profiles.find((x: Json) => x?.id === profile.id) || next.profiles[0]
    mutate(next, p, p.match.author_alias_group)
    onChange(next)
  }

  const addProfile = () => {
    let id = ''
    update(m => {
      id = uniqueProfileID(m)
      m.author_aliases[id] = []
      m.profiles.push({ id, name: '新作者默认', match: { author_alias_group: id }, block_visibility: {} })
    })
    setSelectedID(id)
  }

  const blocks = blockEntries(bottomBlocks)
  return (
    <Form layout="horizontal" labelWidth={208} className="admin-param-form">
      <FormItem label="启用">
        <Switch aria-label="启用文章默认方案" checked={view.enabled === true} onChange={on => update(m => (m.enabled = on))} />
      </FormItem>
      <FormItem label="方案">
        <div className="admin-inline">
          <Select value={profile.id} onChange={setSelectedID} options={view.profiles.map((p: Json) => ({ value: p.id, label: p.name || p.id }))} />
          <Button icon={<Plus />} onClick={addProfile}>
            新增方案
          </Button>
        </div>
      </FormItem>
      <FormItem label="方案名称">
        <TextField key={`name-${profile.id}`} label="方案名称" placeholder="例如：作者 A 默认" value={profile.name || ''} onChange={name => update((_, p) => (p.name = name))} />
      </FormItem>
      <FormItem label="作者匹配">
        <TextField
          key={`alias-${profile.id}`}
          label="作者匹配"
          placeholder="几个名字用逗号隔开"
          value={(view.author_aliases[group] ?? []).join('，')}
          onChange={text => update((m, _, g) => (m.author_aliases[g] = parseAliases(text)))}
        />
      </FormItem>
      <FormItem label="二级标题字号">
        <NumberField
          key={`sub-${profile.id}`}
          label="二级标题字号"
          allowEmpty
          min={12}
          max={32}
          step={1}
          value={profile.subheading_size ?? ''}
          onChange={text =>
            update((_, p) => {
              if (text) p.subheading_size = text
              else delete p.subheading_size
            })
          }
        />
      </FormItem>
      <FormItem label="默认显示的区块">
        {blocks.length === 0 ? (
          <EmptyState description="底部区块里还没有区块" />
        ) : (
          <div className="admin-check-grid">
            {blocks.map(([id, block]) => (
              <Checkbox key={id} checked={visibility[id] !== false} onChange={on => update((_, p) => (p.block_visibility[id] = on))}>
                {blockLabel(id, block)}
              </Checkbox>
            ))}
          </div>
        )}
      </FormItem>
    </Form>
  )
}
