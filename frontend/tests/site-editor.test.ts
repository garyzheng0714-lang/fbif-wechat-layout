// FoodTalks 编辑器自己的那部分（site.ts）：文章信息整理、页脚拖尾的本篇手改。页脚状态走仓库里真的 site-footer-state.js。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  authorFromText,
  createSiteEditor,
  normalizeSiteTags,
  replaceFirstAssetToken,
  siteMetaFromSession,
  type SiteDeps,
} from '../src/editor/site'
import { dropSlot, dropTarget } from '../src/editor/drag'
import { assetIdOf, assetRef } from '../src/lib/assets'
import type { EditorKernel, RulePack } from '../src/editor/kernel'
import { kernelFromPublic } from './admin-harness'

const KEY = 'ft.footer.bottom_blocks.override::ft-default'

const FOOTER_LIB = {
  enabled: true,
  active_preset_id: 'full',
  segment_order: ['biz_coop', 'join_group', 'follow_account', 'logo', 'more_info'],
  segments: {
    tip: { html_lines: ['<p>提示</p>'] },
    biz_coop: { html_lines: ['<p>商务合作</p>'] },
    join_group: { html_lines: ['<p>加入微信群</p>', '<p><img src="{{asset#ft_group_qr}}"></p>', '<p>二维码失效请联系工作人员</p>'] },
    follow_account: { html_lines: ['<p><img src="{{asset#ft_follow_qr}}"></p>'] },
    logo: { html_lines: ['<p>logo</p>'] },
    more_info: { html_lines: ['<p>更多</p>'] },
  },
  presets: [
    { id: 'full', name: '完整页脚', segments: { tip: 1, biz_coop: 1, join_group: 1, follow_account: 1, logo: 1, more_info: 1 } },
    { id: 'tip-only', name: '仅提示声明', segments: { tip: 1 } },
    { id: 'none', name: '无页脚', segments: {} },
  ],
}

const ASSETS = {
  assets: [
    { id: 'ft_group_qr', label: '加群二维码', url: '/assets/group.png', scope: 'ft-default' },
    { id: 'drink_group_qr', label: '饮料群二维码', url: '/assets/drink.png', scope: 'global' },
    { id: 'ft_follow_qr', label: '公众号二维码', url: '/assets/follow.png', scope: 'ft-default' },
    { id: 'mp_only', label: '公众号专用', url: '/assets/mp.png', scope: 'fbif' },
  ],
}

const pack = { id: 'ft-default', channel: 'ft', accountName: '网站默认', previewAccountName: 'FBIF食品饮料创新' } as unknown as RulePack

let k: EditorKernel
let ready: boolean
let deps: SiteDeps & { sync: ReturnType<typeof vi.fn>; engine: () => { setArticleRepost: ReturnType<typeof vi.fn> } }
const repost = vi.fn(async () => true)

async function siteKernel(): Promise<EditorKernel> {
  const paths = ['engine-config.js', 'editor-shell.js', 'site-footer-state.js', 'blocks/block-merge.js', 'blocks/asset-picker.js', 'asset-library.js', 'footer-segments-defaults.js', 'site-base.js']
  return Object.assign({}, ...(await Promise.all(paths.map(path => kernelFromPublic<object>(path))))) as EditorKernel
}

function editor(overrides: Partial<SiteDeps> = {}) {
  deps = {
    k,
    pack: () => pack,
    engine: () => ({ setArticleRepost: repost }),
    activeConfig: () => ({ preset: { config: { modules: { fbif_footer: FOOTER_LIB, asset_library: ASSETS } } } }),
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

const stored = () => JSON.parse(localStorage.getItem(KEY) || 'null')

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

  it('恢复草稿时按保存的文章输入还原原创或转载，旧草稿可从保存的标记还原', () => {
    const site = editor()
    site.restored({ closure_state: { is_repost: true } })
    expect(site.view().strategy).toBe('repost')
    site.restored({ closure_state: { last_render_input: { isRepost: false }, is_repost: true } })
    expect(site.view().strategy).toBe('original')
    site.restored({ closure_state: { article_session: { input: { isRepost: true } }, last_render_input: { isRepost: false } } })
    expect(site.view().strategy).toBe('repost')
  })

  it('去后台转一圈回来：手填的标题、作者、摘要、标签原样在，按当前规则重排也不冲掉', () => {
    const doc = { input: { kind: 'docx', payload: '文档正文' }, result: { title: '文档标题', authorName: '', summary: '文档摘要' } }
    const before = editor()
    before.inputStarted({ source: 'file', file: '稿.docx' })
    before.sessionActivated(doc)
    before.setTitle('手改标题')
    before.setAuthor('手改作者')
    before.setSummary('手改摘要')
    before.setTags(['一个很长很长的标签'])
    const saved = before.draftState()

    const after = editor()
    after.restored({ host_state: { site: saved }, closure_state: { article_session: doc } })
    const meta = { title: '手改标题', author: '手改作者', summary: '手改摘要', tags: ['一个很长很长的标签'] }
    expect(after.view().meta).toEqual(meta)
    after.sessionActivated(doc)
    expect(after.view().meta).toEqual(meta)
    expect(after.view().imported).toEqual(before.view().imported)
  })
})

describe('拖尾的纯规则', () => {
  it('只换第一处素材引用', () => {
    expect(replaceFirstAssetToken(['a {{asset#x}}', 'b {{asset#y}}'], '{{asset#z}}')).toEqual(['a {{asset#z}}', 'b {{asset#y}}'])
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
    // 页面这份写法和内核 asset-library.js 那份逐个对上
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

describe('拖尾本篇手改（红线 20）', () => {
  it('规则没就绪：面板灰着，点了也不往本机写', () => {
    ready = false
    const site = editor()
    expect(site.view().footer?.editable).toBe(false)
    const before = localStorage.getItem(KEY)
    site.setSegment('logo', false)
    site.setFooterEnabled(false)
    site.setImage('join_group', '{{asset#drink_group_qr}}')
    site.moveSegment('logo', 0)
    expect(localStorage.getItem(KEY)).toBe(before)
    expect(deps.sync).not.toHaveBeenCalled()
  })

  it('换图写进 fields、留着 {{asset#id}}，恢复默认就删掉', () => {
    const site = editor()
    site.setImage('join_group', '{{asset#drink_group_qr}}')
    const lines = stored().override.overrides.join_group.fields.html_lines
    expect(lines[1]).toContain('{{asset#drink_group_qr}}')
    expect(lines[0]).toBe('<p>加入微信群</p>')
    expect(lines[2]).toBe('<p>二维码失效请联系工作人员</p>')
    const row = site.view().footer!.segments.find(s => s.key === 'join_group')!
    expect(row.image).toMatchObject({ value: '{{asset#drink_group_qr}}', overridden: true })
    expect(deps.sync).toHaveBeenLastCalledWith(true)

    site.resetImage('join_group')
    expect(stored().override.overrides.join_group.fields).toBeUndefined()
    expect(site.view().footer!.segments.find(s => s.key === 'join_group')!.image).toMatchObject({ value: '{{asset#ft_group_qr}}', overridden: false })
  })

  it('选回规则默认那张图不算手改', () => {
    const site = editor()
    site.setImage('join_group', '{{asset#ft_group_qr}}')
    expect(stored().override.overrides.join_group.fields).toBeUndefined()
  })

  it('换图只列 FoodTalks 网站和公共的素材', () => {
    const ids = editor().view().footer!.assets.map(a => a.id)
    expect(ids).toEqual(['ft_group_qr', 'drink_group_qr', 'ft_follow_qr'])
  })

  it('拖动排序：提示声明固定在最前', () => {
    const site = editor()
    site.moveSegment('more_info', 0)
    expect(stored().override.order).toEqual(['tip', 'more_info', 'biz_coop', 'join_group', 'follow_account', 'logo'])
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
    expect(stored().override.overrides.join_group.fields).toBeDefined()
    site.sessionActivated({ input: { payload: '第二篇', kind: 'text' } })
    expect(stored().override.overrides.join_group.fields).toBeUndefined()
  })

  it('系列名片只换本篇的图片，同篇重排保留，下一篇从规则默认开始', () => {
    const card = { html_lines: ['<p><img src="{{asset#ftss_bd_default}}"></p>'] }
    const modules = {
      fbif_footer: {
        enabled: true, segment_order: ['bd_card', 'logo'], segments: { bd_card: card, logo: FOOTER_LIB.segments.logo },
        presets: [{ id: 'series', segments: { bd_card: 1, logo: 1 } }],
      },
      asset_library: { assets: [
        { id: 'ftss_bd_default', url: '/assets/default.png' },
        { id: 'ftss_bd_other', url: '/assets/other.png' },
        { id: 'other_image', url: '/assets/logo.png' },
      ] },
    }
    const site = editor({ pack: () => ({ ...pack, id: 'ft-series' }), activeConfig: () => ({ config: { modules } }) })
    const session = { input: { kind: 'docx', payload: '第一篇' } }
    const rendered = () => site.engineConfig({ flat: {}, behavior: {}, prev: {} }).modules.fbif_footer.segments
    site.sessionActivated(session)
    const choices = site.view().footer!.segments.find(row => row.key === 'bd_card')!.bdCard!
    expect(choices.options.map(option => option.id)).toEqual(['ftss_bd_default', 'ftss_bd_other'])
    expect(choices.thumb).toBe('/assets/default.png')
    site.setBdCard('{{asset#ftss_bd_other}}')
    site.sessionActivated(session)
    expect(rendered()).toEqual({ bd_card: { html_lines: ['<p><img src="{{asset#ftss_bd_other}}"></p>'] }, logo: modules.fbif_footer.segments.logo })
    expect(site.view().footer!.segments.find(row => row.key === 'bd_card')!.bdCard?.thumb).toBe('/assets/other.png')
    site.inputStarted({ source: 'file' })
    expect(rendered().bd_card).toEqual(card)
    site.setBdCard('{{asset#ftss_bd_other}}')
    site.sessionActivated({ input: { kind: 'docx', payload: '第二篇' } })
    expect(rendered().bd_card).toEqual(card)
  })

  it('原创、转载切换交给引擎重排', () => {
    const site = editor()
    site.setStrategy('repost')
    expect(repost).toHaveBeenCalledWith(true)
    expect(site.view().strategy).toBe('repost')
    site.setStrategy('repost')
    expect(repost).toHaveBeenCalledTimes(1)
  })
})
