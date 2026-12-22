import { afterEach, describe, expect, it } from 'vitest'
import {
  clearChannelHandoff,
  extractBlocksFromSiteContent,
  setChannelHandoff,
  takeChannelHandoff,
  type ArticleChannelHandoff,
} from '../src/editor/channel-handoff'

function sampleHandoff(overrides: Partial<ArticleChannelHandoff> = {}): ArticleChannelHandoff {
  return {
    kind: 'article',
    targetChannel: 'mp',
    targetAccountId: 'fbif',
    input: { kind: 'blocks', payload: { title: '测试稿', blocks: [{ k: 'txt', runs: [{ type: 'txt', text: '正文' }] }] } },
    ensureArticle: true,
    ...overrides,
  }
}

afterEach(() => {
  clearChannelHandoff()
})

describe('跨渠道内存交接', () => {
  it('命中目标渠道和账号时一次性取出，二次读取返回 null', () => {
    setChannelHandoff(sampleHandoff())
    const first = takeChannelHandoff('mp', 'fbif')
    expect(first?.kind).toBe('article')
    if (first?.kind === 'article') expect(first.input.payload.title).toBe('测试稿')
    expect(takeChannelHandoff('mp', 'fbif')).toBeNull()
  })

  it('空态交接命中目标渠道时返回 kind=empty，阻止目标页复活旧草稿', () => {
    setChannelHandoff({ kind: 'empty', targetChannel: 'ft', targetAccountId: 'ft-default' })
    expect(takeChannelHandoff('ft', 'ft-default')).toEqual({ kind: 'empty', targetChannel: 'ft', targetAccountId: 'ft-default' })
    expect(takeChannelHandoff('ft', 'ft-default')).toBeNull()
  })

  it('渠道或账号对不上时作废旧交接并返回 null，防止串稿', () => {
    setChannelHandoff(sampleHandoff({ targetChannel: 'mp', targetAccountId: 'fbif' }))
    expect(takeChannelHandoff('ft', 'ft-default')).toBeNull()
    expect(takeChannelHandoff('mp', 'fbif')).toBeNull()

    setChannelHandoff(sampleHandoff({ targetChannel: 'mp', targetAccountId: 'fbif' }))
    expect(takeChannelHandoff('mp', 'wowfood')).toBeNull()
    expect(takeChannelHandoff('mp', 'fbif')).toBeNull()
  })
})

describe('FoodTalks 预览 DOM 回提中立块', () => {
  it('跳过开头自动生成的斜体来源段、在页脚边界停止，保留标题/图片图注/列表/表格/上下标和加粗链接，剥掉原文字色', () => {
    const root = document.createElement('div')
    root.innerHTML = `
      <p><em>本文为消费者报道原创，转载请联系出处。</em></p>
      <p><br></p>
      <h2>一、产品变化</h2>
      <p>近日，<span style="color:#ff0000"><strong>山姆</strong></span>推出新品，活菌含量 10<sup>7</sup>CFU/g，参考 <a href="https://example.com/a">报告</a> 与 CO<sub>2</sub>。</p>
      <p>&nbsp;</p>
      <figure class="image">
        <img src="https://cdn.example.com/a.jpg" width="600" />
        <figcaption>新款麻薯 图源：山姆APP</figcaption>
      </figure>
      <ul>
        <li>重量减少 5%</li>
        <li>售价上涨 2.9%</li>
      </ul>
      <table>
        <thead><tr><th>项目</th><th>变化</th></tr></thead>
        <tbody><tr><td>单价</td><td>+2.9%</td></tr></tbody>
      </table>
      <blockquote><p>引用说明</p></blockquote>
      <!--fbif-preview-footer-->
      <p>提示：</p>
      <div data-block-id="qr"><p>扫码关注</p><img src="https://static.foodtalks.cn/qr.png" /></div>
    `

    const blocks = extractBlocksFromSiteContent(root)
    expect(blocks).toEqual([
      { k: 'h', level: 2, text: '一、产品变化' },
      {
        k: 'txt',
        runs: [
          { type: 'txt', text: '近日，' },
          { type: 'txt', text: '山姆', bold: true },
          { type: 'txt', text: '推出新品，活菌含量 10' },
          { type: 'txt', text: '7', sup: true },
          { type: 'txt', text: 'CFU/g，参考 ' },
          { type: 'link', text: '报告', href: 'https://example.com/a' },
          { type: 'txt', text: ' 与 CO' },
          { type: 'txt', text: '2', sub: true },
          { type: 'txt', text: '。' },
        ],
      },
      { k: 'img', src: 'https://cdn.example.com/a.jpg', dataW: '600', blankBefore: true },
      { k: 'cap', text: '新款麻薯 图源：山姆APP' },
      { k: 'li', ordered: false, runs: [{ type: 'txt', text: '重量减少 5%' }] },
      { k: 'li', ordered: false, runs: [{ type: 'txt', text: '售价上涨 2.9%' }] },
      {
        k: 'table',
        rows: [
          [
            { runs: [{ type: 'txt', text: '项目' }], header: true },
            { runs: [{ type: 'txt', text: '变化' }], header: true },
          ],
          [
            { runs: [{ type: 'txt', text: '单价' }], header: false },
            { runs: [{ type: 'txt', text: '+2.9%' }], header: false },
          ],
        ],
      },
      { k: 'bq', runs: [{ type: 'txt', text: '引用说明' }] },
    ])
    // 绝不把页脚和开头斜体来源带进中立块
    expect(JSON.stringify(blocks)).not.toContain('消费者报道原创')
    expect(JSON.stringify(blocks)).not.toContain('扫码关注')
    expect(JSON.stringify(blocks)).not.toContain('#ff0000')
  })

  it('遇到无注释标记的「提示：」段时也能准确停在页脚之前', () => {
    const root = document.createElement('div')
    root.innerHTML = `<p>正文第一段</p><p>提示：</p><p>本文为转载文章</p>`
    const blocks = extractBlocksFromSiteContent(root)
    expect(blocks).toEqual([{ k: 'txt', runs: [{ type: 'txt', text: '正文第一段' }] }])
  })
})
