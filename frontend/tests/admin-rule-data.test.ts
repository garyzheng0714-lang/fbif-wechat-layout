// 规则后台的纯数据（admin/rule-data.ts）：编号和名字去重、账号用哪条、按规则族筛、存之前怎么拼、几处没存、作者默认方案。
// 规则归一、页脚和素材默认值用仓库里真的内核模块。
import { beforeAll, describe, expect, it } from 'vitest'
import type { AdminKernel, Json, RulePreset } from '../src/admin/kernel'
import {
  accountBindingRevision,
  articleFooterDefaultsFromPreset,
  articleFooterDefaultsSeedForAccount,
  baselinePresetForNewRule,
  compatibleRulePresets,
  dirtyCount,
  isSiteAccount,
  migrationBaselinePresets,
  normalizeArticleFooterDefaultsData,
  preserveUneditableRuleConfig,
  presetForAccount,
  serverRuleConfigDocument,
  uniqueClientRuleID,
  uniqueClientRuleName,
  workingFrom,
} from '../src/admin/rule-data'
import { kernelFromPublic } from './admin-harness'

let k: AdminKernel
let DEFAULT_BEHAVIOR: Json

beforeAll(async () => {
  const mods = await Promise.all(['rule-presets.js', 'rule-packs/registry.js', 'footer-segments-defaults.js'].map(path => kernelFromPublic<object>(path)))
  k = Object.assign({}, ...mods) as AdminKernel
  ;({ DEFAULT_BEHAVIOR } = await kernelFromPublic<{ DEFAULT_BEHAVIOR: Json }>('rule-behavior.js'))
})

const presets = [
  { id: 'default', baseline_id: 'default', channel: 'mp', rule_family: 'fbif', config: { text_color: '#544545' } },
  { id: 'ft-default-v1', baseline_id: 'ft-default-v1', channel: 'ft', rule_family: 'foodtalks-site', config: { text_color: '#111111' } },
  { id: 'ft-series-v1', baseline_id: 'ft-series-v1', channel: 'ft', rule_family: 'foodtalks-site', config: { text_color: '#333333', justify_paragraphs: false } },
  { id: 'site-custom', baseline_id: 'ft-series-v1', channel: 'ft', rule_family: 'foodtalks-site', config: { text_color: '#abcdef' } },
] as RulePreset[]

/** 打开一条规则、表单原样不动时有几处没存；改一下表单再数。 */
function dirtyOf(selected: Json, accountID: string, patch: Json = {}, isDraft = false) {
  const base = workingFrom(k, selected, accountID)
  return dirtyCount(k, { ...base, ...patch }, base, { isDraft, siteAccount: isSiteAccount(k, accountID) })
}

describe('规则编号、名字', () => {
  it('另存为已有名称时避开已有编号', () => {
    const doc = { presets: [{ id: 'demo' }, { id: 'demo-2' }] }
    expect(uniqueClientRuleID('Demo', doc)).toBe('demo-3')
    expect(uniqueClientRuleID('Another', doc)).toBe('another')
  })

  // 复制规则时 ID 一直会去重，显示名却曾原样沿用——下拉里两条同名规则用户无从分辨。
  it('复制与新建都不得产生同名规则', () => {
    const doc = { presets: [{ name: 'FBIF默认规则' }, { name: '新规则' }] }
    expect(uniqueClientRuleName('WowFood默认规则', doc), '不重名时保持原名').toBe('WowFood默认规则')
    expect(uniqueClientRuleName('FBIF默认规则', doc)).toBe('FBIF默认规则 副本')
    expect(uniqueClientRuleName('新规则', doc)).toBe('新规则 副本')

    const withCopy = { presets: [...doc.presets, { name: 'FBIF默认规则 副本' }] }
    expect(uniqueClientRuleName('FBIF默认规则', withCopy), '第二次复制继续递增').toBe('FBIF默认规则 副本 2')
    const withCopy2 = { presets: [...withCopy.presets, { name: 'FBIF默认规则 副本 2' }] }
    expect(uniqueClientRuleName('FBIF默认规则', withCopy2)).toBe('FBIF默认规则 副本 3')

    // 复制一份副本时要还原出原名再递增，否则会叠成「副本 副本」。
    expect(uniqueClientRuleName('FBIF默认规则 副本', withCopy)).toBe('FBIF默认规则 副本 2')
    expect(uniqueClientRuleName('FBIF默认规则 副本 2', withCopy2)).toBe('FBIF默认规则 副本 3')

    expect(uniqueClientRuleName('  ', doc), '空名回落到默认名后仍须去重').toBe('新规则 副本')
    expect(uniqueClientRuleName('FBIF默认规则', { presets: [] }), '空规则库不加后缀').toBe('FBIF默认规则')
  })
})

describe('账号用哪条、按规则族筛', () => {
  it('账号状态回退只读该账号 binding，不把网站回退到 legacy FBIF active_id', () => {
    const doc = { active_id: 'default', presets, accounts: [{ id: 'ft-series', active_id: 'site-custom' }] }
    expect(presetForAccount(doc, 'ft-series')?.id).toBe('site-custom')
    expect(presetForAccount(doc, 'missing')?.id, '未知账号不得静默读 FBIF active_id').toBeUndefined()
  })

  it('账号绑定修订号只从当前账号读取', () => {
    const doc = { accounts: [{ id: 'fbif', active_revision: 4 }, { id: 'ft-series', active_revision: 9 }] }
    expect(accountBindingRevision(doc, 'ft-series')).toBe(9)
    expect(accountBindingRevision(doc, 'missing')).toBe(0)
  })

  it('新建规则从显式 baseline preset 起步，不从 FBIF DEFAULT_RULE_CONFIG 起步', () => {
    const baseline = baselinePresetForNewRule({ presets }, presets.find(item => item.id === 'site-custom')!)
    expect(baseline?.id).toBe('ft-series-v1')
    expect(baseline?.config.text_color).toBe('#333333')
    expect(baseline?.config.justify_paragraphs).toBe(false)
  })

  it('规则选项按渲染规则族过滤，同为 mp 的独立模板也不可互绑', () => {
    const withSeries = presets.concat({ id: 'series', name: '', channel: 'mp', rule_family: 'foodtalks-series' })
    expect(compatibleRulePresets(withSeries, 'foodtalks-site').map(item => item.id)).toEqual(['ft-default-v1', 'ft-series-v1', 'site-custom'])
    expect(compatibleRulePresets(withSeries, 'fbif').map(item => item.id)).toEqual(['default'])
    expect(compatibleRulePresets(withSeries, 'foodtalks-series').map(item => item.id)).toEqual(['series'])
  })

  it('待确认基线的历史规则在后台可见，便于人工修复', () => {
    const migrationRule = { id: 'legacy-ambiguous', name: '', baseline_id: 'default', rule_family: 'fbif', migration_required: true }
    expect(compatibleRulePresets(presets.concat(migrationRule), 'foodtalks-site').some(item => item.id === 'legacy-ambiguous')).toBe(true)
  })

  it('历史基线确认只列当前渲染规则族，不提供必然被后端拒绝的跨族选项', () => {
    expect(migrationBaselinePresets(presets, 'fbif').map(item => item.id)).toEqual(['default'])
    expect(migrationBaselinePresets(presets, 'foodtalks-site').map(item => item.id)).toEqual(['ft-default-v1', 'ft-series-v1'])
  })
})

describe('存之前怎么拼', () => {
  it('保存公众号系列规则保留不可视编辑字段和 ft_series_materials，不注入网站-only 模块', () => {
    const editable = { schema_version: 2, modules: { theme: { font_size: '16' }, bottom_blocks: { schema_version: 2, enabled: false, presets: [] } } }
    const original = {
      heading_color: '#02396b',
      modules: { ft_series_materials: { cards: { Eileen: '/custom/eileen.jpg' } }, asset_library: { schema_version: 1, assets: [] } },
    }
    const merged = preserveUneditableRuleConfig(editable, original)
    expect(merged.heading_color).toBe('#02396b')
    expect(merged.modules.ft_series_materials.cards.Eileen).toBe('/custom/eileen.jpg')
    expect(merged.modules.fbif_footer).toBeUndefined()
  })

  it('发给服务端的配置去掉名称、说明', () => {
    const config = serverRuleConfigDocument({
      schema_version: 2,
      name: '只属于规则名称输入框',
      description: '只属于说明输入框',
      modules: { theme: { font_size: '16' } },
    })
    expect(config).toEqual({ schema_version: 2, modules: { theme: { font_size: '16' } } })
  })
})

describe('几处没存', () => {
  it('ft-default 原始 behavior 加载后不被误报为未保存改动', () => {
    const behavior = { author_regex: '^\\s*署名[：:]', lists: { wechat_trailer_markers: ['网站尾标'] } }
    const selected = { id: 'website-custom', baseline_id: 'ft-default-v1', name: '网站规则', description: '', config: {}, behavior }
    expect(dirtyOf(selected, 'ft-default', { behavior })).toBe(0)
  })

  it('FoodTalks 系列缺省 behavior 以空对象为基线，不注入 FBIF 默认造成假 dirty', () => {
    const selected = { id: 'foodtalks-series-default', baseline_id: 'foodtalks-series-default', name: '系列默认', description: '', config: {} }
    expect(dirtyOf(selected, 'foodtalks-series', { behavior: {} })).toBe(0)
  })

  it('文章默认方案发生变化必须计入 dirty，不能关闭后台静默丢稿', () => {
    const original = {
      schema_version: 1,
      enabled: true,
      author_aliases: { mote: ['Mote莫特'] },
      profiles: [{ id: 'mote', match: { author_alias_group: 'mote' }, block_visibility: { byline: true } }],
    }
    const selected = { id: 'default', name: 'FBIF默认规则', config: { modules: { article_footer_defaults: original } }, behavior: DEFAULT_BEHAVIOR }
    const changed = structuredClone(original)
    changed.profiles[0].block_visibility.byline = false
    expect(dirtyOf(selected, 'fbif')).toBe(0)
    expect(dirtyOf(selected, 'fbif', { articleFooterDefaults: changed })).toBeGreaterThan(0)
  })

  it('没存过的新规则算一处；页脚只在 FoodTalks 网站账号算', () => {
    const selected = { id: 'x', name: '规则', config: {} }
    expect(dirtyOf(selected, 'fbif', {}, true)).toBe(1)
    const footer = { ...workingFrom(k, selected, 'ft-default').footer, enabled: true }
    expect(dirtyOf(selected, 'ft-default', { footer })).toBe(1)
    expect(dirtyOf(selected, 'fbif', { footer })).toBe(0)
  })
})

describe('作者默认方案', () => {
  it('新建规则按账号 seed：只有 FBIF 默认启用 Mote 方案', () => {
    const fbif = articleFooterDefaultsSeedForAccount('fbif')
    expect(fbif.enabled).toBe(true)
    expect(fbif.profiles[0].block_visibility).toEqual({ byline: false, more_articles: true })
    expect(fbif.profiles[0].artifact_visibility).toEqual({ mote_ref_author_card: false })
    expect(fbif.profiles[0].subheading_size).toBe('16')
    for (const account of ['wowfood', 'foodtalks-series', 'ft-default', 'ft-series']) {
      const seeded = articleFooterDefaultsSeedForAccount(account)
      expect(seeded.enabled, `${account} 不应继承 FBIF 的 Mote 作者默认`).toBe(false)
      expect(seeded.profiles).toEqual([])
    }
  })

  it('非 FBIF 空文章默认方案在读取、启用时不补入 Mote', () => {
    const seed = articleFooterDefaultsSeedForAccount('wowfood')
    const working = articleFooterDefaultsFromPreset({ id: 'w', name: '', config: { modules: { article_footer_defaults: seed } } })
    working.enabled = true
    expect(seed.enabled).toBe(false)
    const normalized = normalizeArticleFooterDefaultsData(working)
    expect(normalized.enabled).toBe(true)
    expect(normalized.profiles).toEqual([])
    expect(normalized.author_aliases).toEqual({})
  })
})
