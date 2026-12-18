// 编辑器的账号（editor/accounts.ts）：开页用哪个账号、账号开错编辑器去哪、导入卡账号菜单的分组数据（红线 2 单层菜单）。
// 菜单本身由编辑器用组件库画（下拉的开合、键盘、焦点归组件库管），这里守分组数据；账号表用仓库里真的 rule-packs。
import { beforeAll, describe, expect, it } from 'vitest'
import { accountVariantsFor, buildAccountGroups, foreignChannelEditorPath, resolveInitialRulePackID } from '../src/editor/accounts'
import type { EditorKernel, RulePack } from '../src/editor/kernel'
import { kernelFromPublic } from './admin-harness'

let k: EditorKernel

beforeAll(async () => {
  const mods = await Promise.all(['rule-packs/registry.js', 'rule-packs/url.js'].map(path => kernelFromPublic<object>(path)))
  k = Object.assign({}, ...mods) as EditorKernel
})

describe('开页用哪个账号', () => {
  it('公众号编辑器照地址里的账号', () => {
    expect(resolveInitialRulePackID({ k, locationLike: { pathname: '/mp/foodtalks-series', search: '?account=fbif' }, storage: null })).toBe('foodtalks-series')
  })

  it('FoodTalks 编辑器认不出的账号回落渠道默认', () => {
    expect(
      resolveInitialRulePackID({ k, locationLike: { pathname: '/ft/default', search: '?account=fbif' }, storage: null, useChannelDefaultPath: true }),
    ).toBe('ft-default')
  })

  it('地址没写账号：看 ?account=，再看本机记的', () => {
    const storage = { getItem: () => 'wowfood' } as unknown as Storage
    expect(resolveInitialRulePackID({ k, locationLike: { pathname: '/', search: '?account=foodtalks-series' }, storage })).toBe('foodtalks-series')
    expect(resolveInitialRulePackID({ k, locationLike: { pathname: '/', search: '?account=fbif' }, storage })).toBe('fbif')
    expect(resolveInitialRulePackID({ k, locationLike: { pathname: '/', search: '?rule_pack=foodtalks-series' }, storage }), '更老的 ?rule_pack= 也认').toBe('foodtalks-series')
    expect(resolveInitialRulePackID({ k, locationLike: { pathname: '/', search: '' }, storage })).toBe('wowfood')
    expect(resolveInitialRulePackID({ k, locationLike: { pathname: '/', search: '?account=unknown' }, storage }), '认不出用默认账号').toBe('fbif')
  })

  it('账号开在另一个渠道的编辑器里：回它自己的编辑器', () => {
    const website = k.getRulePack('ft-default')
    const seriesWechat = k.getRulePack('foodtalks-series')
    expect(foreignChannelEditorPath(k, website, 'mp')).toBe('/ft/ft-default')
    expect(foreignChannelEditorPath(k, seriesWechat, 'mp')).toBe('')
    expect(foreignChannelEditorPath(k, website, 'ft')).toBe('')
  })
})

describe('账号菜单分组', () => {
  const packs = [
    { id: 'fbif', accountName: 'FBIF公众号', channel: 'mp', avatarUrl: '/a.webp' },
    { id: 'wowfood', accountName: 'WowFood爆品超市', channel: 'mp' }, // 无 avatarUrl → 降级
    { id: 'ft-default', accountName: '网站默认', channel: 'ft', avatarUrl: '/b.webp' },
  ] as RulePack[]

  it('按渠道分组（公众号在前）、渠道做标签、组内保留声明顺序', () => {
    const groups = buildAccountGroups(packs, 'fbif')
    expect(groups.map(g => g.channel), 'mp 组在 ft 组前').toEqual(['mp', 'ft'])
    expect(groups.map(g => g.label)).toEqual(['公众号', 'FoodTalks'])
    expect(groups[0].items.map(i => i.id), '组内按声明顺序').toEqual(['fbif', 'wowfood'])
    expect(groups[1].items.map(i => i.id)).toEqual(['ft-default'])
  })

  it('只把当前账号标 active（且仅一个）', () => {
    const flat = buildAccountGroups(packs, 'wowfood').flatMap(g => g.items)
    expect(flat.filter(i => i.active).map(i => i.id), '只有当前账号 active').toEqual(['wowfood'])
    expect(flat.find(i => i.id === 'fbif')?.active, '非当前账号 active=false').toBe(false)
  })

  it('activeId 不匹配任何账号时全部 active=false（不误标）', () => {
    expect(buildAccountGroups(packs, 'nonexistent').flatMap(g => g.items).every(i => !i.active)).toBe(true)
  })

  it('过滤空渠道组', () => {
    expect(buildAccountGroups(packs.filter(p => p.channel === 'mp'), 'fbif').map(g => g.channel), '无 ft 账号则不出 ft 组').toEqual(['mp'])
  })

  it('头像缺失降级到 FBIF 头像', () => {
    const wow = buildAccountGroups(packs, 'fbif')[0].items.find(i => i.id === 'wowfood')
    expect(wow?.avatarUrl).toBe('/fbif-avatar.webp')
  })

  it('真实账号表：顶层菜单只列 4 个公众号 + 1 个 FoodTalks，处于 ft-series 时根账号 FoodTalks 标 active', () => {
    const realPacks = k.listRulePacks()
    const groups = buildAccountGroups(realPacks, 'ft-series')
    expect(groups.map(g => g.channel)).toEqual(['mp', 'ft'])
    expect(groups[0].items.map(i => i.id)).toEqual(['fbif', 'foodtalks-series', 'wowfood', 'foodtalks-mp'])
    expect(groups[1].items.map(i => ({ id: i.id, name: i.name, active: i.active }))).toEqual([
      { id: 'ft-default', name: 'FoodTalks', active: true },
    ])
    expect(groups.flatMap(g => g.items).some(i => i.id === 'ft-series')).toBe(false)
  })

  it('accountVariantsFor 只在有子版式的账号族返回版式列表', () => {
    const realPacks = k.listRulePacks()
    expect(accountVariantsFor(realPacks, k.getRulePack('ft-default')).map(p => [p.id, p.variantLabel])).toEqual([
      ['ft-default', '常规资讯'],
      ['ft-series', '什么是系列'],
    ])
    expect(accountVariantsFor(realPacks, k.getRulePack('ft-series')).map(p => [p.id, p.variantLabel])).toEqual([
      ['ft-default', '常规资讯'],
      ['ft-series', '什么是系列'],
    ])
    expect(accountVariantsFor(realPacks, k.getRulePack('fbif'))).toEqual([])
    expect(accountVariantsFor(realPacks, null)).toEqual([])
  })
})
