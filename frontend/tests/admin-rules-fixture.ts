// 规则后台测试用的假规则库：参数取内核自带的默认值，素材、区块都是假数据。
// rulesServer 像服务端一样记住改动：存规则版本加一、换绑定修订号加一、删了就没了。
import { publicModule } from './admin-harness'

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Json = any

export async function rulesDoc(): Promise<Json> {
  const { DEFAULT_RULE_CONFIG } = await publicModule<{ DEFAULT_RULE_CONFIG: Json }>('rule-document.js')
  const assets = {
    schema_version: 1,
    assets: [
      { id: 'demo_logo', label: '示例标志', scope: 'global', tags: ['标志'], type: 'image', url: 'https://static.foodtalks.cn/image/demo-logo.png', usage: 'logo', width: 200 },
      { id: 'demo_qr', label: '示例二维码', scope: 'fbif', tags: ['二维码'], type: 'image', url: 'https://static.foodtalks.cn/image/demo-qr.png', usage: 'qr_group', width: 300 },
    ],
  }
  const blocks = {
    schema_version: 2,
    enabled: true,
    active_preset_id: 'original',
    presets: [
      {
        id: 'original',
        name: '原创',
        order: ['tip_title', 'sp1', 'byline'],
        blocks: {
          tip_title: { display_name: '提示标题', enabled: true, type: 'text', fields: { content: '提示：', bold: true, font_size: 17, align: 'left', text_color: '#544545' } },
          sp1: { display_name: '间距', enabled: true, type: 'spacer', fields: { height: 8 } },
          byline: { display_name: '示例名片', enabled: true, type: 'image', fields: { image: '{{asset#demo_logo}}', width: 600 } },
        },
      },
    ],
  }
  const config = (extra: Json = {}) => ({
    ...DEFAULT_RULE_CONFIG,
    ...extra,
    modules: {
      asset_library: assets,
      bottom_blocks: blocks,
      article_footer_defaults: { schema_version: 1, enabled: false, author_aliases: {}, profiles: [] },
    },
  })
  return {
    active_id: 'default',
    presets: [
      { id: 'default', name: 'FBIF默认规则', description: '默认参数', version: '2', channel: 'mp', rule_family: 'fbif', baseline_id: 'default', config: config() },
      { id: 'fbif-wide', name: '宽松段距', description: '', version: '3', channel: 'mp', rule_family: 'fbif', baseline_id: 'default', config: config({ paragraph_gap: 24 }) },
    ],
    accounts: [
      { id: 'fbif', name: 'FBIF食品饮料创新', active_id: 'default', active_revision: 4 },
      { id: 'wowfood', name: 'WowFood爆品超市', active_id: 'default', active_revision: 1 },
    ],
  }
}

export function rulesServer(initial: Json) {
  let doc = structuredClone(initial)
  const copy = () => structuredClone(doc)
  return {
    doc: () => doc,
    routes: {
      'GET /api/rules/admin/presets': () => copy(),
      'POST /api/rules/admin/presets': (body: Json) => {
        const old = doc.presets.find((p: Json) => p.id === body.id)
        const saved = { ...body, version: String(Number(old?.version || 0) + 1) }
        delete saved.base_revision
        doc = { ...doc, presets: old ? doc.presets.map((p: Json) => (p.id === body.id ? saved : p)) : [...doc.presets, saved] }
        return copy()
      },
      'PUT /api/rules/admin/active': (body: Json) => {
        doc = {
          ...doc,
          accounts: doc.accounts.some((a: Json) => a.id === body.account_id)
            ? doc.accounts.map((a: Json) => (a.id === body.account_id ? { ...a, active_id: body.id, active_revision: a.active_revision + 1 } : a))
            : [...doc.accounts, { id: body.account_id, active_id: body.id, active_revision: 1 }],
        }
        return copy()
      },
      'DELETE /api/rules/admin/presets/fbif-wide': () => {
        doc = { ...doc, presets: doc.presets.filter((p: Json) => p.id !== 'fbif-wide') }
        return copy()
      },
    },
  }
}
