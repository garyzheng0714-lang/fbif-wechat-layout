import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CopyActions } from '../src/editor/CopyActions'
import { ImportPanel } from '../src/editor/ImportPanel'
import { MobileArticleBanners, MobileDrawers, MobileHeader, MobileThumbBar } from '../src/editor/MobileChrome'
import { MoreArticles } from '../src/editor/MoreArticles'
import type { EditorController, EditorState } from '../src/editor/controller'
import type { MpEditor } from '../src/editor/mp'
import type { SitePublishController } from '../src/editor/site-publish'

const copy = { tone: 'idle', label: '复制全文' }
const chrome = (view = 'article') => ({ view, copy, copying: false, retry: { visible: false, busy: false }, formats: ['.docx'], progress: { visible: false }, input: { text: '', links: [] } })
const stateWith = (patch: Record<string, unknown>) =>
  ({ chrome: chrome(), rule: { state: 'resolved', message: '' }, pasteTargets: [], accounts: [], feishu: { capable: true }, ...patch }) as unknown as EditorState
const ctl = { copy: vi.fn(), wechatIconPath: () => '', mp: () => null } as unknown as EditorController

// 回归：新界面规则没取回时复制键照样能点（rule-readiness.js 写的是先锁住）。服务端没确认的规则不许出成品。
describe('复制键跟着规则就绪锁住', () => {
  it.each(['unresolved', 'loading', 'stale-cache', 'failed'])('规则%s时复制键禁用', ruleState => {
    render(<CopyActions ctl={ctl} state={stateWith({ rule: { state: ruleState, message: '' } })} channel="ft" />)
    expect((screen.getByRole('button', { name: /复制正文/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.queryByRole('button', { name: '更多复制方式' })).toBeNull()
  })

  it('规则经服务端确认、稿已排好才能复制', () => {
    render(<CopyActions ctl={ctl} state={stateWith({})} channel="mp" />)
    expect((screen.getByRole('button', { name: /复制全文/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('FoodTalks 无发稿权限只留单颗复制正文主按钮，迟到的成功状态不能解开规则锁', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<CopyActions ctl={ctl} state={stateWith({})} channel="ft" />)
    const btn = screen.getByRole('button', { name: /复制正文/ })
    expect(screen.queryByRole('button', { name: '更多复制方式' })).toBeNull()
    await user.click(btn)
    expect(ctl.copy).toHaveBeenCalledOnce()

    const locked = stateWith({
      rule: { state: 'loading', message: '' },
      chrome: { ...chrome(), copy: { tone: 'success', label: '已复制' } },
    })
    rerender(<CopyActions ctl={ctl} state={locked} channel="ft" />)
    expect((screen.getByRole('button', { name: /已复制正文/ }) as HTMLButtonElement).disabled).toBe(true)
  })
})

// 回归：粘贴链接后在抓原文的几秒里导入卡没任何动静，像没反应（旧版显示「正在提取」）。
it('链接在抓原文时导入卡里转圈说正在提取', () => {
  const { rerender } = render(<ImportPanel ctl={ctl} state={stateWith({ urlBusy: true })} channel="mp" />)
  expect(screen.getByText('正在提取原文')).toBeTruthy()
  rerender(<ImportPanel ctl={ctl} state={stateWith({ urlBusy: false })} channel="mp" />)
  expect(screen.queryByText('正在提取原文')).toBeNull()
})

// 回归：图片上传失败只是一行小灰字，容易漏看就去复制（真用检查 2026-12-10）。
it('图片上传失败时左栏出红色提示，平常的进度说明还是一行灰字', () => {
  const failed = stateWith({ chrome: { ...chrome(), status: '4张图片上传失败', retry: { visible: true, busy: false } } })
  const { rerender } = render(<ImportPanel ctl={ctl} state={failed} channel="mp" />)
  expect(screen.getByRole('alert').textContent).toContain('4张图片上传失败')
  // 只说坏了不说怎么办，人会愣住（真用检查 2026-12-10 第二轮）
  expect(screen.getByRole('alert').textContent).toContain('重试上传')
  // 图没传上去时复制被挡，说的是同一件事：只出一条红框，报错当标题，传图失败和去处写在下面（真用检查 2026-12-10）
  const blocked = { ...failed.chrome!, error: '仍有微信图床图片未转存，请先重试上传。' }
  rerender(<ImportPanel ctl={ctl} state={stateWith({ chrome: blocked })} channel="mp" />)
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  expect(screen.getByRole('alert').textContent).toContain('仍有微信图床图片未转存')
  expect(screen.getByRole('alert').textContent).toContain('4张图片上传失败')
  rerender(<ImportPanel ctl={ctl} state={stateWith({ chrome: { ...chrome(), status: '共 1200 字' } })} channel="mp" />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('共 1200 字')).toBeTruthy()
})

// 回归：新加的更多文章卡里同一句提示写两遍，光标还停在添加键上（真用检查 2026-12-10）。
it('添加更多文章：新卡只在链接框里说一次贴什么，光标直接进新卡的链接框', async () => {
  const user = userEvent.setup()
  const card = (index: number) => ({ key: `c${index}`, index, url: '', status: null, thumb: { kind: 'empty', url: '' }, canCrop: false })
  let cards = [card(0)]
  const listeners = new Set<() => void>()
  const editor = {
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn) },
    view: () => cards,
    add: () => { cards = [...cards, card(cards.length)]; listeners.forEach(fn => fn()) },
    setUrl: vi.fn(), fetchNow: vi.fn(),
  }
  render(<MoreArticles mp={{ moreArticles: () => editor } as unknown as MpEditor} />)
  expect(screen.queryByText('粘贴文章链接自动抓取')).toBeNull()
  expect(document.activeElement?.tagName).not.toBe('INPUT')
  await user.click(screen.getByRole('button', { name: '添加更多文章' }))
  const inputs = screen.getAllByRole('textbox', { name: '粘贴公众号链接自动抓取' })
  expect(inputs).toHaveLength(2)
  expect(document.activeElement).toBe(inputs[1])
})

// 回归：删除卡片的二次确认弹出来，删除两个字的提示还浮在上面，把取消盖住了（真用检查 2026-12-10）。
it('点删除弹出二次确认时，按钮上的提示收起来', async () => {
  const user = userEvent.setup()
  const remove = vi.fn()
  const cards = [{ key: 'c0', index: 0, url: '', status: null, thumb: { kind: 'empty', url: '' }, canCrop: false }]
  const editor = {
    subscribe: () => () => {},
    view: () => cards,
    remove, setUrl: vi.fn(), fetchNow: vi.fn(), add: vi.fn(),
  }
  render(<MoreArticles mp={{ moreArticles: () => editor } as unknown as MpEditor} />)
  const del = screen.getByRole('button', { name: '删除这张卡片' })
  await user.hover(del)
  expect(await screen.findByRole('tooltip')).toBeTruthy()
  await user.unhover(del)
  await waitFor(() => expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull())
  // 真人是移上去就点：提示等 0.1 秒才出，正好赶在二次确认弹出来之后
  await user.click(del)
  expect(await screen.findByRole('alertdialog')).toBeTruthy()
  await new Promise(resolve => setTimeout(resolve, 400))
  expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull()
  await user.click(screen.getByRole('button', { name: '删除' }))
  expect(remove).toHaveBeenCalledWith('c0')
})

it('导入框内收上传文件与飞书云文档，不显示「粘贴后自动排版」提示语', () => {
  const { container } = render(<ImportPanel ctl={ctl} state={stateWith({})} channel="ft" />)
  expect(screen.queryByText('粘贴后自动排版')).toBeNull()
  expect(screen.queryByText('飞书文档需飞书登录')).toBeNull()
  const box = container.querySelector('.ed-composer-box')
  expect(box).toBeTruthy()
  expect(box?.contains(screen.getByRole('textbox', { name: '导入内容' }))).toBe(true)
  expect(box?.contains(screen.getByRole('button', { name: '上传文件' }))).toBe(true)
  expect(box?.contains(screen.getByRole('button', { name: '飞书云文档' }))).toBe(true)
})

describe('手机端方案 3 顶栏与拇指底栏', () => {
  it('空态顶栏展示品牌，有稿态展示「换一篇」并触发回退', async () => {
    const user = userEvent.setup()
    const onSwitch = vi.fn()
    const baseState = stateWith({ account: { id: 'ft-default', accountName: 'FoodTalks' } })
    const { rerender } = render(
      <MobileHeader state={baseState} hasArticle={false} reprintMode={false} onSwitchArticle={onSwitch} onOpenFeedback={vi.fn()} />,
    )
    expect(screen.getByText('FBIF 排版工具')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /换一篇/ })).toBeNull()

    rerender(<MobileHeader state={baseState} hasArticle reprintMode={false} onSwitchArticle={onSwitch} onOpenFeedback={vi.fn()} />)
    expect(screen.getByText('FoodTalks')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /换一篇/ }))
    expect(onSwitch).toHaveBeenCalledOnce()
  })

  it('FoodTalks 有发稿权限时手机拇指底栏带校对角标、设置按钮与向上展开的组合主按钮', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    const publish = {
      enabled: true,
      isReprintMode: false,
      reprint: null,
      reprintLoading: false,
      hasBlockRisk: false,
      precheckLoading: false,
      publishedUrl: '',
      canUnpublish: false,
      checkState: { status: 'done', busy: false, error: '', fixes: [{ wrong: '107', correct: '10⁷', evidence: '107CFU', fixable: true, done: false }], issues: [], notes: [], openCount: 1 },
      checkActions: { retry: vi.fn(), fixAll: vi.fn(), fix: vi.fn(), undo: vi.fn(), show: vi.fn(), setNotesOpen: vi.fn() },
      openPublishConfirm: vi.fn(),
      copyCurrentRich: vi.fn(),
    } as unknown as SitePublishController
    const st = stateWith({ site: { strategy: 'repost', footer: null, meta: { title: 't', author: '', summary: '', tags: [] } } })

    render(<MobileThumbBar ctl={ctl} state={st} channel="ft" publish={publish} activeDrawer={null} onToggleDrawer={onToggle} />)
    expect(screen.getByText('1')).toBeTruthy()
    expect(screen.getByRole('button', { name: '发布到 FoodTalks' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '更多复制方式' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'AI 校对' }))
    expect(onToggle).toHaveBeenCalledWith('check')
    await user.click(screen.getByRole('button', { name: '信息与设置' }))
    expect(onToggle).toHaveBeenCalledWith('panel')
  })

  it('手机有稿态「信息与设置」底部抽屉内提供账号切换下拉，无需清空即可切排版规范', () => {
    const st = stateWith({
      account: { id: 'ft-default', accountName: 'FoodTalks' },
      accounts: [
        { channel: 'mp', label: '公众号', items: [{ id: 'fbif', name: 'FBIF食品饮料创新', avatarUrl: '', active: false }] },
        { channel: 'ft', label: 'FoodTalks', items: [{ id: 'ft-default', name: 'FoodTalks', avatarUrl: 'foodtalks-logo.svg', active: true }] },
      ],
    })
    render(<MobileDrawers openDrawer="panel" onClose={vi.fn()} ctl={ctl} state={st} channel="ft" onOpenFeedback={vi.fn()} />)
    expect(document.querySelector('.ed-m-drawer .ed-account-select')).toBeTruthy()
  })

  it('手机顶部单行上传失败提示条与重试按钮排成同一行（无孤儿底行）', () => {
    const failed = stateWith({ chrome: { ...chrome(), status: '4张图片上传失败', retry: { visible: true, busy: false } } })
    const { container } = render(<MobileArticleBanners ctl={ctl} state={failed} channel="mp" />)
    const notice = container.querySelector('.lark-notice')
    expect(notice?.classList.contains('lark-notice-has-title')).toBe(false)
    expect(notice?.querySelector('.lark-notice__main--no-title')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重试上传' })).toBeTruthy()
  })
})
