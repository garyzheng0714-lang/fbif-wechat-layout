// FoodTalks 编辑器自己的那部分（site.ts）：文章信息整理、底部拖尾多方案自动匹配与本篇文章级隔离（不跨篇串稿）。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  authorFromText,
  createSiteEditor,
  normalizeSiteTags,
  reorderVisibleWithSpacers,
  replaceFirstAssetToken,
  siteMetaFromSession,
  type SiteDeps,
} from '../src/editor/site'
import { dropSlot, dropTarget } from '../src/editor/drag'
import { assetIdOf, assetRef } from '../src/lib/assets'
import type { EditorKernel, RulePack } from '../src/editor/kernel'
import { kernelFromPublic } from './admin-harness'

const stateKey = (presetId = 'fbif-original', accountId = 'ft-default') => `ft.footer.bottom_blocks.v2::${accountId}::${presetId}`

function richBlock(name: string, enabled: boolean, lines: string[], editable?: boolean) {
  return {
    type: 'rich_html',
    display_name: name,
    enabled,
    ...(editable === true ? { frontend_editable: true } : editable === false ? { frontend_editable: false } : {}),
    fields: { html_lines: lines },
  }
}

function titledBlock(name: string, title: string, image: string, editable = true) {
  return {
    type: 'titled_image',
    display_name: name,
    enabled: true,
    ...(editable ? { frontend_editable: true } : {}),
    fields: { title, title_size: 20, title_color: '#01396a', image, width: 600, note: '' },
  }
}

const STANDARD_BLOCKS = (full = true) => ({
  biz_coop: richBlock('商务合作', true, ['<p>商务合作</p>']),
  join_group: richBlock('加入微信群', full, ['<p>加入微信群</p>', '<p><img src="{{asset#ft_group_qr}}"></p>', '<p>二维码失效请联系工作人员</p>'], true),
  follow_account: richBlock('关注公众号', full, ['<p><img src="{{asset#ft_follow_qr}}"></p>'], true),
  logo: richBlock('品牌标志', full, ['<p>logo</p>']),
  more_info: richBlock('获取更多内容', full, ['<p>更多</p>']),
})

const BOTTOM_BLOCKS = {
  schema_version: 2,
  enabled: true,
  active_preset_id: 'fbif-original',
  presets: [
    {
      id: 'fbif-original',
      name: '常规拖尾',
      tip_mode: 'always',
      order: ['biz_coop', 'join_group', 'follow_account', 'logo', 'more_info'],
      blocks: STANDARD_BLOCKS(true),
    },
    {
      id: 'project-article',
      name: '项目推文',
      tip_mode: 'repost_only',
      match_sources: ['FBIF食品创新展'],
      order: ['follow_expo', 'follow_fbif_mp', 'logo', 'more_info'],
      blocks: {
        follow_expo: titledBlock('关注FBIF食品创新展', '关注FBIF食品创新展', '{{asset#ft_expo_qr}}'),
        follow_fbif_mp: titledBlock('关注FBIF食品饮料创新公众号', '关注FBIF食品饮料创新公众号', '{{asset#ft_mp_qr}}'),
        logo: richBlock('品牌标志', true, ['<p>logo</p>']),
        more_info: richBlock('获取更多内容', true, ['<p>更多</p>']),
      },
    },
    {
      id: 'repost-simple',
      name: '简版拖尾',
      tip_mode: 'always',
      order: ['biz_coop', 'join_group', 'follow_account', 'logo', 'more_info'],
      blocks: STANDARD_BLOCKS(false),
    },
  ],
}

const ASSETS = {
  assets: [
    { id: 'ft_group_qr', label: '加群二维码', url: '/assets/group.png', scope: 'ft-default' },
    { id: 'drink_group_qr', label: '饮料群二维码', url: '/assets/drink.png', scope: 'global' },
    { id: 'ft_follow_qr', label: '公众号二维码', url: '/assets/follow.png', scope: 'ft-default' },
    { id: 'ft_expo_qr', label: 'FBIF食品创新展二维码', url: '/assets/expo.jpg', scope: 'global' },
    { id: 'ft_mp_qr', label: 'FBIF食品饮料创新二维码', url: '/assets/mp-qr.jpg', scope: 'global' },
    { id: 'mp_only', label: '公众号专用', url: '/assets/mp.png', scope: 'fbif' },
  ],
}

const pack = { id: 'ft-default', channel: 'ft', accountName: 'FoodTalks', previewAccountName: 'FBIF食品饮料创新', variantLabel: '常规资讯' } as unknown as RulePack

let k: EditorKernel
let ready: boolean
let deps: SiteDeps & { sync: ReturnType<typeof vi.fn>; engine: () => { setArticleRepost: ReturnType<typeof vi.fn> } }
const repost = vi.fn(async () => true)

async function siteKernel(): Promise<EditorKernel> {
  const paths = [
    'engine-config.js',
    'editor-shell.js',
    'site-footer-state.js',
    'blocks/block-merge.js',
    'blocks/block-registry.gen.js',
    'blocks/footer-panel.js',
    'blocks/asset-picker.js',
    'asset-library.js',
    'footer-segments-defaults.js',
    'site-base.js',
  ]
  return Object.assign({}, ...(await Promise.all(paths.map(path => kernelFromPublic<object>(path))))) as EditorKernel
}

function editor(overrides: Partial<SiteDeps> = {}) {
  deps = {
    k,
    pack: () => pack,
    engine: () => ({ setArticleRepost: repost }),
    activeConfig: () => ({ preset: { config: { modules: { bottom_blocks: BOTTOM_BLOCKS, asset_library: ASSETS } } } }),
    ruleReady: () => ready,
    currentUrl: () => '',
    storage: localStorage,
    setChromeTitle: vi.fn(),
    sync: vi.fn(),
    onChange: vi.fn(),
    ...overrides,
  } as unknown as typeof deps
  return createSiteEditor(deps)
}

const articleState = (site: ReturnType<typeof editor>, presetId = 'fbif-original', accountId = 'ft-default') =>
  site.draftState().articleFooterStates[stateKey(presetId, accountId)]

beforeEach(async () => {
  localStorage.clear()
  repost.mockClear()
  ready = true
  k ??= await siteKernel()
})

describe('文章信息', () => {
  it('标签去空白、去空、最多 12 个', () => {
    expect(normalizeSiteTags([' 茶饮 ', '', '  ', '包装'])).toEqual(['茶饮', '包装'])
    expect(normalizeSiteTags(Array.from({ length: 15 }, (_, i) => `标签${i}`))).toHaveLength(12)
  })

  it('正文开头「作者：X」认出作者，中英文冒号都行', () => {
    expect(authorFromText('作者：Mote莫特')).toBe('Mote莫特')
    expect(authorFromText('本文作者: 张三，编辑：李四')).toBe('张三')
    expect(authorFromText('没有署名')).toBe('')
  })

  it('导入带来的标题、作者：作者依次看文章信息、解析结果、正文', () => {
    expect(siteMetaFromSession({ title: '标题', articleMeta: { author: '甲' } })).toEqual({ title: '标题', author: '甲' })
    expect(siteMetaFromSession({ result: { authorName: '乙' }, input: { payload: '作者：丙' } }).author).toBe('乙')
    expect(siteMetaFromSession({ input: { title: '链接标题', payload: '作者：乙\n正文' } })).toEqual({ title: '链接标题', author: '乙' })
    expect(siteMetaFromSession({ input: { payload: { paragraphs: [{ runs: [{ text: '作者：' }, { text: '丙' }] }] } } }).author).toBe('丙')
  })

  it('FoodTalks 常规转载优先采用 result.articleMeta.author：不回退宣传语 byline 或账号名，手改作者优先，其他载体不变', () => {
    // 1. 排版内核返回纯作者姓名：优先采用，压过宣传语 byline
    expect(
      siteMetaFromSession({
        input: { kind: 'blocks', isRepost: true, payload: { byline: '示例公众号宣传语' } },
        result: { title: '转载标题', siteIsRepost: true, articleMeta: { author: '示例作者' } },
      }),
    ).toEqual({ title: '转载标题', author: '示例作者' })

    // 2. 排版内核明确返回空串：不回退宣传语 byline，导入后也不保留默认账号名
    expect(
      siteMetaFromSession({
        input: { kind: 'blocks', isRepost: true, payload: { byline: '示例公众号宣传语' } },
        result: { title: '无作者转载', siteIsRepost: true, articleMeta: { author: '' } },
      }),
    ).toEqual({ title: '无作者转载', author: '' })

    const site = editor()
    site.inputStarted({ isRepost: true })
    expect(site.view().meta.author).toBe('FBIF食品饮料创新')

    const withAuthor = {
      input: { kind: 'blocks', isRepost: true, payload: { byline: '示例公众号宣传语', blocks: [] } },
      result: { title: '有作者转载', siteIsRepost: true, articleMeta: { author: '示例作者' } },
    }
    site.sessionActivated(withAuthor)
    expect(site.view().meta.author).toBe('示例作者')

    // 新转载明确无作者（articleMeta.author=""）：清空默认账号名，绝不用宣传语 byline 回填
    site.inputStarted({ isRepost: true })
    const withoutAuthor = {
      input: { kind: 'blocks', isRepost: true, payload: { byline: '示例公众号宣传语', blocks: [] } },
      result: { title: '无作者转载', siteIsRepost: true, articleMeta: { author: '' } },
    }
    site.sessionActivated(withoutAuthor)
    expect(site.view().meta.author).toBe('')

    // 手动改过作者优先：同篇再次激活不被内核结果覆盖
    site.setAuthor('手改作者')
    site.sessionActivated(withoutAuthor)
    expect(site.view().meta.author).toBe('手改作者')
    site.sessionActivated({ ...withoutAuthor, result: { ...withoutAuthor.result, articleMeta: { author: '示例作者' } } })
    expect(site.view().meta.author).toBe('手改作者')

    // 未收到显式 articleMeta.author 的其他载体（如 Word / 普通原创）行为保持不变
    site.inputStarted({ source: 'file' })
    site.sessionActivated({
      input: { kind: 'docx', payload: '文档正文' },
      result: { title: 'Word 稿', authorName: '', summary: '' },
    })
    expect(site.view().meta.author).toBe('FBIF食品饮料创新')
  })

  it('链接导语移入摘要，Word 取自己的摘要，Markdown 不带上一篇摘要，同篇重排保留手改', () => {
    const site = editor()
    const blocks = [{ k: 'txt', text: '链接导语' }, { k: 'h', text: '正文' }]
    site.articleBlocks(blocks)
    site.inputStarted({ isRepost: true })
    site.sessionActivated({ input: { kind: 'blocks', payload: blocks, isRepost: true } })
    expect(site.view().meta.summary).toBe('链接导语')
    expect(blocks).toEqual([{ k: 'h', text: '正文' }])

    site.inputStarted({ source: 'file' })
    const doc = { input: { kind: 'docx', payload: '文档正文' }, result: { title: '文档标题', authorName: '作者', summary: '文档摘要' } }
    site.sessionActivated(doc)
    expect(site.view().meta.summary).toBe('文档摘要')
    site.setTitle('手改标题')
    site.setAuthor('手改作者')
    site.setSummary('手改摘要')
    site.sessionActivated(doc)
    expect(site.view().meta).toMatchObject({ title: '手改标题', author: '手改作者', summary: '手改摘要' })

    site.inputStarted({ source: 'file' })
    site.sessionActivated({ input: { kind: 'md', payload: '新稿正文' } })
    expect(site.view().meta.summary).toBe('')
  })

  it('恢复草稿时优先还原保存的文章属性，且同步重建 engineConfig（链接原创稿恢复后不误变转载）', () => {
    const site = editor()
    site.restored({ closure_state: { is_repost: true } })
    expect(site.view().strategy).toBe('repost')
    expect(deps.sync).toHaveBeenLastCalledWith(false)

    // 链接稿 input.isRepost 固定为 true，但草稿里记下了 original 与手动方案及换图覆盖
    const before = editor()
    before.inputStarted({ source: 'blocks', sourceName: 'FBIF食品创新展', provenance: { original: true }, isRepost: true })
    before.setImage('follow_expo', '{{asset#drink_group_qr}}')
    const saved = before.draftState()

    const after = editor()
    after.restored({
      host_state: { site: saved },
      closure_state: { article_session: { input: { kind: 'blocks', payload: '正文', isRepost: true } }, is_repost: true },
    })
    expect(after.view().strategy).toBe('original')
    expect(after.view().footer?.presetId).toBe('project-article')
    expect(after.view().footer?.segments.find(s => s.key === 'follow_expo')?.image).toMatchObject({
      value: '{{asset#drink_group_qr}}',
      overridden: true,
    })
    expect(deps.sync).toHaveBeenLastCalledWith(false)
  })

  it('去后台转一圈回来：手填的标题、作者、摘要、标签、来源号、手动方案与本篇换图原样在，按当前规则重排也不冲掉', () => {
    const doc = { input: { kind: 'docx', payload: '文档正文' }, result: { title: '文档标题', authorName: '', summary: '文档摘要' } }
    const before = editor()
    before.inputStarted({ source: 'blocks', sourceName: 'FBIF食品创新展', isRepost: true })
    before.sessionActivated(doc)
    before.setTitle('手改标题')
    before.setAuthor('手改作者')
    before.setSummary('手改摘要')
    before.setTags(['一个很长很长的标签'])
    before.setPreset('repost-simple')
    const saved = before.draftState()

    const after = editor()
    after.restored({ host_state: { site: saved }, closure_state: { article_session: doc } })
    const meta = { title: '手改标题', author: '手改作者', summary: '手改摘要', tags: ['一个很长很长的标签'] }
    expect(after.view().meta).toEqual(meta)
    expect(after.view().footer).toMatchObject({ presetId: 'repost-simple', presetOverride: 'repost-simple', autoPreset: { id: 'project-article', name: '项目推文' } })
    after.sessionActivated(doc)
    expect(after.view().meta).toEqual(meta)
    expect(after.view().imported).toEqual(before.view().imported)
  })
})

describe('拖尾的纯规则', () => {
  it('只换第一处素材引用', () => {
    expect(replaceFirstAssetToken(['a {{asset#x}}', 'b {{asset#y}}'], '{{asset#z}}')).toEqual(['a {{asset#z}}', 'b {{asset#y}}'])
  })

  it('拖动排序时每个间距块跟着所属模块走，不全部赶到末尾', () => {
    const isSpacer = (id: string) => id.startsWith('sp')
    expect(reorderVisibleWithSpacers(['tip', 'a', 'sp1', 'b', 'sp2', 'c'], isSpacer, 'c', 0)).toEqual(['tip', 'c', 'a', 'sp1', 'b', 'sp2'])
    expect(reorderVisibleWithSpacers(['tip', 'sp0', 'a', 'sp1', 'b'], isSpacer, 'b', 0)).toEqual(['tip', 'sp0', 'b', 'a', 'sp1'])
  })

  it('拖动落点：按中线算第几个之前，原地松手不算挪', () => {
    const rects = [{ top: 0, height: 40 }, { top: 40, height: 40 }, { top: 80, height: 40 }]
    expect(dropSlot(10, rects)).toBe(0)
    expect(dropSlot(70, rects)).toBe(2)
    expect(dropSlot(200, rects)).toBe(3)
    expect(dropTarget(0, 3)).toBe(2)
    expect(dropTarget(2, 0)).toBe(0)
    expect(dropTarget(1, 1)).toBeNull()
    expect(dropTarget(1, 2)).toBeNull()
  })

  it('素材引用和段名共用一份', async () => {
    expect(assetIdOf(' {{asset#ft_logo}} ')).toBe('ft_logo')
    expect(assetIdOf('https://x/y.png')).toBe('')
    expect(assetRef('ft_logo')).toBe('{{asset#ft_logo}}')
    expect(assetRef('')).toBe('')
    const kernelAssets = await kernelFromPublic<{ assetIdOf(value: unknown): string; assetRef(id: string): string }>('asset-library.js')
    for (const value of [' {{asset#ft_logo}} ', '{{ASSET#Ft-Logo_2}}', '{{asset:logo}}', '{{asset#a}} x', 'https://x/y.png', '', null]) {
      expect(assetIdOf(value)).toBe(kernelAssets.assetIdOf(value))
    }
    for (const id of ['ft_logo', '']) expect(assetRef(id)).toBe(kernelAssets.assetRef(id))
    const segments = await kernelFromPublic<{ segmentLabel(key: string): string; hasSegmentLabel(key: string): boolean }>('footer-segments-defaults.js')
    expect(segments.segmentLabel('join_group')).toBe('加入微信群')
    expect(segments.segmentLabel('custom_x')).toBe('custom_x')
    expect(segments.hasSegmentLabel('bd_card')).toBe(true)
  })
})

describe('拖尾多方案自动匹配与文章级隔离（红线 20）', () => {
  it('规则没就绪：面板灰着，点了不改草稿也不碰本机存储', () => {
    ready = false
    const site = editor()
    expect(site.view().footer?.editable).toBe(false)
    site.setSegment('logo', false)
    site.setFooterEnabled(false)
    site.setImage('join_group', '{{asset#drink_group_qr}}')
    site.moveSegment('logo', 0)
    site.setPreset('project-article')
    expect(localStorage.length).toBe(0)
    expect(site.draftState().articleFooterStates).toEqual({})
    expect(deps.sync).not.toHaveBeenCalled()
  })

  it('FBIF食品创新展命中项目推文：原创关声明、转载留声明，支持单篇换图与手动切方案', () => {
    const site = editor()
    site.inputStarted({
      source: 'blocks',
      origin: 'url-import',
      title: 'FBIF2026 展会回顾',
      sourceName: 'FBIF 食品创新展',
      provenance: { original: true },
      isRepost: true,
    })
    expect(deps.sync).toHaveBeenCalledWith(false)
    expect(site.view().strategy).toBe('original')
    const footer = site.view().footer!
    expect(footer.presetId).toBe('project-article')
    expect(footer.presetOverride).toBe('')
    expect(footer.autoPreset).toEqual({ id: 'project-article', name: '项目推文' })
    // 项目推文 tip_mode=repost_only：原创关闭声明
    expect(footer.tip?.checked).toBe(false)
    expect(footer.segments.map(s => s.label)).toEqual([
      '关注FBIF食品创新展',
      '关注FBIF食品饮料创新公众号',
      '品牌标志',
      '获取更多内容',
    ])
    // 未手改时传给引擎不锁死 _bottomBlocksPresetId，由内核一次计算
    const autoCfg = site.engineConfig({ flat: {}, behavior: {}, prev: {} })
    expect(autoCfg._bottomBlocksPresetId).toBeUndefined()

    // 切到转载：仍用项目推文，但自动打开转载出处声明（tip_mode=repost_only）
    site.setStrategy('repost')
    expect(site.view().footer!.presetId).toBe('project-article')
    expect(site.view().footer!.tip?.checked).toBe(true)

    // 切回原创并做 titled_image 单篇换图
    site.setStrategy('original')
    expect(site.view().footer!.tip?.checked).toBe(false)
    site.setImage('follow_expo', '{{asset#drink_group_qr}}')
    expect(articleState(site, 'project-article').override.overrides.follow_expo.fields).toEqual({ image: '{{asset#drink_group_qr}}' })
    expect(localStorage.length).toBe(0)
    const manualCfg = site.engineConfig({ flat: {}, behavior: {}, prev: {} })
    expect(manualCfg._bottomBlocksPresetId).toBe('project-article')
    expect(manualCfg._bottomBlocksOverride.overrides.follow_expo.fields).toEqual({ image: '{{asset#drink_group_qr}}' })

    site.resetImage('follow_expo')
    expect(articleState(site, 'project-article').override.overrides.follow_expo.fields).toBeUndefined()

    // 手动切换拖尾方案：常规拖尾 / 简版拖尾 / 切回自动
    site.setPreset('fbif-original')
    expect(deps.sync).toHaveBeenLastCalledWith(true)
    expect(site.view().footer).toMatchObject({ presetId: 'fbif-original', presetOverride: 'fbif-original' })
    expect(site.view().footer!.tip?.checked).toBe(true)

    site.setPreset('repost-simple')
    expect(site.view().footer).toMatchObject({ presetId: 'repost-simple', presetOverride: 'repost-simple' })
    expect(site.view().footer!.segments.find(s => s.key === 'biz_coop')?.checked).toBe(true)
    expect(site.view().footer!.segments.find(s => s.key === 'join_group')?.checked).toBe(false)

    site.setPreset('')
    expect(site.view().footer).toMatchObject({ presetId: 'project-article', presetOverride: '' })
  })

  it('跨方案换稿绝不串图、不串关闭态（P0-3 回归）', () => {
    const site = editor()
    site.inputStarted({ source: 'file', file: '第一篇.docx' })
    site.sessionActivated({ input: { kind: 'docx', payload: '第一篇正文' } })
    // 第一篇选项目推文，换掉二维码并关掉拖尾，再切回常规拖尾
    site.setPreset('project-article')
    site.setImage('follow_expo', '{{asset#drink_group_qr}}')
    site.setFooterEnabled(false)
    site.setPreset('fbif-original')

    // 导入第二篇后再选项目推文：必须回到规则默认（原二维码 + 开启），绝不继承第一篇
    site.inputStarted({ source: 'file', file: '第二篇.docx' })
    site.sessionActivated({ input: { kind: 'docx', payload: '第二篇正文' } })
    site.setPreset('project-article')
    const footer = site.view().footer!
    expect(footer.enabled).toBe(true)
    expect(footer.segments.find(s => s.key === 'follow_expo')?.image).toMatchObject({
      value: '{{asset#ft_expo_qr}}',
      overridden: false,
    })
  })

  it('空白页导入前先选好项目推文并关掉某块，再传 Word 完整保留预调；已有稿后再换新稿才重置（P2-2）', () => {
    const site = editor()
    site.setPreset('project-article')
    site.setSegment('logo', false)
    site.inputStarted({ source: 'file', file: '展会稿.docx' })
    expect(site.view().footer).toMatchObject({ presetId: 'project-article', presetOverride: 'project-article' })
    site.sessionActivated({ input: { kind: 'docx', payload: '展会稿正文' } })
    expect(site.view().footer).toMatchObject({ presetId: 'project-article', presetOverride: 'project-article' })
    expect(site.view().footer!.segments.find(s => s.key === 'logo')?.checked).toBe(false)

    // 换第二篇：回到自动匹配且开关恢复默认
    site.inputStarted({ source: 'file', file: '普通资讯.docx' })
    expect(site.view().footer).toMatchObject({ presetId: 'fbif-original', presetOverride: '' })
    expect(site.view().footer!.segments.find(s => s.key === 'logo')?.checked).toBe(true)
  })

  it('规则重拉水合期间 ruleReady 暂为 false 时，engineConfig 仍保留本篇换图与开关，rulesReady 后同步不分裂（P0-4 回归）', () => {
    const site = editor()
    site.inputStarted({ source: 'file', file: '展会稿.docx' })
    site.sessionActivated({ input: { kind: 'docx', payload: '展会稿正文' } })
    site.setPreset('project-article')
    site.setImage('follow_expo', '{{asset#drink_group_qr}}')
    site.setSegment('logo', false)
    deps.sync.mockClear()

    // 模拟 trackHydration 开始：win._activeRuleReady 翻回 false，activeRule.hydrate 抢先调 refreshRuleConsumers -> engineConfig
    ready = false
    const duringHydrate = site.engineConfig({ flat: {}, behavior: {}, prev: {} })
    expect(duringHydrate._bottomBlocksPresetId).toBe('project-article')
    expect(duringHydrate._bottomBlocksOverride.overrides.follow_expo.fields).toEqual({ image: '{{asset#drink_group_qr}}' })
    expect(duringHydrate._bottomBlocksOverride.overrides.logo.enabled).toBe(false)

    // hydrate .then() 把 ruleReady 翻回 true 并派发 rulesReady：有本篇定制时主动同步引擎配置
    ready = true
    site.rulesReady()
    expect(deps.sync).toHaveBeenCalledWith(true)
    const afterReady = site.engineConfig({ flat: {}, behavior: {}, prev: {} })
    expect(afterReady._bottomBlocksOverride.overrides.follow_expo.fields).toEqual({ image: '{{asset#drink_group_qr}}' })
  })

  it('后台未勾选 frontend_editable 时严格锁定，编辑器既不显示换图也不接受 setImage（P0-6 回归）', () => {
    const lockedModules = {
      bottom_blocks: {
        schema_version: 2,
        enabled: true,
        active_preset_id: 'project-article',
        presets: [
          {
            id: 'project-article',
            name: '项目推文',
            tip_mode: 'repost_only',
            order: ['follow_expo', 'join_group'],
            blocks: {
              follow_expo: titledBlock('关注FBIF食品创新展', '关注FBIF食品创新展', '{{asset#ft_expo_qr}}', false),
              join_group: richBlock('加入微信群', true, ['<p><img src="{{asset#ft_group_qr}}"></p>']),
            },
          },
        ],
      },
      asset_library: ASSETS,
    }
    const site = editor({ activeConfig: () => ({ config: { modules: lockedModules } }) })
    expect(site.view().footer!.segments.find(s => s.key === 'follow_expo')?.image).toBeNull()
    expect(site.view().footer!.segments.find(s => s.key === 'join_group')?.image).toBeNull()
    site.setImage('follow_expo', '{{asset#drink_group_qr}}')
    site.setImage('join_group', '{{asset#drink_group_qr}}')
    expect(articleState(site, 'project-article')?.override?.overrides?.follow_expo?.fields).toBeUndefined()
    expect(articleState(site, 'project-article')?.override?.overrides?.join_group?.fields).toBeUndefined()
  })

  it('启用区块缺少图片素材时在 footer.missingAssets 中明确提示', () => {
    const brokenAssets = { assets: ASSETS.assets.filter(a => a.id !== 'ft_expo_qr') }
    const site = editor({
      activeConfig: () => ({ preset: { config: { modules: { bottom_blocks: BOTTOM_BLOCKS, asset_library: brokenAssets } } } }),
    })
    site.setPreset('project-article')
    expect(site.view().footer!.missingAssets).toEqual([
      { blockId: 'follow_expo', blockLabel: '关注FBIF食品创新展', assetId: 'ft_expo_qr' },
    ])
  })

  it('换图写进文章会话 fields、留着 {{asset#id}}，恢复默认就删掉', () => {
    const site = editor()
    site.setImage('join_group', '{{asset#drink_group_qr}}')
    const lines = articleState(site).override.overrides.join_group.fields.html_lines
    expect(lines[1]).toContain('{{asset#drink_group_qr}}')
    expect(lines[0]).toBe('<p>加入微信群</p>')
    expect(lines[2]).toBe('<p>二维码失效请联系工作人员</p>')
    const row = site.view().footer!.segments.find(s => s.key === 'join_group')!
    expect(row.image).toMatchObject({ value: '{{asset#drink_group_qr}}', overridden: true })
    expect(deps.sync).toHaveBeenLastCalledWith(true)

    site.resetImage('join_group')
    expect(articleState(site).override.overrides.join_group.fields).toBeUndefined()
    expect(site.view().footer!.segments.find(s => s.key === 'join_group')!.image).toMatchObject({ value: '{{asset#ft_group_qr}}', overridden: false })
  })

  it('选回规则默认那张图不算手改', () => {
    const site = editor()
    site.setImage('join_group', '{{asset#ft_group_qr}}')
    expect(articleState(site).override.overrides.join_group.fields).toBeUndefined()
  })

  it('换图只列 FoodTalks 网站和公共的素材', () => {
    const ids = editor().view().footer!.assets.map(a => a.id)
    expect(ids).toEqual(['ft_group_qr', 'drink_group_qr', 'ft_follow_qr', 'ft_expo_qr', 'ft_mp_qr'])
  })

  it('拖动排序：提示声明固定在最前', () => {
    const site = editor()
    site.moveSegment('more_info', 0)
    expect(articleState(site).override.order).toEqual(['tip', 'more_info', 'biz_coop', 'join_group', 'follow_account', 'logo'])
    expect(site.view().footer!.tip?.key).toBe('tip')
    expect(site.view().footer!.segments.map(s => s.key)[0]).toBe('more_info')
  })

  it('总开关关了再开：一段都没开时按规则默认预设开', () => {
    const site = editor()
    for (const row of site.view().footer!.segments) site.setSegment(row.key, false)
    site.setSegment('tip', false)
    site.setFooterEnabled(false)
    expect(site.view().footer!.enabled).toBe(false)
    site.setFooterEnabled(true)
    const on = site.view().footer!.segments.filter(row => row.checked).map(row => row.key)
    expect(on.length).toBeGreaterThan(0)
  })

  it('换了一篇：上一篇的换图清掉', () => {
    const site = editor()
    site.sessionActivated({ input: { payload: '第一篇', kind: 'text' } })
    site.setImage('join_group', '{{asset#drink_group_qr}}')
    expect(articleState(site).override.overrides.join_group.fields).toBeDefined()
    site.sessionActivated({ input: { payload: '第二篇', kind: 'text' } })
    expect(articleState(site)).toBeUndefined()
  })

  it('系列名片只换本篇的图片，通过 _bottomBlocksOverride 生效，同篇重排保留，下一篇从规则默认开始', () => {
    const cardLines = ['<p><img src="{{asset#ftss_bd_default}}"></p>']
    const modules = {
      bottom_blocks: {
        schema_version: 2,
        enabled: true,
        active_preset_id: 'ft-series-coop',
        presets: [
          {
            id: 'ft-series-coop',
            name: '什么是系列商务合作',
            tip_mode: 'never',
            order: ['bd_card', 'logo'],
            blocks: {
              bd_card: richBlock('BD 名片', true, cardLines, true),
              logo: richBlock('品牌标志', true, ['<p>logo</p>']),
            },
          },
        ],
      },
      asset_library: {
        assets: [
          { id: 'ftss_bd_default', url: '/assets/default.png', scope: 'global' },
          { id: 'ftss_bd_other', url: '/assets/other.png', scope: 'global' },
          { id: 'mp_bd_foreign', url: '/assets/mp-bd.png', scope: 'fbif', tags: ['BD名片'] },
          { id: 'other_image', url: '/assets/logo.png', scope: 'global' },
        ],
      },
    }
    const site = editor({ pack: () => ({ ...pack, id: 'ft-series' }), activeConfig: () => ({ config: { modules } }) })
    const session = { input: { kind: 'docx', payload: '第一篇' } }
    const bdOverride = () => site.engineConfig({ flat: {}, behavior: {}, prev: {} })._bottomBlocksOverride?.overrides?.bd_card
    site.sessionActivated(session)
    const choices = site.view().footer!.segments.find(row => row.key === 'bd_card')!.bdCard!
    expect(choices.options.map(option => option.id)).toEqual(['ftss_bd_default', 'ftss_bd_other'])
    expect(choices.thumb).toBe('/assets/default.png')
    site.setBdCard('{{asset#ftss_bd_other}}')
    site.sessionActivated(session)
    expect(bdOverride()).toEqual({ enabled: true, fields: { html_lines: ['<p><img src="{{asset#ftss_bd_other}}"></p>'] } })
    expect(site.view().footer!.segments.find(row => row.key === 'bd_card')!.bdCard?.thumb).toBe('/assets/other.png')
    site.inputStarted({ source: 'file' })
    expect(bdOverride()).toBeUndefined()
    site.setBdCard('{{asset#ftss_bd_other}}')
    site.sessionActivated({ input: { kind: 'docx', payload: '第二篇' } })
    expect(bdOverride()).toBeUndefined()
  })

  it('原创、转载切换先同步 engineConfig 再交给引擎重排', () => {
    const calls: string[] = []
    repost.mockImplementation(async () => {
      calls.push('repost')
      return true
    })
    const site = editor({
      sync: vi.fn((rerender: boolean) => {
        calls.push(`sync:${rerender}`)
      }),
    })
    site.setStrategy('repost')
    expect(calls).toEqual(['sync:false', 'repost'])
    expect(repost).toHaveBeenCalledWith(true)
    expect(site.view().strategy).toBe('repost')
    expect(site.view().footer?.presetId).toBe('fbif-original')
    site.setStrategy('repost')
    expect(repost).toHaveBeenCalledTimes(1)
  })

  it('正文轻编辑标记随草稿持久并在恢复后保留，换新稿或清空后重置', () => {
    const site = editor()
    expect(site.view().bodyEdited).toBe(false)
    site.setBodyEdited(true)
    expect(site.view().bodyEdited).toBe(true)
    const draft = site.draftState()
    expect(draft.bodyEdited).toBe(true)

    const reopened = editor()
    reopened.restored({ closure_state: {}, host_state: { site: draft } })
    expect(reopened.view().bodyEdited).toBe(true)

    // 旧稿还在预览里，等新稿换上来才清掉，这时切版式才不会丢改动。
    reopened.inputStarted({ source: 'text', title: '新稿' })
    expect(reopened.view().bodyEdited).toBe(true)
    reopened.sessionActivated({ articleId: 2, input: { articleId: 2, kind: 'blocks', payload: { blocks: [] } } })
    expect(reopened.view().bodyEdited).toBe(false)
  })
})
