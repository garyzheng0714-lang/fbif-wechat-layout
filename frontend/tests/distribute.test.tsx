import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DistributePage } from '../src/distribute/DistributePage'
import { charCount, counterState, coverChoices, coverReady, outcomeText, stillWorking, typedText } from '../src/distribute/rules'
import type { DistributeView, Platform } from '../src/distribute/types'

// 页面只经 lib/api 调接口；把登录那层换成假的 fetch，接口路径、方法、请求体照实记下来。
const calls: { url: string; method: string; body: unknown }[] = []
let respond: (url: string, method: string, body: unknown) => Promise<{ status: number; body?: unknown }>

vi.mock('../src/lib/auth', () => ({
  authFetch: async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    const method = init.method ?? 'GET'
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url, method, body })
    const result = await respond(url, method, body)
    const text = result.body === undefined ? '' : typeof result.body === 'string' ? result.body : JSON.stringify(result.body)
    return { ok: result.status >= 200 && result.status < 300, status: result.status, text: async () => text } as Response
  },
}))

const DRAFT_URL = '/api/publish/jobs/196/external-distribution/draft?t=sig'
const COVER_URL = '/api/publish/jobs/196/external-distribution/cover?t=sig'
const LONG_TITLE = '这家老字号把茶做成零食，166年老店只开6家，年营收1.4亿，凭什么让年轻人排队'

function platform(overrides: Partial<Platform> = {}): Platform {
  return {
    account: 'rec_toutiao',
    name: '头条号',
    status: '待修改',
    tone: 'orange',
    action: '同步至头条号',
    editable: true,
    needs_fix: true,
    auto: true,
    title: LONG_TITLE,
    title_min: 5,
    title_max: 30,
    title_half_width: true,
    title_issue: true,
    summary: '',
    summary_max: 0,
    summary_issue: false,
    cover: { url: 'https://img.example/small.jpg', width: 300, height: 200 },
    cover_chosen: true,
    cover_issue: '封面太小',
    cover_min_width: 452,
    cover_min_height: 352,
    candidates: [{ url: 'https://img.example/big.jpg', width: 1080, height: 720 }],
    ...overrides,
  }
}

function view(platforms: Platform[], job: Partial<DistributeView['job']> = {}): DistributeView {
  return { job: { id: 196, title: LONG_TITLE, site_url: 'https://www.foodtalks.cn/news/1', ...job }, platforms }
}

function serve(current: DistributeView) {
  respond = async () => ({ status: 200, body: current })
}

function show(search = '?job=196&t=sig') {
  return render(<DistributePage search={search} />)
}

const section = (name: string) => screen.getByRole('heading', { name }).closest('[data-account]') as HTMLElement

beforeEach(() => {
  calls.length = 0
  respond = async () => ({ status: 200, body: view([]) })
})

describe('读取', () => {
  it('链接没带文章编号：不调接口，叫人回审核卡重开', () => {
    show('?t=sig')
    expect(screen.getByText('链接不完整')).toBeTruthy()
    expect(screen.getByText('请从审核卡里重新打开')).toBeTruthy()
    expect(calls).toHaveLength(0)
  })

  it('读取中显示加载', () => {
    respond = () => new Promise(() => {})
    show()
    expect(screen.getByText('正在读取…')).toBeTruthy()
    expect(calls[0]).toMatchObject({ url: DRAFT_URL, method: 'GET' })
  })

  it('签名不对（403）：叫人从审核卡的链接打开，不给重试', async () => {
    respond = async () => ({ status: 403, body: { error: 'forbidden' } })
    show()
    expect(await screen.findByText('请从审核卡里的链接打开')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重新读取' })).toBeNull()
  })

  it('文章不存在（404）', async () => {
    respond = async () => ({ status: 404, body: { error: 'not found' } })
    show()
    expect(await screen.findByText('文章不存在')).toBeTruthy()
  })

  it('稿子本身不能外发：照服务端的话说，不给重试', async () => {
    respond = async () => ({ status: 409, body: { error: '创新周报不外发' } })
    show()
    expect(await screen.findByText('创新周报不外发')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '重新读取' })).toBeNull()
  })

  it('连不上服务（断网、网关 502）：说连不上，点重新读取能接着打开', async () => {
    respond = async () => ({ status: 502, body: '<html>Bad Gateway</html>' })
    show()
    expect(await screen.findByText('连不上服务')).toBeTruthy()
    serve(view([platform()]))
    await userEvent.click(screen.getByRole('button', { name: '重新读取' }))
    expect(await screen.findByRole('heading', { name: '头条号' })).toBeTruthy()
  })

  it('没有配置分发平台：空状态', async () => {
    serve(view([], { id: 198, title: '没有配平台的稿' }))
    show('?job=198&t=sig')
    expect(await screen.findByText('没有配置分发平台')).toBeTruthy()
    expect(screen.getByText('#198 没有配平台的稿')).toBeTruthy()
  })
})

describe('只看不改的平台', () => {
  it('发出去的给文章链接，平台上的标题和文章不同就列出来', async () => {
    serve(
      view([
        platform({ account: 'rec_bjh', name: '百家号', status: '已发布', tone: 'green', editable: false, needs_fix: false, title: '老字号把茶做成零食', url: 'https://baijiahao.baidu.com/s?id=1' }),
        platform({ account: 'rec_tt', name: '头条号', status: '已发布', tone: 'green', editable: false, needs_fix: false, title: LONG_TITLE, manage_url: 'https://mp.toutiao.com/articles' }),
        platform({ account: 'rec_zh', name: '知乎', status: '未发布', tone: 'orange', editable: false, needs_fix: false, reason: '草稿读回对不上', draft_url: 'https://zhuanlan.zhihu.com/drafts' }),
      ]),
    )
    show()
    const bjh = within(await waitFor(() => section('百家号')))
    expect(bjh.getByText('已发布')).toBeTruthy()
    expect(bjh.getByText('老字号把茶做成零食')).toBeTruthy()
    expect(bjh.getByRole('link', { name: /查看文章/ }).getAttribute('href')).toBe('https://baijiahao.baidu.com/s?id=1')

    const tt = within(section('头条号'))
    expect(tt.queryByText(LONG_TITLE)).toBeNull()
    expect(tt.getByRole('link', { name: /去头条号后台查看/ }).getAttribute('href')).toBe('https://mp.toutiao.com/articles')

    const zh = within(section('知乎'))
    expect(zh.getByText('草稿读回对不上')).toBeTruthy()
    expect(zh.getByRole('link', { name: /去知乎草稿箱查看/ }).getAttribute('href')).toBe('https://zhuanlan.zhihu.com/drafts')
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})

describe('改稿', () => {
  it('头条号的真实标题刚好 30 字能用，多写一个汉字就超限', async () => {
    const headline = 'Whole Foods Market发布2027年8大食品趋势！苦味升级、豆类热潮…'
    serve(view([platform({ title: headline, title_min: 15, title_issue: false })]))
    show()
    const title = await screen.findByRole('textbox', { name: '标题' })
    expect(title.getAttribute('aria-invalid')).not.toBe('true')
    expect(screen.getByText('30 / 30')).toBeTruthy()
    fireEvent.change(title, { target: { value: headline + '好' } })
    expect(title.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('超出 1 字，31 / 30')).toBeTruthy()
  })

  it('标题超长标红、给建议，点用这个换上', async () => {
    serve(view([platform({ title_suggested: '老字号把茶做成零食，年营收1.4亿' })]))
    show()
    const title = (await screen.findByRole('textbox', { name: '标题' })) as HTMLTextAreaElement
    expect(title.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByText('超出 6 字，36 / 30')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '用这个' }))
    expect(title.value).toBe('老字号把茶做成零食，年营收1.4亿')
    expect(screen.getByText('15 / 30')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '用这个' })).toBeNull()
  })

  it('标题不合要求时点保存：不弹确认、不提交，停在标题框', async () => {
    serve(view([platform()]))
    show()
    const title = await screen.findByRole('textbox', { name: '标题' })
    await userEvent.click(screen.getByRole('button', { name: '保存并同步至头条号' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(document.activeElement).toBe(title)
    expect(calls.filter(call => call.method === 'PUT')).toHaveLength(0)
  })

  it('封面太小时提示，选一张大图后提示消失', async () => {
    serve(view([platform()]))
    show()
    expect(await screen.findByText('现在的封面太小，选一张大图或上传')).toBeTruthy()
    expect((screen.getByRole('radio', { name: /300×200/ }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.click(screen.getByRole('radio', { name: /1080×720/ }))
    expect(screen.queryByText('现在的封面太小，选一张大图或上传')).toBeNull()
  })

  it('确认后按 PUT 提交改好的标题和选的封面，提交完照新状态显示', async () => {
    const before = platform({ title_suggested: '老字号把茶做成零食，年营收1.4亿' })
    serve(view([before]))
    show()
    await userEvent.click(await screen.findByRole('button', { name: '用这个' }))
    await userEvent.click(screen.getByRole('radio', { name: /1080×720/ }))
    const after = platform({ status: '同步中', tone: 'blue', editable: false, needs_fix: false, title: '老字号把茶做成零食，年营收1.4亿' })
    respond = async (_url, method) => ({ status: 200, body: view([method === 'PUT' ? after : before]) })

    await userEvent.click(screen.getByRole('button', { name: '保存并同步至头条号' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('确认同步至头条号？')).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: '同步' }))

    await waitFor(() => expect(calls.some(call => call.method === 'PUT')).toBe(true))
    const put = calls.find(call => call.method === 'PUT')!
    expect(put.url).toBe(DRAFT_URL)
    expect(put.body).toEqual({ account: 'rec_toutiao', title: '老字号把茶做成零食，年营收1.4亿', cover_url: 'https://img.example/big.jpg' })
    expect(await screen.findByText('同步中')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '标题' })).toBeNull()
    expect(await screen.findByText('已保存，同步中')).toBeTruthy()
  })

  it('收摘要的平台一起交摘要；保存出错把服务端的原因显示在按钮上面', async () => {
    serve(view([platform({ title: '老字号把茶做成零食', title_issue: false, summary: '祇园辻利把茶做成零食。', summary_max: 40, cover_issue: undefined, cover: { url: 'https://img.example/big.jpg', width: 1080, height: 720 } })]))
    show()
    await screen.findByRole('textbox', { name: '摘要' })
    respond = async (_url, method) => (method === 'PUT' ? { status: 409, body: { error: '这篇正在同步，等它出结果再改' } } : { status: 200, body: view([]) })
    await userEvent.click(screen.getByRole('button', { name: '保存并同步至头条号' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '同步' }))
    expect(await screen.findByText('这篇正在同步，等它出结果再改')).toBeTruthy()
    expect(calls.find(call => call.method === 'PUT')!.body).toEqual({ account: 'rec_toutiao', title: '老字号把茶做成零食', summary: '祇园辻利把茶做成零食。' })
  })

  it('保存时连不上服务：说没有保存', async () => {
    serve(view([platform({ title: '老字号把茶做成零食', title_issue: false, cover_issue: undefined })]))
    show()
    await screen.findByRole('textbox', { name: '标题' })
    respond = async () => {
      throw new TypeError('Failed to fetch')
    }
    await userEvent.click(screen.getByRole('button', { name: '保存并同步至头条号' }))
    await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '同步' }))
    expect(await screen.findByText('连不上服务，没有保存，请稍后再试')).toBeTruthy()
  })
})

describe('上传封面', () => {
  const fileInput = () => document.querySelector('[data-account] input[type="file"]') as HTMLInputElement

  it('不是 JPG、PNG：当场说，不上传', async () => {
    serve(view([platform()]))
    show()
    await screen.findByRole('textbox', { name: '标题' })
    fireEvent.change(fileInput(), { target: { files: [new File(['GIF89a'], 'a.gif', { type: 'image/gif' })] } })
    expect(await screen.findByText('只支持 JPG、PNG 图片')).toBeTruthy()
    expect(calls.filter(call => call.method === 'POST')).toHaveLength(0)
  })

  it('传 PNG：POST 到封面接口，带上账号、图和已改好的标题', async () => {
    const before = platform()
    serve(view([before]))
    show()
    const title = await screen.findByRole('textbox', { name: '标题' })
    await userEvent.clear(title)
    await userEvent.type(title, '老字号把茶做成零食')
    const uploaded = { url: 'https://img.example/up.png', width: 1200, height: 800, uploaded: true }
    respond = async (_url, method) => ({
      status: 200,
      body: view([method === 'POST' ? { ...before, status: '排队中', tone: 'blue', editable: false, needs_fix: false, title: '老字号把茶做成零食', cover: uploaded } : before]),
    })
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'cover.png', { type: 'image/png' })
    fireEvent.change(fileInput(), { target: { files: [file] } })

    await waitFor(() => expect(calls.some(call => call.method === 'POST')).toBe(true))
    const post = calls.find(call => call.method === 'POST')!
    expect(post.url).toBe(COVER_URL)
    const form = post.body as FormData
    expect(form.get('account')).toBe('rec_toutiao')
    expect(form.get('title')).toBe('老字号把茶做成零食')
    expect((form.get('file') as File).name).toBe('cover.png')
    expect(await screen.findByText('封面已换上，排队中')).toBeTruthy()
  })

  it('整页粘贴图片：传给正在改的那个平台', async () => {
    serve(view([platform(), platform({ account: 'rec_zh', name: '知乎', action: '重新同步至知乎' })]))
    show()
    await screen.findByRole('heading', { name: '知乎' })
    act(() => within(section('知乎')).getByRole('textbox', { name: '标题' }).focus())
    const file = new File(['x'], 'shot.png', { type: 'image/png' })
    fireEvent.paste(document.activeElement!, { clipboardData: { files: [file] } })
    await waitFor(() => expect(calls.some(call => call.method === 'POST')).toBe(true))
    expect((calls.find(call => call.method === 'POST')!.body as FormData).get('account')).toBe('rec_zh')
  })

  it('服务端拒收（图太小）：原因显示在封面那里', async () => {
    serve(view([platform()]))
    show()
    await screen.findByRole('textbox', { name: '标题' })
    respond = async () => ({ status: 400, body: { error: '这张图 300×200，头条号封面至少 452×352' } })
    fireEvent.change(fileInput(), { target: { files: [new File(['x'], 'small.png', { type: 'image/png' })] } })
    expect(await screen.findByText('这张图 300×200，头条号封面至少 452×352')).toBeTruthy()
  })
})

it('还在发布中就隔 4 秒再取一次，出结果后不再取', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const busy = platform({ account: 'rec_tx', name: '腾讯号', status: '发布中', tone: 'blue', editable: false, needs_fix: false })
  const done = { ...busy, status: '已发布', tone: 'green', url: 'https://new.qq.com/1' }
  let gets = 0
  respond = async () => ({ status: 200, body: view([++gets >= 2 ? done : busy]) })
  show()
  expect(await screen.findByText('发布中')).toBeTruthy()
  const first = gets
  await act(() => vi.advanceTimersByTimeAsync(4000))
  expect(await screen.findByText('已发布')).toBeTruthy()
  expect(gets).toBe(first + 1)
  await act(() => vi.advanceTimersByTimeAsync(12000))
  expect(gets).toBe(first + 1)
})

describe('规则', () => {
  it('字数：空白合并；头条号英文数字两个算一个字', () => {
    expect(charCount('  老字号  把茶 ')).toBe(6)
    expect(charCount('abcd老字号', true)).toBe(5)
    expect(charCount('abcd老字号')).toBe(7)
    expect(counterState('abcdefgh', 3, 0, true)).toMatchObject({ length: 4, invalid: true, text: '超出 1 字' })
    expect(counterState('茶', 30, 5)).toMatchObject({ invalid: true, text: '至少 5 字' })
    expect(counterState('   ', 30)).toMatchObject({ invalid: true, text: '不能为空' })
  })

  it('封面：现在的排第一、同一张只列一次；太小的不算能交', () => {
    const p = platform({ candidates: [{ url: 'https://img.example/small.jpg' }, { url: 'https://img.example/big.jpg', width: 1080, height: 720 }] })
    expect(coverChoices(p).map(image => [image.url, Boolean(image.current)])).toEqual([
      ['https://img.example/small.jpg', true],
      ['https://img.example/big.jpg', false],
    ])
    expect(coverReady(p, 'https://img.example/small.jpg')).toBe(false)
    expect(coverReady(p, 'https://img.example/big.jpg')).toBe(true)
  })

  it('随图一起交的只是改过且合要求的字', () => {
    const p = platform({ summary_max: 40, summary: '旧摘要' })
    expect(typedText(p, { title: '老字号把茶做成零食', summary: '旧摘要' })).toEqual({ title: '老字号把茶做成零食' })
    expect(typedText(p, { title: '茶' })).toEqual({})
  })

  it('哪些状态要接着取、保存后怎么说', () => {
    expect(stillWorking([platform({ status: '平台审核中' })])).toBe(true)
    expect(stillWorking([platform({ status: '已发布' })])).toBe(false)
    expect(outcomeText('已保存', platform({ reason: '标题太长' }))).toBe('已保存，还要改：标题太长')
    expect(outcomeText('已保存', platform({ needs_fix: false }))).toBe('已保存，正在排队同步')
    expect(outcomeText('已保存', platform({ needs_fix: false, editable: false, status: '同步中' }))).toBe('已保存，同步中')
  })
})
