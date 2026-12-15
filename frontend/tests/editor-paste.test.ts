// 「粘贴即排版」（红线 32，2026-08-06 用户裁定）：链接和正文一视同仁，没有「导入排版」按钮。
// 编辑器粘贴时依次：clipboardImport 读剪贴板 → valueAfterPaste 算粘完的全文 → linksAfterPaste 算框里的链接 →
// 内核 submitImportValue 提交（editor/controller.ts paste）。这里照同一个顺序拼一个导入框，内核用仓库里的真模块。
import { beforeAll, describe, expect, it } from 'vitest'
import type { EditorKernel, ImportLink } from '../src/editor/kernel'
import { clipboardImport, linksAfterPaste, pasteTargetsForChannel, valueAfterPaste } from '../src/editor/paste'
import { foodTalksFetchErrorMessage } from '../src/editor/site'
import { kernelFromPublic } from './admin-harness'

let k: EditorKernel

beforeAll(async () => {
  const mods = await Promise.all(['clipboard-links.js', 'editor-shell.js'].map(path => kernelFromPublic<object>(path)))
  k = Object.assign({}, ...mods) as EditorKernel
})

function clipboard({ text, html = '' }: { text: string; html?: string }) {
  return { getData: (type: string) => (type === 'text/html' ? html : text) }
}

function importBox(initialValue = '') {
  const calls = { fetched: [] as string[], imported: [] as string[], importOpts: [] as { links: ImportLink[] }[], tried: [] as string[] }
  const box = { value: initialValue, links: [] as ImportLink[], calls }
  const deps = {
    fetchArticle: (url: string) => calls.fetched.push(url),
    importText: (text: string, opts: { links: ImportLink[] }) => {
      calls.imported.push(text)
      calls.importOpts.push(opts)
    },
    tryImportValue: (value: string) => {
      if (!/feishu\.cn\/(docx|wiki)\//.test(value)) return false
      calls.tried.push(value)
      return true
    },
  }
  const paste = (data: ReturnType<typeof clipboard>, { start = box.value.length, end = box.value.length } = {}) => {
    const pasted = clipboardImport(k, data)
    if (!pasted.text) return false
    box.value = valueAfterPaste(box.value, start, end, pasted.text)
    box.links = linksAfterPaste(box.value, pasted.text, box.links, pasted.links)
    return k.submitImportValue(box.value, { ...deps, links: box.links })
  }
  const clear = () => {
    box.value = ''
    box.links = []
  }
  const submit = () => k.submitImportValue(box.value, { ...deps, links: box.links })
  return Object.assign(box, { paste, clear, submit })
}

describe('粘贴即排版', () => {
  it('单条链接去抓、飞书文档链接走飞书导入、正文直接排，都不用点按钮', () => {
    const link = importBox()
    expect(link.paste(clipboard({ text: 'https://mp.weixin.qq.com/s/abcdef' }))).toBe(true)
    expect(link.calls.fetched).toEqual(['https://mp.weixin.qq.com/s/abcdef'])
    expect(link.calls.imported).toEqual([])

    const feishu = importBox()
    expect(feishu.paste(clipboard({ text: 'https://xxx.feishu.cn/docx/AbCdEf123' }))).toBe(true)
    expect(feishu.calls.tried).toEqual(['https://xxx.feishu.cn/docx/AbCdEf123'])
    expect(feishu.calls.fetched).toEqual([])

    const text = importBox()
    expect(text.paste(clipboard({ text: '这是一段粘进来的正文。\n第二段。' }))).toBe(true)
    expect(text.calls.imported).toEqual(['这是一段粘进来的正文。\n第二段。'])
    expect(text.value, '框里回填粘进来的字').toBe('这是一段粘进来的正文。\n第二段。')
    expect(text.calls.fetched).toEqual([])
  })

  it('输入框粘贴时框里还是粘贴前的字：按选区拼出粘完的全文提交', () => {
    expect(valueAfterPaste('', 0, 0, '先回答第一个问题：它是怎样做出不同等级的抹茶？')).toBe('先回答第一个问题：它是怎样做出不同等级的抹茶？')
    expect(valueAfterPaste('开头写了几句', 6, 6, '\n又粘进来一段。')).toBe('开头写了几句\n又粘进来一段。')
    expect(valueAfterPaste('开头旧字结尾', 2, 4, '新字'), '选中的字被替换').toBe('开头新字结尾')
    expect(valueAfterPaste('开头', undefined, undefined, '接上'), '拿不到选区就接在后面').toBe('开头接上')
    expect(valueAfterPaste('开头', 99, 120, '接上'), '选区越界按末尾算').toBe('开头接上')

    const box = importBox('开头写了几句')
    box.paste(clipboard({ text: '\n又粘进来一段。' }))
    expect(box.calls.imported, '追加粘贴按框里的最终全文重排').toEqual(['开头写了几句\n又粘进来一段。'])
  })

  it('只把 @ 开头留给飞书文档搜索：粘贴和 Cmd+Enter 都不提交', () => {
    const mention = importBox()
    expect(mention.paste(clipboard({ text: '@https://mp.weixin.qq.com/s/abcdef' }))).toBe(false)
    expect(mention.calls.fetched).toEqual([])
    expect(mention.calls.imported).toEqual([])

    const typed = importBox('@新品趋势')
    expect(typed.submit()).toBe(false)
    expect(typed.calls.imported).toEqual([])
    expect(importBox('   ').submit(), '空框不提交').toBe(false)
  })

  it('选中复制网页列表：纯文字里没有的圆点、序号从 text/html 的 <li> 补回框里，已带记号的不重复补', () => {
    const box = importBox()
    box.paste(
      clipboard({
        text: '示例：\n\nAnthropic 官网\n• Claude 文档\n\n步骤\n打开\n粘贴',
        html:
          '<meta charset="utf-8"><p>示例：</p><ul><li><a href="https://www.anthropic.com">Anthropic 官网</a></li>' +
          '<li><p>Claude&nbsp;文档</p></li></ul><p>步骤</p><ol start="3"><li>打开<ul><li>二级</li></ul></li><li>粘贴</li></ol>',
      }),
      { start: 0, end: 0 },
    )
    expect(box.value).toBe('示例：\n\n• Anthropic 官网\n• Claude 文档\n\n步骤\n3. 打开\n4. 粘贴')
    expect(box.calls.imported).toEqual([box.value])
  })

  it('输入框粘贴带链接的正文：链接随正文交给排版；追加粘贴接上，清空后不再带旧链接', () => {
    const box = importBox()
    box.paste(clipboard({ text: '欢迎报名观展！', html: '<p>欢迎<a href="https://mp.weixin.qq.com/s/a">报名观展</a>！</p>' }), { start: 0, end: 0 })
    box.paste(clipboard({ text: '\n看官网。', html: '<p>看<a href="https://www.foodtalks.cn/">官网</a>。</p>' }))
    box.clear()
    box.paste(clipboard({ text: '没有链接。' }), { start: 0, end: 0 })

    expect(box.calls.importOpts.map(opts => opts.links)).toEqual([
      [{ text: '报名观展', href: 'https://mp.weixin.qq.com/s/a' }],
      [
        { text: '报名观展', href: 'https://mp.weixin.qq.com/s/a' },
        { text: '官网', href: 'https://www.foodtalks.cn/' },
      ],
      [],
    ])
    // 整框换成新粘的一段：旧链接不跟着。
    const replaced = importBox()
    replaced.paste(clipboard({ text: '旧的。', html: '<p><a href="https://a.test/">旧的</a>。</p>' }))
    replaced.paste(clipboard({ text: '新的。' }), { start: 0, end: replaced.value.length })
    expect(replaced.calls.importOpts.at(-1)?.links).toEqual([])
  })

  it('剪贴板里没有字：不提交', () => {
    expect(clipboardImport(k, null)).toEqual({ text: '', links: [] })
    expect(importBox().paste(clipboard({ text: '' }))).toBe(false)
  })
})

describe('复制好以后去哪个后台粘', () => {
  it('本渠道的后台在前，另一个也给到', () => {
    expect(pasteTargetsForChannel('mp').map(t => t.label)).toEqual(['公众号后台', '管理后台'])
    expect(pasteTargetsForChannel('ft').map(t => t.label)).toEqual(['管理后台', '公众号后台'])
  })
})

describe('FoodTalks 链接抓不到', () => {
  it('内部细节不上界面', () => {
    expect(foodTalksFetchErrorMessage(new Error('exec /usr/bin/tool: PATH not found'))).toBe('文章抓取失败，请稍后重试')
    expect(foodTalksFetchErrorMessage(new Error('文章内容为空'))).toBe('文章内容为空')
  })
})
