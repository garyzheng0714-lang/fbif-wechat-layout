import { createRef, useRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../src/lib/auth', () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}))

import { postPublishRequest } from '../src/editor/publish-progress'
import { SitePublishModals, buildPrecheckWarnings, isPrecheckRiskIncomplete } from '../src/editor/SitePublishModals'
import type { EditorController, EditorState } from '../src/editor/controller'
import type { SiteEditor, SiteMeta } from '../src/editor/site'
import {
  useSitePublish,
  type PublishCompanyOption,
  type PublishTagOption,
  type SitePublishController,
} from '../src/editor/site-publish'
import type { CurrentUser } from '../src/lib/auth'

const sampleMeta: SiteMeta = {
  title: '乳品新品研发提速：从益生菌菌株筛选到风味稳定性突破',
  author: '作者甲',
  summary: '摘要内容',
  tags: ['乳品', '益生菌'],
}

const sampleTagLibrary: PublishTagOption[] = [
  { id: 101, name: '茶饮' },
  { id: 102, name: '包装设计' },
  { id: 103, name: '益生菌' },
  { id: 104, name: '乳品' },
  { id: 105, name: '咖啡' },
  { id: 106, name: '新茶饮' },
  { id: 107, name: '咖啡豆' },
  { id: 108, name: '奶茶' },
  { id: 109, name: '茶叶' },
  { id: 110, name: '无糖饮料' },
  { id: 111, name: '饮料' },
  { id: 112, name: '食品饮料包装设计与创新趋势研究观察' },
]

function makePublish(overrides: Partial<SitePublishController> = {}): SitePublishController {
  return {
    enabled: true,
    noPermissionForJob: false,
    isReprintMode: true,
    reprintJobId: 1,
    reprintLoading: false,
    reprintError: '',
    reprint: null,
    manualPublished: null,
    metaInfo: {
      categories: [
        { key: '52,58', label: '独家专栏 / 有料', primary_id: 52, ids: [52, 58], default_for: 0 },
        { key: '53', label: '食品新闻', primary_id: 53, ids: [53], default_for: 1 },
      ],
      default_original_category: '52,58',
      default_repost_category: '53',
      reject_reasons: [],
      publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', avatar_url: 'https://img.example.com/a.png', has_real_name: true },
      target: 'production',
    },
    coverUrl: 'https://cdn.example.com/cover.jpg',
    candidateImages: ['https://cdn.example.com/cover.jpg', 'https://cdn.example.com/second.jpg'],
    categoryKey: '53',
    sourceName: '测试公众号',
    setCoverUrl: vi.fn(),
    uploadCoverFile: vi.fn(async () => {}),
    coverUploading: false,
    setCategoryKey: vi.fn(),
    setSourceName: vi.fn(),
    publishTags: null,
    lockedPublishTags: [],
    setPublishTags: vi.fn(),
    searchPublishTags: vi.fn(async (q: string) => {
      const needle = q.trim().toLowerCase()
      return needle ? sampleTagLibrary.filter(item => item.name.toLowerCase().includes(needle)) : sampleTagLibrary
    }),
    canInlineEdit: true,
    hasBodyEdited: false,
    hasBlockRisk: false,
    checkState: null,
    checkActions: null,
    recordInlineEdit: vi.fn(),
    undoInlineEdit: vi.fn(() => false),
    canUndo: false,
    proofreadAppliedCount: 0,
    blocksRemovedCount: 0,
    precheckLoading: false,
    confirmOpen: true,
    precheck: {
      can_publish: true,
      blockers: [],
      warnings: ['风险检查未完成，请人工通读后再决定。'],
      risk_level: 'warning',
      article_check: { status: 'done', fixes: [], issues: [], notes: [] },
      resolved_tags: ['乳品', '益生菌'],
      unresolved_proofread: 2,
      publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', avatar_url: 'https://img.example.com/a.png', has_real_name: true },
      category_label: '食品新闻',
    },
    publishing: false,
    openPublishConfirm: vi.fn(),
    closePublishConfirm: vi.fn(),
    confirmPublish: vi.fn(),
    rejectOpen: false,
    rejecting: false,
    openRejectModal: vi.fn(),
    closeRejectModal: vi.fn(),
    confirmReject: vi.fn(),
    unpublishOpen: false,
    unpublishing: false,
    openUnpublishModal: vi.fn(),
    closeUnpublishModal: vi.fn(),
    confirmUnpublish: vi.fn(),
    copyCurrentRich: vi.fn(),
    publishedUrl: '',
    canUnpublish: false,
    reprintStatusNote: '',
    ...overrides,
  }
}

describe('FoodTalks 发布确认弹窗重做回归', () => {
  it('确认框只列预检能发布的标签，匹配结果为空也不带回编辑页的候选词', () => {
    const precheck = makePublish().precheck!
    const publish = makePublish({ precheck: { ...precheck, resolved_tags: [] } })
    render(<SitePublishModals publish={publish} meta={sampleMeta} strategy="repost" mobile />)
    expect(screen.queryByText('乳品')).toBeNull()
    expect(screen.queryByText('益生菌')).toBeNull()
    expect(screen.getByText('0/3')).toBeTruthy()
    expect(screen.getByText(/无标签/)).toBeTruthy()
  })

  it('桌面端使用居中 Modal，手机端使用底部抽屉 Drawer，关键提醒均排在表单之前，无常驻双封面按钮或常驻清空按钮', () => {
    const pub = makePublish()
    const { rerender } = render(<SitePublishModals publish={pub} meta={sampleMeta} strategy="repost" mobile={false} />)

    expect(document.querySelector('.ed-pub-confirm-modal')).toBeTruthy()
    expect(document.querySelector('.ed-pub-confirm-drawer')).toBeNull()
    expect(screen.queryByRole('button', { name: '更换封面' })).toBeNull()
    expect(screen.queryByRole('button', { name: '上传文件' })).toBeNull()
    expect(screen.queryByRole('button', { name: '清空' })).toBeNull()

    const titleEl = screen.getByText(sampleMeta.title)
    const noticeEl = screen.getByText('发布前提醒')
    const proofreadWarn = screen.getByText(/还有 2 处 AI 校对错字提醒未改正/)
    const categoryLabel = screen.getByText('网站分类')
    expect(proofreadWarn).toBeTruthy()
    expect(titleEl.compareDocumentPosition(noticeEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(noticeEl.compareDocumentPosition(categoryLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    rerender(<SitePublishModals publish={pub} meta={sampleMeta} strategy="repost" mobile />)
    expect(document.querySelector('.ed-pub-confirm-drawer')).toBeTruthy()
    expect(document.querySelector('.lark-drawer-bottom')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '更换封面' })).toBeNull()
    expect(screen.queryByRole('button', { name: '上传文件' })).toBeNull()
    expect(screen.getByRole('button', { name: '修改封面' })).toBeTruthy()
  })

  it('桌面端悬停/键盘聚焦封面在图内显示更换封面与上传文件，不遮挡提醒，按 Esc 不误关主面板', async () => {
    const user = userEvent.setup()
    const pub = makePublish()
    render(<SitePublishModals publish={pub} meta={sampleMeta} strategy="repost" mobile={false} />)

    const coverSlot = screen.getByLabelText(/文章封面/)
    expect(screen.queryByRole('button', { name: '更换封面' })).toBeNull()

    fireEvent.focus(coverSlot)
    const overlay = document.querySelector('.ed-pub-cover-overlay')
    expect(overlay).toBeTruthy()
    expect(coverSlot.contains(overlay)).toBe(true)
    expect(screen.getByRole('button', { name: '更换封面' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '上传文件' })).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: '更换封面' })).toBeNull()
    expect(pub.closePublishConfirm).not.toHaveBeenCalled()

    fireEvent.mouseEnter(coverSlot)
    await user.click(screen.getByRole('button', { name: '更换封面' }))
    expect(screen.getByRole('region', { name: '从正文选择封面' })).toBeTruthy()

    const secondCandidate = screen.getByAltText('候选封面 2')
    fireEvent.error(secondCandidate)
    expect(screen.getByRole('img', { name: '候选封面 2 加载失败' })).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: '从正文选择封面' })).toBeNull()
    expect(pub.closePublishConfirm).not.toHaveBeenCalled()

    fireEvent.mouseEnter(coverSlot)
    await user.click(screen.getByRole('button', { name: '更换封面' }))
    await user.click(screen.getByRole('radio', { name: /候选封面 2/ }))
    expect(pub.setCoverUrl).toHaveBeenCalledWith('https://cdn.example.com/second.jpg')

    fireEvent.mouseEnter(coverSlot)
    const fileInput = document.querySelector('.ed-pub-cover-overlay input[type="file"]') as HTMLInputElement
    const file = new File(['img'], 'cover.png', { type: 'image/png' })
    fireEvent.change(fileInput, { target: { files: [file] } })
    expect(pub.uploadCoverFile).toHaveBeenCalledWith(file)
  })

  it('手机端轻点封面展开不遮提醒的动作条，坏图与空图均可降级并继续换图', async () => {
    const user = userEvent.setup()
    const pub = makePublish({ coverUrl: 'https://broken.example.com/404.jpg' })
    const { rerender } = render(<SitePublishModals publish={pub} meta={sampleMeta} strategy="repost" mobile />)

    fireEvent.error(screen.getByAltText('文章封面'))
    expect(screen.queryByAltText('文章封面')).toBeNull()
    expect(screen.getByRole('img', { name: '封面加载失败' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '修改封面' }))
    expect(document.querySelector('.ed-pub-cover-mobile-bar')).toBeTruthy()
    expect(screen.getByRole('button', { name: '更换封面' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '上传文件' })).toBeTruthy()

    rerender(
      <SitePublishModals
        publish={makePublish({ coverUrl: '' })}
        meta={sampleMeta}
        strategy="repost"
        mobile
      />,
    )
    expect(screen.getByRole('img', { name: '未设封面' })).toBeTruthy()
    expect(screen.getByText('请先选择或上传文章封面图')).toBeTruthy()
    expect((screen.getByRole('button', { name: '确认发布' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('已有茶饮时高亮茶饮后改输入咖啡立刻回车：绝不误删茶饮、不用旧候选提交；竞态慢响应不覆写新结果', async () => {
    const user = userEvent.setup()
    let resolveSlowCoffeePrefix: ((v: PublishTagOption[]) => void) | null = null
    const searchMock = vi.fn((q: string) => {
      const needle = q.trim()
      if (needle === '咖') {
        return new Promise<PublishTagOption[]>(resolve => {
          resolveSlowCoffeePrefix = resolve
        })
      }
      const matched = needle ? sampleTagLibrary.filter(item => item.name.includes(needle)) : sampleTagLibrary
      return Promise.resolve(matched)
    })

    function StatefulModal() {
      const [tags, setTags] = useState(['茶饮'])
      const pub = makePublish({ publishTags: tags, setPublishTags: setTags, searchPublishTags: searchMock })
      return <SitePublishModals publish={pub} meta={{ ...sampleMeta, tags }} strategy="repost" mobile={false} />
    }

    render(<StatefulModal />)
    const searchInput = screen.getByRole('textbox', { name: '搜索 FoodTalks 已有标签' })
    await user.click(searchInput)
    await user.type(searchInput, '茶饮')
    await waitFor(() => expect(screen.getByRole('option', { name: '茶饮' })).toBeTruthy())

    // 按下方向键高亮「茶饮」，若此时直接按回车也绝不误删已选标签
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: '茶饮' }).className).toContain('lark-list__item-active')
    await user.keyboard('{Enter}')
    expect(screen.getByText('1/3')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('已在当前标签中')

    // 紧接着全选改成「咖啡」并马上回车（在防抖/新请求尚未返回前）：旧高亮和旧候选绝不参与提交，茶饮完好
    await user.clear(searchInput)
    fireEvent.change(searchInput, { target: { value: '咖啡' } })
    fireEvent.keyDown(searchInput, { key: 'Enter' })
    expect(screen.getByText('1/3')).toBeTruthy()
    expect(document.querySelector('.ed-pub-tag-chip')?.textContent).toContain('茶饮')
    expect(screen.getByRole('status').textContent).toContain('正在查询')

    // 等待「咖啡」真实结果返回后，「正在查询」提示自动清除，按回车准确添加「咖啡」
    await waitFor(() => expect(screen.getByRole('option', { name: '咖啡' })).toBeTruthy())
    expect(screen.queryByRole('status')).toBeNull()
    await user.keyboard('{Enter}')
    expect(screen.getByText('2/3')).toBeTruthy()
    expect(Array.from(document.querySelectorAll('.ed-pub-tag-chip')).some(el => el.textContent?.includes('咖啡'))).toBe(true)

    // 按 Esc 关闭下拉后，再次点击仍聚焦的同一输入框能重新打开列表
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.click(searchInput)
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy())

    // 竞态验证：先发慢请求「咖」，立刻改成「乳品」并拿到新结果，旧「咖」晚到不得覆盖
    await user.clear(searchInput)
    fireEvent.change(searchInput, { target: { value: '咖' } })
    await waitFor(() => expect(resolveSlowCoffeePrefix).not.toBeNull())
    fireEvent.change(searchInput, { target: { value: '乳品' } })
    await waitFor(() => expect(screen.getByRole('option', { name: '乳品' })).toBeTruthy())
    await act(async () => {
      resolveSlowCoffeePrefix?.([{ id: 999, name: '旧慢响应咖啡' }])
    })
    expect(screen.queryByRole('option', { name: '旧慢响应咖啡' })).toBeNull()
    expect(screen.getByRole('option', { name: '乳品' })).toBeTruthy()
  })

  it('方向键连续下移 8 次自动滚动列表保持选中项可见且不丢输入框焦点，未入库词提示不新建，IME 回车安全', async () => {
    const user = userEvent.setup()

    function StatefulModal() {
      const [tags, setTags] = useState<string[]>([])
      const pub = makePublish({ publishTags: tags, setPublishTags: setTags })
      return <SitePublishModals publish={pub} meta={{ ...sampleMeta, tags }} strategy="repost" mobile={false} />
    }

    render(<StatefulModal />)
    const searchInput = screen.getByRole('textbox', { name: '搜索 FoodTalks 已有标签' })
    await user.click(searchInput)
    await waitFor(() => expect(screen.getAllByRole('option').length).toBe(sampleTagLibrary.length))

    // 模拟真实可滚容器尺寸与行位置
    const listWrap = document.querySelector('.ed-pub-tag-list-wrap') as HTMLDivElement
    Object.defineProperty(listWrap, 'clientHeight', { configurable: true, value: 120 })
    const wrappers = Array.from(listWrap.querySelectorAll('.ed-pub-tag-list > div'))
    wrappers.forEach((el, idx) => {
      Object.defineProperty(el, 'offsetTop', { configurable: true, value: idx * 36 })
      Object.defineProperty(el, 'offsetHeight', { configurable: true, value: 36 })
    })

    for (let i = 0; i < 8; i++) {
      await user.keyboard('{ArrowDown}')
    }
    expect(document.activeElement).toBe(searchInput)
    expect(listWrap.scrollTop).toBeGreaterThan(0)
    expect(screen.getAllByRole('option')[7].className).toContain('lark-list__item-active')

    // 中文输入法合成回车不触发提交或报错
    fireEvent.compositionStart(searchInput)
    fireEvent.keyDown(searchInput, { key: 'Enter', isComposing: true })
    fireEvent.compositionEnd(searchInput)
    expect(screen.getByText('0/3')).toBeTruthy()

    // 未入库词回车明确提示不会新建标签
    await user.type(searchInput, '随便编的标签')
    await waitFor(() => expect(screen.getByText(/标签库中没有匹配「随便编的标签」的标签/)).toBeTruthy())
    await user.keyboard('{Enter}')
    expect(screen.getByRole('status').textContent).toContain('不会新建标签')
    expect(screen.getByText('0/3')).toBeTruthy()
  })

  it('手动 Mote 稿的自动锁定标签不显示删除叉且计入 3 个名额；普通稿与自动转载可删光全部标签', async () => {
    const user = userEvent.setup()

    function MoteHarness({ locked }: { locked: string[] }) {
      const [tags, setTags] = useState(locked.length ? ['Mote莫特', '茶饮'] : ['茶饮', '包装设计'])
      const pub = makePublish({
        isReprintMode: false,
        publishTags: tags,
        lockedPublishTags: locked,
        setPublishTags: next => setTags(locked.length ? Array.from(new Set([...locked, ...next])).slice(0, 3) : next),
      })
      return <SitePublishModals publish={pub} meta={{ ...sampleMeta, tags }} strategy="original" mobile={false} />
    }

    const { unmount } = render(<MoteHarness locked={['Mote莫特']} />)
    const chips = document.querySelectorAll('.ed-pub-tag-chip')
    expect(chips.length).toBe(2)
    // Mote莫特 无关闭按钮，茶饮 有关闭按钮
    expect(chips[0].textContent).toContain('Mote莫特')
    expect(chips[0].querySelector('.lark-tag__close-icon')).toBeNull()
    expect(chips[1].textContent).toContain('茶饮')
    expect(chips[1].querySelector('.lark-tag__close-icon')).toBeTruthy()
    expect(screen.getByText('2/3')).toBeTruthy()

    // 点开下拉列表：Mote莫特 呈禁用已选态，新增 1 个普通标签后即满 3/3 并自动收起，再次点输入框仍可重开列表且文案一致
    const searchInput = screen.getByRole('textbox', { name: '搜索 FoodTalks 已有标签' })
    await user.click(searchInput)
    await waitFor(() => expect(screen.getByRole('option', { name: '咖啡' })).toBeTruthy())
    await user.click(screen.getByRole('option', { name: '咖啡' }))
    expect(screen.getByText('3/3')).toBeTruthy()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByText('已满 3 个，请先移除一个')).toBeTruthy()

    await user.click(searchInput)
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy())
    expect(screen.getByRole('option', { name: '乳品' }).getAttribute('aria-disabled')).toBe('true')
    unmount()

    // 非锁定稿件：每个标签都有删除叉，可逐个删光到 0/3
    render(<MoteHarness locked={[]} />)
    expect(screen.getByText('2/3')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '删除茶饮' }))
    await user.click(screen.getByRole('button', { name: '删除包装设计' }))
    expect(screen.getByText('0/3')).toBeTruthy()
  })

  it('红线 25 封面上传竞态：上传中切选正文图或关窗/切稿后晚到上传不得覆写，上传失败保留原图可重试', async () => {
    let uploadResolveA: ((res: Response) => void) | null = null
    let uploadAttempt = 0
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/foodtalks/publish/meta')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              categories: [{ key: '53', label: '食品新闻', primary_id: 53, ids: [53] }],
              default_original_category: '52,58',
              default_repost_category: '53',
              reject_reasons: [],
              publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
              target: 'production',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
      }
      if (url.includes('/api/oss-upload')) {
        uploadAttempt++
        if (uploadAttempt === 1) {
          return new Promise<Response>(resolve => {
            uploadResolveA = resolve
          })
        }
        if (uploadAttempt === 2) {
          return Promise.resolve(
            new Response(JSON.stringify({ error: '模拟上传失败' }), { status: 500, headers: { 'Content-Type': 'application/json' } }),
          )
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ results: { cover: 'https://cdn.example.com/retry-ok.png' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
      }
      return Promise.resolve(new Response('{}', { status: 200 }))
    })
    const origFetch = globalThis.fetch
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const mockSite = {
      setTitle: vi.fn(),
      setAuthor: vi.fn(),
      setSummary: vi.fn(),
      setTags: vi.fn(),
      setStrategy: vi.fn(),
      applyPrefill: vi.fn(),
    } as unknown as SiteEditor
    const hookCtl = {
      site: () => mockSite,
      mp: () => null,
      articleSession: () => ({ articleId: 20, input: { payload: { cover_url: 'https://cdn.example.com/orig.png' } } }),
      currentArticleUrl: () => '',
      ftCheckActions: () => null,
      copyRichHtml: vi.fn(async () => true),
    } as unknown as EditorController
    const editorUser: CurrentUser = {
      id: 'feishu:fbif:ou_1',
      name: '发稿编辑丙',
      auth_mode: 'feishu',
      role: 'editor',
      capabilities: { feishu_documents: true, rule_admin: false, rule_super_admin: false, agent: false, foodtalks_publish: true },
    }
    const toastSpy = vi.fn()
    let latest!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    function Harness() {
      const state = {
        articleId: 20,
        chrome: { view: 'article', title: '测试标题', copy: { tone: 'idle', label: '复制' }, retry: { visible: false, busy: false }, progress: { visible: false }, input: { text: '', links: [] }, formats: [] },
        rule: { state: 'resolved', message: '' },
        site: { meta: { title: '测试标题', author: '', summary: '', tags: [] }, strategy: 'original', imported: { kind: 'text', text: 'demo' }, collapsed: true, footer: null },
      } as unknown as EditorState
      const toastRef = useRef(toastSpy)
      latest = useSitePublish({ channel: 'ft', user: editorUser, ctl: hookCtl, state, contentRef, scrollRef, toast: toastRef.current })
      return (
        <div ref={scrollRef}>
          <div ref={contentRef} />
        </div>
      )
    }

    try {
      render(<Harness />)
      expect(latest.coverUrl).toBe('https://cdn.example.com/orig.png')

      // 1. 开始上传大图（仍在途），期间用户改为手选正文图：后选为准，上传晚到不得覆写
      const slowFile = new File(['slow'], 'slow.png', { type: 'image/png' })
      let slowPromise!: Promise<void>
      act(() => {
        slowPromise = latest.uploadCoverFile(slowFile)
      })
      await waitFor(() => expect(uploadResolveA).not.toBeNull())
      expect(latest.coverUploading).toBe(true)

      act(() => {
        latest.setCoverUrl('https://cdn.example.com/body-picked.png')
      })
      expect(latest.coverUrl).toBe('https://cdn.example.com/body-picked.png')
      expect(latest.coverUploading).toBe(false)

      await act(async () => {
        uploadResolveA?.(
          new Response(
            JSON.stringify({ results: { cover: 'https://cdn.example.com/stale-upload.png' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        await slowPromise
      })
      expect(latest.coverUrl).toBe('https://cdn.example.com/body-picked.png')

      // 2. 上传失败保留原图，且可以重试成功
      const failFile = new File(['fail'], 'fail.png', { type: 'image/png' })
      await act(async () => {
        await latest.uploadCoverFile(failFile)
      })
      expect(latest.coverUrl).toBe('https://cdn.example.com/body-picked.png')
      expect(latest.coverUploading).toBe(false)

      const retryFile = new File(['ok'], 'ok.png', { type: 'image/png' })
      await act(async () => {
        await latest.uploadCoverFile(retryFile)
      })
      expect(latest.coverUrl).toBe('https://cdn.example.com/retry-ok.png')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('useSitePublish 确认窗内改标签与清空后同步编辑页和最终发布载荷，锁定标签不可被移除，切稿自动关窗', async () => {
    const publishedPayloads: Array<{ tags: string[] }> = []
    const precheckPayloads: Array<{ tags: string[] }> = []
    let nextLockedTags: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/foodtalks/publish/meta')) {
        return new Response(
          JSON.stringify({
            categories: [{ key: '53', label: '食品新闻', primary_id: 53, ids: [53] }],
            default_original_category: '52,58',
            default_repost_category: '53',
            reject_reasons: [],
            publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
            target: 'production',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/manual/enrich')) {
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('/api/foodtalks/manual/precheck')) {
        const body = JSON.parse(String(init?.body || '{}')) as { tags: string[] }
        precheckPayloads.push(body)
        return new Response(
          JSON.stringify({
            can_publish: true,
            blockers: [],
            warnings: [],
            risk_level: 'pass',
            article_check: { status: 'done', fixes: [], issues: [], notes: [] },
            resolved_tags: nextLockedTags.length ? Array.from(new Set([...nextLockedTags, ...body.tags])).slice(0, 3) : body.tags,
            locked_tags: nextLockedTags,
            unresolved_proofread: 0,
            publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
            category_label: '食品新闻',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/manual/publish')) {
        const body = JSON.parse(String(init?.body || '{}')) as { tags: string[] }
        publishedPayloads.push(body)
        return new Response(
          JSON.stringify({
            job_id: 99,
            stage: 'published',
            foodtalks_news_id: 65001,
            article_url: 'https://www.foodtalks.cn/news/65001',
            published_at: '2026-12-23T12:00:00Z',
            can_unpublish: true,
            lifecycle_version: 'l1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 200 })
    })
    const origFetch = globalThis.fetch
    globalThis.fetch = fetchMock as unknown as typeof fetch

    let editorTags = ['茶饮', '包装设计']
    const setSiteTags = vi.fn((next: string[]) => {
      editorTags = next
    })
    const mockSite = {
      setTitle: vi.fn(),
      setAuthor: vi.fn(),
      setSummary: vi.fn(),
      setTags: setSiteTags,
      setStrategy: vi.fn(),
      applyPrefill: vi.fn(),
    } as unknown as SiteEditor
    let articleIdVal = 10
    const hookCtl = {
      site: () => mockSite,
      mp: () => null,
      articleSession: () => ({ articleId: articleIdVal, input: { payload: { cover_url: 'https://cdn.example.com/c.jpg' } } }),
      currentArticleUrl: () => '',
      ftCheckActions: () => null,
      copyRichHtml: vi.fn(async () => true),
    } as unknown as EditorController
    const editorUser: CurrentUser = {
      id: 'feishu:fbif:ou_1',
      name: '发稿编辑丙',
      auth_mode: 'feishu',
      role: 'editor',
      capabilities: { feishu_documents: true, rule_admin: false, rule_super_admin: false, agent: false, foodtalks_publish: true },
    }

    let latest!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    function Harness({ articleId, tags }: { articleId: number; tags: string[] }) {
      const state = {
        articleId,
        chrome: { view: 'article', title: '测试标题', copy: { tone: 'idle', label: '复制' }, retry: { visible: false, busy: false }, progress: { visible: false }, input: { text: '', links: [] }, formats: [] },
        rule: { state: 'resolved', message: '' },
        site: { meta: { title: '测试标题', author: '', summary: '', tags }, strategy: 'original', imported: { kind: 'text', text: 'demo' }, collapsed: true, footer: null },
      } as unknown as EditorState
      const toastRef = useRef(vi.fn())
      latest = useSitePublish({ channel: 'ft', user: editorUser, ctl: hookCtl, state, contentRef, scrollRef, toast: toastRef.current })
      return (
        <div ref={scrollRef}>
          <div ref={contentRef} />
        </div>
      )
    }

    try {
      const { rerender } = render(<Harness articleId={10} tags={editorTags} />)
      contentRef.current!.innerHTML = '<p>正文内容</p>'

      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(latest.confirmOpen).toBe(true)
      expect(latest.publishTags).toEqual(['茶饮', '包装设计'])

      // 普通稿清空标签并关闭再重开：不会回填旧标签
      act(() => {
        latest.setPublishTags?.([])
      })
      expect(setSiteTags).toHaveBeenCalledWith([])
      rerender(<Harness articleId={10} tags={editorTags} />)
      act(() => {
        latest.closePublishConfirm()
      })
      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(precheckPayloads[precheckPayloads.length - 1].tags).toEqual([])
      expect(latest.publishTags).toEqual([])

      // 手动 Mote 稿：预检返回 locked_tags=['Mote莫特']，尝试清空仍保留 Mote莫特，且最多再加 2 个
      act(() => {
        latest.closePublishConfirm()
      })
      nextLockedTags = ['Mote莫特']
      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(latest.lockedPublishTags).toEqual(['Mote莫特'])
      expect(latest.publishTags).toEqual(['Mote莫特'])
      act(() => {
        latest.setPublishTags?.(['茶饮', '咖啡', '包装设计'])
      })
      expect(latest.publishTags).toEqual(['Mote莫特', '茶饮', '咖啡'])
      rerender(<Harness articleId={10} tags={editorTags} />)
      await act(async () => {
        await latest.confirmPublish()
      })
      expect(publishedPayloads[0].tags).toEqual(['Mote莫特', '茶饮', '咖啡'])

      // 打开后切稿：自动关闭旧确认弹窗，不串稿
      nextLockedTags = []
      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(latest.confirmOpen).toBe(true)
      articleIdVal = 11
      rerender(<Harness articleId={11} tags={['新稿标签']} />)
      expect(latest.confirmOpen).toBe(false)
      expect(latest.publishTags).toBeNull()
      expect(latest.lockedPublishTags).toEqual([])
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('分片接收中文提示，先显示进度，只有完整结果才结束', async () => {
    const step = vi.fn()
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const makeStream = () => new Response(new ReadableStream<Uint8Array>({
      start(controller) { stream = controller },
    }), { headers: { 'Content-Type': 'application/x-ndjson' } })
    const original = globalThis.fetch
    const mock = vi.fn(async () => makeStream())
    globalThis.fetch = mock
    try {
      const result = postPublishRequest('/publish', {}, step)
      const enc = new TextEncoder()
      stream.enqueue(enc.encode('{"step":"checks"}\n{"step":"risk_failed"}\n{"step":"permission","status":"failed"}\n'))
      await waitFor(() => expect(step).toHaveBeenCalledWith('permission_failed'))
      expect(step).toHaveBeenCalledWith('checks')
      expect(step).toHaveBeenCalledWith('risk_failed')
      const message = enc.encode('{"status":409,"result":{"error":"待核实"}}\n')
      for (const byte of message) stream.enqueue(Uint8Array.of(byte))
      stream.close()
      expect(await result).toEqual({ ok: false, data: { error: '待核实' } })
      const cut = postPublishRequest('/publish', {}, step)
      stream.enqueue(enc.encode('{"step":"release"}\n'))
      stream.close()
      await expect(cut).rejects.toThrow('未收到最终结果')
      expect(mock).toHaveBeenCalledTimes(2)
    } finally {
      globalThis.fetch = original
    }
  })

  it('并行检查逐项完成，展示克制的正文风险检查范围且不承诺联网核实，复查期间收到授权进度不会退回第一步', async () => {
    const user = userEvent.setup()
    const progress = { start: Date.now(), steps: ['prepare', 'tags', 'risk', 'tags_done'] }
    const publish = makePublish({ progress, isReprintMode: false })
    const { rerender } = render(<SitePublishModals publish={publish} meta={sampleMeta} strategy="original" />)
    expect(screen.getByText('检查正文风险').parentElement?.textContent).toContain('进行中')
    expect(screen.getByText('匹配 FoodTalks 标签').parentElement?.textContent).toContain('已完成')
    expect(screen.queryByText('核对转载授权')).toBeNull()
    expect(screen.queryByRole('button', { name: '确认发布' })).toBeNull()
    expect(screen.getByText('检查数字、名称、错字、新闻用语和合规风险')).toBeTruthy()
    expect(screen.getByRole('button', { name: '返回编辑' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '查看正文风险检查范围' }))
    expect(await screen.findByText('正文风险检查范围')).toBeTruthy()
    expect(screen.getByText(/数字与口径/)).toBeTruthy()
    expect(screen.getByText(/不联网查证、不看图片内容/)).toBeTruthy()
    expect(document.querySelector('.ed-pub-risk-scope')).toBeTruthy()
    // 离开说明气泡（按 Esc）可正常收起并回到进度面板
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByText('正文风险检查范围')).toBeNull())
    expect(screen.getByText('检查正文风险')).toBeTruthy()

    const posting = makePublish({ publishing: true, progress: { ...progress, steps: ['prepare', 'checks', 'permission_done', 'duplicates'] } })
    rerender(<SitePublishModals publish={posting} meta={sampleMeta} strategy="repost" />)
    expect(screen.getByText('复查授权和重复稿件').parentElement?.textContent).toContain('进行中')
    expect(screen.getByText('公开文章').parentElement?.textContent).toContain('等待中')
  })

  it('risk_failed 进度不画绿勾也不报已完成，长等待与自动转载复用说明简短不重复，返回编辑只停等待不触发轮询', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onRetry = vi.fn()
    const longProgress = { start: Date.now() - 65_000, steps: ['prepare', 'risk', 'tags', 'tags_done'] }
    const { rerender } = render(
      <SitePublishModals
        publish={makePublish({ progress: longProgress, isReprintMode: false, closePublishConfirm: onClose })}
        meta={sampleMeta}
        strategy="original"
      />,
    )
    expect(screen.getByText('正文风险还在查，返回编辑后，25 秒内重开可接着等')).toBeTruthy()
    expect(screen.queryByText(/几分钟/)).toBeNull()
    await user.click(screen.getByRole('button', { name: '返回编辑' }))
    expect(onClose).toHaveBeenCalledOnce()

    // 超过 5 秒的读取等待同样准确告知 25 秒保留窗口
    rerender(
      <SitePublishModals
        publish={makePublish({
          progress: { start: Date.now() - 8_000, steps: ['prepare', 'risk', 'tags', 'tags_done'] },
          isReprintMode: false,
        })}
        meta={sampleMeta}
        strategy="original"
      />,
    )
    expect(screen.getByText('正在查正文风险，返回编辑后，25 秒内重开可接着等')).toBeTruthy()

    // 自动转载预检初始态只在顶行简短说明复用规则，风险行不再重复
    rerender(
      <SitePublishModals
        publish={makePublish({ progress: { start: Date.now(), steps: ['prepare', 'risk'] }, isReprintMode: true })}
        meta={sampleMeta}
        strategy="repost"
      />,
    )
    expect(screen.getAllByText('已审过的稿件，改了标题或正文才重查')).toHaveLength(1)
    expect(screen.getByText('检查数字、名称、错字、新闻用语和合规风险')).toBeTruthy()
    expect(screen.queryByText(/原稿已有结论优先/)).toBeNull()

    // 后端发送 risk_failed：状态标为警告「未完成」，绝不画绿勾或显示「已完成」
    const failedProgress = { start: Date.now() - 10_000, steps: ['prepare', 'risk', 'tags', 'tags_done', 'risk_failed'] }
    rerender(
      <SitePublishModals
        publish={makePublish({ progress: failedProgress, isReprintMode: false })}
        meta={sampleMeta}
        strategy="original"
      />,
    )
    const riskRow = screen.getByText('检查正文风险').closest('li')!
    expect(riskRow.className).toContain('lark-timeline-item--status-warning')
    expect(riskRow.className).not.toContain('lark-timeline-item--status-success')
    expect(screen.getByText('检查正文风险').parentElement?.textContent).toContain('未完成')
    expect(screen.getByText('检查正文风险').parentElement?.textContent).not.toContain('已完成')
    expect(screen.getByText('正文风险没查完，确认页可人工核对或重新检查')).toBeTruthy()

    // 进度面板出错态点「重新检查」明确传 retryRisk=true
    rerender(
      <SitePublishModals
        publish={makePublish({
          progress: { start: Date.now(), steps: ['prepare'], error: '网络波动，发布前核对失败' },
          isReprintMode: false,
          openPublishConfirm: onRetry,
        })}
        meta={sampleMeta}
        strategy="original"
      />,
    )
    await user.click(screen.getByRole('button', { name: '重新检查' }))
    expect(onRetry).toHaveBeenCalledOnce()
    expect(onRetry).toHaveBeenCalledWith(true)
  })

  it('article_check.status=failed 在确认框准确提示未完成、不重复显示、保留人工确认并复用重新检查入口，且标签改为审核人', async () => {
    const user = userEvent.setup()
    const reopen = vi.fn()

    // 1. warnings 为空但 article_check.status=failed：绝不暗示无风险
    const emptyWarnPrecheck = {
      ...makePublish().precheck!,
      warnings: [],
      unresolved_proofread: 0,
      risk_level: 'warning',
      article_check: { status: 'failed' as const, fixes: [], issues: [], notes: [], error: 'AI 校对未完成，请人工核对全文后再决定是否发布。' },
    }
    expect(isPrecheckRiskIncomplete(emptyWarnPrecheck)).toBe(true)
    expect(buildPrecheckWarnings(emptyWarnPrecheck)).toEqual({
      riskIncomplete: true,
      items: ['AI 校对未完成，请人工核对全文后再决定是否发布。'],
    })

    // 2. warnings 已带风险检查未完成且同时有 AI 校对未完成：去重合并为一条，保留其他提醒
    const dupWarnPrecheck = {
      ...emptyWarnPrecheck,
      warnings: [
        '风险检查未完成，这篇没有经过任何自动核对，请人工通读后再决定。',
        'AI 校对未完成，请人工核对全文后再决定是否发布。',
        '该公众号需人工核实授权',
      ],
    }
    expect(buildPrecheckWarnings(dupWarnPrecheck)).toEqual({
      riskIncomplete: true,
      items: [
        '风险检查未完成，这篇没有经过任何自动核对，请人工通读后再决定。',
        '该公众号需人工核实授权',
      ],
    })

    render(
      <SitePublishModals
        publish={makePublish({ precheck: emptyWarnPrecheck, openPublishConfirm: reopen })}
        meta={sampleMeta}
        strategy="repost"
      />,
    )
    expect(screen.getByText('发布前提醒')).toBeTruthy()
    expect(screen.getByText('AI 校对未完成，请人工核对全文后再决定是否发布。')).toBeTruthy()
    expect(screen.getByText('审核人')).toBeTruthy()
    expect(screen.queryByText('责任编辑')).toBeNull()
    expect((screen.getByRole('button', { name: '确认发布' }) as HTMLButtonElement).disabled).toBe(false)

    await user.click(screen.getByRole('button', { name: '重新检查' }))
    expect(reopen).toHaveBeenCalledOnce()
    expect(reopen).toHaveBeenCalledWith(true)
  })

  it('409 publicize_reconciliation_required 同篇关窗重开保持精简待核对态，换稿彻底清理；普通失败保留原值可改稿重试', async () => {
    const user = userEvent.setup()
    let mode: 'reconciliation' | 'error' | 'inflight-closed-error' = 'reconciliation'
    let resolveInflightPublish: ((res: Response) => void) | null = null
    const publishCalls: number[] = []
    const precheckCalls: number[] = []
    const toastSpy = vi.fn()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/foodtalks/publish/meta')) {
        return new Response(
          JSON.stringify({
            categories: [{ key: '52,58', label: '食品新闻 / 行业动态', primary_id: 52, ids: [52, 58] }],
            default_original_category: '52,58',
            default_repost_category: '53',
            reject_reasons: [],
            publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
            target: 'production',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/manual/enrich')) {
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (url.includes('/api/foodtalks/manual/precheck')) {
        precheckCalls.push(1)
        return new Response(
          JSON.stringify({
            can_publish: true,
            blockers: [],
            warnings: ['AI 校对未完成，请通读后再发'],
            risk_level: 'warning',
            article_check: { status: 'done', fixes: [], issues: [], notes: [] },
            resolved_tags: ['茶饮'],
            unresolved_proofread: 0,
            publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
            category_label: '食品新闻 / 行业动态',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/manual/publish')) {
        publishCalls.push(1)
        if (mode === 'reconciliation') {
          return new Response(
            JSON.stringify({
              error: '稿件已写入但公开状态尚未读回确认',
              job_id: 701,
              stage: 'publicize_reconciliation_required',
              foodtalks_news_id: 66889,
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (mode === 'inflight-closed-error') {
          return new Promise<Response>(resolve => {
            resolveInflightPublish = resolve
          })
        }
        return new Response(
          JSON.stringify({ error: '正文含无效字段，已被官网拒收' }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 200 })
    })
    const origFetch = globalThis.fetch
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const mockSite = {
      setTitle: vi.fn(),
      setAuthor: vi.fn(),
      setSummary: vi.fn(),
      setTags: vi.fn(),
      setStrategy: vi.fn(),
      applyPrefill: vi.fn(),
    } as unknown as SiteEditor
    let articleIdVal = 30
    const hookCtl = {
      site: () => mockSite,
      mp: () => null,
      articleSession: () => ({ articleId: articleIdVal, input: { payload: { cover_url: 'https://cdn.example.com/c.jpg' } } }),
      currentArticleUrl: () => '',
      ftCheckActions: () => null,
      copyRichHtml: vi.fn(async () => true),
    } as unknown as EditorController
    const editorUser: CurrentUser = {
      id: 'feishu:fbif:ou_1',
      name: '发稿编辑丙',
      auth_mode: 'feishu',
      role: 'editor',
      capabilities: { feishu_documents: true, rule_admin: false, rule_super_admin: false, agent: false, foodtalks_publish: true },
    }

    let latest!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    function Harness({ articleId, title }: { articleId: number; title: string }) {
      const meta = { title, author: '', summary: '', tags: ['茶饮'] }
      const state = {
        articleId,
        chrome: { view: 'article', title, copy: { tone: 'idle', label: '复制' }, retry: { visible: false, busy: false }, progress: { visible: false }, input: { text: '', links: [] }, formats: [] },
        rule: { state: 'resolved', message: '' },
        site: { meta, strategy: 'original', imported: { kind: 'text', text: `demo-${articleId}` }, collapsed: true, footer: null },
      } as unknown as EditorState
      latest = useSitePublish({ channel: 'ft', user: editorUser, ctl: hookCtl, state, contentRef, scrollRef, toast: toastSpy })
      return (
        <div ref={scrollRef}>
          <div ref={contentRef} />
          <SitePublishModals publish={latest} meta={meta} strategy="original" mobile />
        </div>
      )
    }

    try {
      const { rerender } = render(<Harness articleId={30} title="待核对测试稿" />)
      contentRef.current!.innerHTML = '<p>正文内容</p>'

      // 1. 409 publicize_reconciliation_required：收成精简待核对结果页，不堆发布前提醒与整套编辑字段，不显示确认发布
      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(precheckCalls.length).toBe(1)
      await user.click(screen.getByRole('button', { name: '确认发布' }))
      await waitFor(() => expect(screen.getByText('发布结果待核实')).toBeTruthy())
      expect(screen.getByText('稿件已写入但公开状态尚未读回确认')).toBeTruthy()
      expect(screen.getByText('稿件编号')).toBeTruthy()
      expect(screen.getByText('任务编号')).toBeTruthy()
      expect(screen.getByText('#66889')).toBeTruthy()
      expect(screen.getByText('#701')).toBeTruthy()
      expect(screen.queryByText('发布前提醒')).toBeNull()
      expect(screen.queryByRole('textbox', { name: '搜索 FoodTalks 已有标签' })).toBeNull()
      expect(screen.queryByRole('button', { name: '确认发布' })).toBeNull()
      expect(screen.getByRole('button', { name: '关闭弹窗' })).toBeTruthy()
      expect(publishCalls.length).toBe(1)
      // 弹窗内已持久展示待核实消息，不再弹重复错误浮条遮住标题
      expect(toastSpy).not.toHaveBeenCalled()

      // 2. 同篇关闭弹窗后再点发布：保留原待核对结果，不重跑预检、不重新出现可点确认发布
      await user.click(screen.getByRole('button', { name: '关闭弹窗' }))
      expect(latest.confirmOpen).toBe(false)
      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(latest.confirmOpen).toBe(true)
      expect(precheckCalls.length).toBe(1)
      expect(screen.getByText('发布结果待核实')).toBeTruthy()
      expect(screen.getByText('#66889')).toBeTruthy()
      expect(screen.queryByRole('button', { name: '确认发布' })).toBeNull()

      // 即使外部再次调用 confirmPublish 也不会盲目重发
      await act(async () => {
        await latest.confirmPublish()
      })
      expect(publishCalls.length).toBe(1)

      // 3. 换成新稿件：待核对状态彻底清理；新稿普通提交失败保留可编辑字段、原值与持久错误提示，支持改稿重试
      articleIdVal = 31
      mode = 'error'
      rerender(<Harness articleId={31} title="新稿普通失败测试" />)
      expect(latest.confirmOpen).toBe(false)
      expect(latest.publishSubmitOutcome).toBeNull()

      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(precheckCalls.length).toBe(2)
      expect(screen.queryByText('发布结果待核实')).toBeNull()
      expect(screen.getByRole('button', { name: '确认发布' })).toBeTruthy()

      await user.click(screen.getByRole('button', { name: '确认发布' }))
      await waitFor(() => expect(screen.getByText('本次发布未成功')).toBeTruthy())
      expect(screen.getByText('正文含无效字段，已被官网拒收')).toBeTruthy()
      expect(screen.getByText('茶饮')).toBeTruthy()
      expect(screen.getByRole('textbox', { name: '搜索 FoodTalks 已有标签' })).toBeTruthy()
      expect(screen.getByRole('button', { name: '确认发布' })).toBeTruthy()
      expect(toastSpy).not.toHaveBeenCalled()

      // 4. 若发布在途弹窗已被关闭，后端返回失败/待核对时仍弹浮条提醒，不吞掉结果
      mode = 'inflight-closed-error'
      let inflightPromise!: Promise<void>
      act(() => {
        inflightPromise = latest.confirmPublish()
      })
      await waitFor(() => expect(resolveInflightPublish).not.toBeNull())
      expect(screen.getByText('正在发布到 FoodTalks')).toBeTruthy()
      act(() => latest.closePublishConfirm())
      await act(async () => {
        await latest.openPublishConfirm()
        await latest.confirmPublish()
      })
      expect(precheckCalls.length).toBe(2)
      expect(publishCalls.length).toBe(3)
      expect(screen.getByText('正在发布到 FoodTalks')).toBeTruthy()
      act(() => {
        latest.closePublishConfirm()
      })
      await act(async () => {
        resolveInflightPublish?.(
          new Response(
            JSON.stringify({
              error: '在途关窗后返回待核实',
              job_id: 702,
              stage: 'publicize_reconciliation_required',
            }),
            { status: 409, headers: { 'Content-Type': 'application/json' } },
          ),
        )
        await inflightPromise
      })
      expect(toastSpy).toHaveBeenCalledWith('在途关窗后返回待核实', 'error')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('标签查询中按回车提示在新结果到达或失败后自动清除，Esc 关列表后点回同输入框仍可重开', async () => {
    const user = userEvent.setup()
    let resolveSearch: ((opts: PublishTagOption[]) => void) | null = null
    let rejectSearch: ((err: Error) => void) | null = null
    let callIdx = 0
    const searchMock = vi.fn((q: string) => {
      callIdx++
      if (q === '慢词') {
        return new Promise<PublishTagOption[]>(resolve => {
          resolveSearch = resolve
        })
      }
      if (q === '故障') {
        return new Promise<PublishTagOption[]>((_, reject) => {
          rejectSearch = reject
        })
      }
      return Promise.resolve([{ id: 1, name: '茶饮' }])
    })
    const onClose = vi.fn()
    const pub = makePublish({
      publishTags: [],
      searchPublishTags: searchMock,
      closePublishConfirm: onClose,
    })

    render(<SitePublishModals publish={pub} meta={{ title: '标题', author: '', summary: '', tags: [] }} strategy="original" />)
    const input = screen.getByRole('textbox', { name: '搜索 FoodTalks 已有标签' })
    await user.click(input)
    await waitFor(() => expect(screen.getByRole('option', { name: '茶饮' })).toBeTruthy())

    // 按 Esc 只收起候选列表、不关主弹窗；点回已聚焦的同一输入框能重新打开列表
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    await user.click(input)
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy())

    // 输入慢词并立刻回车：出现“正在查询”提示，结果到达后该提示自动消失
    await user.type(input, '慢词')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByText(/正在查询 FoodTalks 标签库/)).toBeTruthy())
    await waitFor(() => expect(resolveSearch).not.toBeNull())
    await act(async () => {
      resolveSearch?.([{ id: 2, name: '慢词标签' }])
    })
    await waitFor(() => expect(screen.getByRole('option', { name: '慢词标签' })).toBeTruthy())
    expect(screen.queryByText(/正在查询 FoodTalks 标签库/)).toBeNull()

    // 查询失败时“正在查询”提示同样被清除，只显示失败重试态
    await user.clear(input)
    await user.type(input, '故障')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByText(/正在查询 FoodTalks 标签库/)).toBeTruthy())
    await waitFor(() => expect(rejectSearch).not.toBeNull())
    await act(async () => {
      rejectSearch?.(new Error('标签服务异常'))
    })
    await waitFor(() => expect(screen.getByText('标签服务异常')).toBeTruthy())
    expect(screen.queryByText(/正在查询 FoodTalks 标签库/)).toBeNull()
    expect(callIdx).toBeGreaterThanOrEqual(3)
  })

  it('手机端标签检索展开期间可视高度收缩（软键盘占位）：立刻将输入框滚进抽屉可视区并收紧菜单高度', async () => {
    const user = userEvent.setup()
    const pub = makePublish({
      publishTags: ['茶饮', '包装设计'],
      searchPublishTags: vi.fn(async () => [
        { id: 1, name: '茶饮' },
        { id: 2, name: '包装设计' },
        { id: 3, name: '咖啡' },
        { id: 4, name: '乳品' },
      ]),
    })

    render(
      <SitePublishModals
        publish={pub}
        meta={{ title: '移动端键盘占位测试', author: '', summary: '', tags: ['茶饮', '包装设计'] }}
        strategy="original"
        mobile
      />,
    )

    const input = screen.getByRole('textbox', { name: '搜索 FoodTalks 已有标签' })
    await user.click(input)
    await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy())

    const drawerBody = document.querySelector<HTMLElement>('.lark-drawer__content')!
    const tagField = document.querySelector<HTMLElement>('.ed-pub-tag-field')!
    expect(drawerBody).toBeTruthy()
    expect(tagField).toBeTruthy()

    // 模拟 375x667 收缩到 375x383 后抽屉正文可视区变矮（bottom=315），输入框停留在 y=458..496
    drawerBody.style.overflowY = 'auto'
    Object.defineProperty(drawerBody, 'scrollHeight', { value: 640, configurable: true })
    Object.defineProperty(drawerBody, 'clientHeight', { value: 210, configurable: true })
    drawerBody.scrollTop = 0
    vi.spyOn(drawerBody, 'getBoundingClientRect').mockReturnValue({
      top: 105,
      bottom: 315,
      left: 0,
      right: 375,
      width: 375,
      height: 210,
      x: 0,
      y: 105,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(tagField, 'getBoundingClientRect').mockImplementation(() => {
      const top = 458 - drawerBody.scrollTop
      return {
        top,
        bottom: top + 38,
        left: 16,
        right: 359,
        width: 343,
        height: 38,
        x: 16,
        y: top,
        toJSON: () => ({}),
      } as DOMRect
    })

    act(() => {
      window.dispatchEvent(new Event('resize'))
    })

    // 输入框下缘应被立刻滚进 drawerBody.bottom - 10 (=305) 以内，不再停留在 y=458
    expect(drawerBody.scrollTop).toBeGreaterThanOrEqual(191)
    expect(tagField.getBoundingClientRect().bottom).toBeLessThanOrEqual(305)
  })

  it('关联公司无真实可选项时不占位；常态收成与标签同级的单行芯片框，支持直删、一体展开增删、全部取消且与标签互不干扰', async () => {
    const user = userEvent.setup()
    const basePrecheck = makePublish().precheck!

    // 1. 缺省或空数组时完全不渲染「关联公司」表单项，不留空占位
    const { rerender } = render(
      <SitePublishModals publish={makePublish({ precheck: basePrecheck })} meta={sampleMeta} strategy="repost" />,
    )
    expect(screen.queryByText('关联公司')).toBeNull()

    rerender(
      <SitePublishModals
        publish={makePublish({ precheck: { ...basePrecheck, company_options: [], company_ids: [] } })}
        meta={sampleMeta}
        strategy="repost"
      />,
    )
    expect(screen.queryByText('关联公司')).toBeNull()

    // 2. 有候选：常态紧凑收成单行芯片框，直接显示主角与其余候选数，不占半屏也不套内层滚动条
    const companyOptions: PublishCompanyOption[] = [
      { id: 101, name: '内蒙古伊利实业集团股份有限公司', word: '伊利', count: 8, primary: true },
      { id: 102, name: '内蒙古蒙牛乳业（集团）股份有限公司', word: '蒙牛', count: 3, primary: false },
      { id: 103, name: '光明乳业', word: '光明乳业', count: 2, primary: false },
    ]

    function CompanyStatefulModal() {
      const [companyIds, setCompanyIds] = useState<number[]>([101])
      const [tags, setTags] = useState<string[]>(['乳品', '益生菌'])
      const pub = makePublish({
        publishTags: tags,
        setPublishTags: setTags,
        publishCompanyOptions: companyOptions,
        publishCompanyIds: companyIds,
        setPublishCompanyIds: setCompanyIds,
      })
      return <SitePublishModals publish={pub} meta={{ ...sampleMeta, tags }} strategy="repost" mobile={false} />
    }

    rerender(<CompanyStatefulModal />)
    expect(screen.getByText('关联公司')).toBeTruthy()
    expect(screen.getByLabelText('已选 1 家，最多 3 家').textContent).toBe('1/3')
    expect(screen.getByRole('button', { name: '展开关联公司列表' }).textContent).toContain('另有 2 家')
    expect(screen.queryByRole('group', { name: '可选关联公司' })).toBeNull()

    // 展开一体候选面板：无内层滚动壳，完整展示主角、全称与次数，显示词与全称相同时不重复渲染
    await user.click(screen.getByRole('button', { name: '展开关联公司列表' }))
    expect(screen.getByText('共 3 家')).toBeTruthy()
    expect(screen.getByText('主体')).toBeTruthy()
    expect(screen.getByText('内蒙古伊利实业集团股份有限公司')).toBeTruthy()
    expect(screen.getByText('8 次')).toBeTruthy()
    expect(screen.getAllByText('光明乳业')).toHaveLength(1)

    const yiliBox = screen.getByRole('checkbox', { name: /伊利/ }) as HTMLInputElement
    const mengniuBox = screen.getByRole('checkbox', { name: /蒙牛/ }) as HTMLInputElement
    const guangmingBox = screen.getByRole('checkbox', { name: /光明乳业/ }) as HTMLInputElement
    expect(yiliBox.checked).toBe(true)
    expect(mengniuBox.checked).toBe(false)
    expect(guangmingBox.checked).toBe(false)

    // 悬停关联公司与标签芯片的关闭图标按钮，均弹出组件库可见动作提示，且不带冲突的父级原生 title
    const companyRemoveBtn = screen.getByRole('button', { name: '删除伊利' })
    expect(companyRemoveBtn.getAttribute('title')).toBeNull()
    expect(companyRemoveBtn.closest('.ed-pub-company-chip')?.getAttribute('title')).toBeNull()
    expect(companyRemoveBtn.closest('.ed-pub-company-chip')?.querySelector('.ed-pub-chip-label')?.getAttribute('title')).toContain('内蒙古伊利实业集团股份有限公司')
    await user.hover(companyRemoveBtn)
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('删除伊利'))
    await user.unhover(companyRemoveBtn)
    await waitFor(() => expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull())

    const tagRemoveBtn = screen.getByRole('button', { name: '删除乳品' })
    expect(tagRemoveBtn.getAttribute('title')).toBeNull()
    expect(tagRemoveBtn.closest('.ed-pub-tag-chip')?.getAttribute('title')).toBeNull()
    await user.hover(tagRemoveBtn)
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('删除乳品'))
    await user.unhover(tagRemoveBtn)
    await waitFor(() => expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull())

    // 勾选蒙牛，再点芯片叉直接删掉伊利
    await user.click(mengniuBox)
    expect(mengniuBox.checked).toBe(true)
    expect(screen.getByLabelText('已选 2 家，最多 3 家').textContent).toBe('2/3')

    await user.click(screen.getByRole('button', { name: '删除伊利' }))
    expect(yiliBox.checked).toBe(false)
    expect(mengniuBox.checked).toBe(true)
    expect(screen.getByLabelText('已选 1 家，最多 3 家').textContent).toBe('1/3')

    // 点击「全部取消」：清空公司选择，但标签完全不受影响
    await user.click(screen.getByRole('button', { name: '全部取消' }))
    expect(screen.getByLabelText('已选 0 家，最多 3 家').textContent).toBe('0/3')
    expect(screen.getByText('未关联')).toBeTruthy()
    expect(yiliBox.checked).toBe(false)
    expect(mengniuBox.checked).toBe(false)
    expect(screen.queryByRole('button', { name: '全部取消' })).toBeNull()
    expect(screen.getByText('乳品')).toBeTruthy()
    expect(screen.getByText('益生菌')).toBeTruthy()
  })

  it('选满 3 家时点击第 4 家直接在所点行下原地展开替换抽屉条，不挤旧选不顶跑目标，支持两级 Esc 收起与手机窄屏适配', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const companyOptions: PublishCompanyOption[] = [
      { id: 101, name: '内蒙古伊利实业集团股份有限公司', word: '伊利', count: 8, primary: true },
      { id: 102, name: '内蒙古蒙牛乳业（集团）股份有限公司', word: '蒙牛', count: 5, primary: false },
      { id: 103, name: '光明乳业股份有限公司', word: '光明', count: 3, primary: false },
      { id: 104, name: '农夫山泉股份有限公司', word: '农夫山泉', count: 4, primary: false },
    ]

    function FullLimitModal({ mobile }: { mobile: boolean }) {
      const [companyIds, setCompanyIds] = useState<number[]>([101, 102, 103])
      const pub = makePublish({
        publishCompanyOptions: companyOptions,
        publishCompanyIds: companyIds,
        setPublishCompanyIds: setCompanyIds,
        closePublishConfirm: onClose,
      })
      return <SitePublishModals publish={pub} meta={sampleMeta} strategy="repost" mobile={mobile} />
    }

    const { rerender } = render(<FullLimitModal mobile={false} />)
    expect(screen.getByLabelText('已选 3 家，最多 3 家').textContent).toBe('3/3')
    expect(screen.getByRole('button', { name: '展开关联公司列表' }).textContent).toContain('另有 1 家')

    await user.click(screen.getByRole('button', { name: '展开关联公司列表' }))
    expect(screen.getByText('共 4 家，点其他可替换')).toBeTruthy()

    const yiliBox = screen.getByRole('checkbox', { name: /伊利/ }) as HTMLInputElement
    const mengniuBox = screen.getByRole('checkbox', { name: /蒙牛/ }) as HTMLInputElement
    const guangmingBox = screen.getByRole('checkbox', { name: /光明/ }) as HTMLInputElement
    const nongfuBox = screen.getByRole('checkbox', { name: /农夫山泉/ }) as HTMLInputElement

    // 点第 4 家农夫山泉：原有 3 家保持不变，替换条原地长在农夫山泉条目正下方，且顶行不再重复「点其他可替换」
    await user.click(nongfuBox)
    expect(yiliBox.checked).toBe(true)
    expect(mengniuBox.checked).toBe(true)
    expect(guangmingBox.checked).toBe(true)
    expect(nongfuBox.checked).toBe(false)
    expect(screen.getByText('共 4 家')).toBeTruthy()
    expect(screen.queryByText(/点其他可替换/)).toBeNull()
    const statusEl = screen.getByRole('status')
    expect(statusEl.textContent).toContain('已满 3 家，替换一家为')
    expect(statusEl.textContent).toContain('农夫山泉')
    expect(nongfuBox.closest('.ed-pub-company-entry')?.contains(statusEl)).toBe(true)
    expect(screen.getByRole('button', { name: '替换 伊利' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '替换 蒙牛' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '替换 光明' })).toBeTruthy()

    // 第一次按 Esc 只收起替换条，列表仍展开且顶行恢复提示，不误关主弹窗；第二次按 Esc 收起列表仍不误关主弹窗
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: '替换 光明' })).toBeNull()
    expect(screen.getByText('共 4 家，点其他可替换')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: '可选关联公司' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    // 重新展开，点农夫山泉并直接替换光明
    await user.click(screen.getByRole('button', { name: '展开关联公司列表' }))
    await user.click(screen.getByRole('checkbox', { name: /农夫山泉/ }))
    await user.click(screen.getByRole('button', { name: '替换 光明' }))
    expect((screen.getByRole('checkbox', { name: /伊利/ }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: /蒙牛/ }) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByRole('checkbox', { name: /光明/ }) as HTMLInputElement).checked).toBe(false)
    expect((screen.getByRole('checkbox', { name: /农夫山泉/ }) as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByRole('button', { name: '替换 光明' })).toBeNull()

    // 满 3 家打开替换条后，直接取消一家勾选会降为 2/3 并自动收起替换条
    await user.click(screen.getByRole('checkbox', { name: /光明/ }))
    expect(screen.getByRole('button', { name: '替换 蒙牛' })).toBeTruthy()
    await user.click(screen.getByRole('checkbox', { name: /蒙牛/ }))
    expect(screen.getByLabelText('已选 2 家，最多 3 家').textContent).toBe('2/3')
    expect(screen.queryByRole('button', { name: '替换 蒙牛' })).toBeNull()

    // 手机窄屏底部抽屉展开后全部 4 家无内层滚动条，采用双行布局完整展示长公司全称
    rerender(<FullLimitModal mobile />)
    expect(document.querySelector('.ed-pub-confirm-drawer')).toBeTruthy()
    expect(document.querySelectorAll('.ed-pub-company-item--mobile').length).toBe(4)
    expect(screen.getByText('农夫山泉股份有限公司')).toBeTruthy()
  })

  it('320 窄屏抽屉首次展开关联公司与展开替换条时只滚动抽屉自身容器、不滚外层页面，保证露出计数与前几家候选', async () => {
    const user = userEvent.setup()
    const windowScrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const sixCompanies: PublishCompanyOption[] = [
      { id: 101, name: '农夫山泉股份有限公司', word: '东方树叶', count: 18, primary: true },
      { id: 102, name: '三得利（中国）投资有限公司', word: '三得利', count: 14, primary: true },
      { id: 103, name: '上海盒马网络科技有限公司', word: '盒马', count: 13, primary: true },
      { id: 104, name: '物美超市', word: '物美', count: 10, primary: false },
      { id: 105, name: '万辰集团', word: '好想来', count: 8, primary: false },
      { id: 106, name: '7-11便利店', word: '7-Eleven', count: 4, primary: false },
    ]

    function NarrowDrawerModal() {
      const [companyIds, setCompanyIds] = useState<number[]>([101, 102, 103])
      const pub = makePublish({
        publishCompanyOptions: sixCompanies,
        publishCompanyIds: companyIds,
        setPublishCompanyIds: setCompanyIds,
      })
      return <SitePublishModals publish={pub} meta={sampleMeta} strategy="repost" mobile />
    }

    try {
      render(<NarrowDrawerModal />)
      const drawerBody = document.querySelector<HTMLElement>('.lark-drawer__content')!
      const fieldItem = document.querySelector<HTMLElement>('.ed-pub-companies-item')!
      const companyBox = document.querySelector<HTMLElement>('.ed-pub-company-box')!
      expect(drawerBody).toBeTruthy()
      expect(fieldItem).toBeTruthy()
      expect(companyBox).toBeTruthy()

      drawerBody.style.overflowY = 'auto'
      Object.defineProperty(drawerBody, 'scrollHeight', { value: 920, configurable: true })
      Object.defineProperty(drawerBody, 'clientHeight', { value: 368, configurable: true })
      drawerBody.scrollTop = 0
      vi.spyOn(drawerBody, 'getBoundingClientRect').mockReturnValue({
        top: 120,
        bottom: 488,
        left: 0,
        right: 320,
        width: 320,
        height: 368,
        x: 0,
        y: 120,
        toJSON: () => ({}),
      } as DOMRect)
      vi.spyOn(fieldItem, 'getBoundingClientRect').mockImplementation(() => {
        const top = 430 - drawerBody.scrollTop
        return {
          top,
          bottom: top + 444,
          left: 16,
          right: 304,
          width: 288,
          height: 444,
          x: 16,
          y: top,
          toJSON: () => ({}),
        } as DOMRect
      })
      vi.spyOn(companyBox, 'getBoundingClientRect').mockImplementation(() => {
        const top = 454 - drawerBody.scrollTop
        return {
          top,
          bottom: top + 420,
          left: 16,
          right: 304,
          width: 288,
          height: 420,
          x: 16,
          y: top,
          toJSON: () => ({}),
        } as DOMRect
      })

      await user.click(screen.getByRole('button', { name: '展开关联公司列表' }))
      // 抽屉自身向下滚动，把「关联公司」标题与候选首部带到抽屉顶部留白（top=128）处，绝不滚外层页面
      expect(drawerBody.scrollTop).toBeGreaterThanOrEqual(300)
      expect(fieldItem.getBoundingClientRect().top).toBeLessThanOrEqual(130)
      expect(windowScrollSpy).not.toHaveBeenCalled()
    } finally {
      windowScrollSpy.mockRestore()
    }
  })

  it('useSitePublish 手动直发公司与 retry_risk 契约：mentions/subjects 透传含 []、晚到不覆写手选、未改不传 company_ids、取消重开不丢与切稿隔离', async () => {
    const precheckPayloads: Array<Record<string, unknown>> = []
    const publishPayloads: Array<Record<string, unknown>> = []
    let enrichMode: 'both' | 'empty-subjects' | 'slow' | 'omitted' = 'both'
    let resolveSlowEnrich: ((res: Response) => void) | null = null

    const companyOptions: PublishCompanyOption[] = [
      { id: 101, name: '内蒙古伊利实业集团股份有限公司', word: '伊利', count: 6, primary: true },
      { id: 102, name: '内蒙古蒙牛乳业（集团）股份有限公司', word: '蒙牛', count: 3, primary: false },
    ]

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/foodtalks/publish/meta')) {
        return new Response(
          JSON.stringify({
            categories: [{ key: '53', label: '食品新闻', primary_id: 53, ids: [53] }],
            default_original_category: '52,58',
            default_repost_category: '53',
            reject_reasons: [],
            publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
            target: 'production',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/manual/enrich')) {
        if (enrichMode === 'both') {
          return new Response(
            JSON.stringify({ company_mentions: ['伊利', '蒙牛'], company_subjects: ['伊利'] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (enrichMode === 'empty-subjects') {
          return new Response(
            JSON.stringify({ company_mentions: ['元气森林'], company_subjects: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        if (enrichMode === 'slow') {
          return new Promise<Response>(resolve => {
            resolveSlowEnrich = resolve
          })
        }
        return new Response(JSON.stringify({ summary: '仅摘要' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url.includes('/api/foodtalks/manual/precheck')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>
        precheckPayloads.push(body)
        const serverCompanyIds = Array.isArray(body.company_ids) ? (body.company_ids as number[]) : [101]
        return new Response(
          JSON.stringify({
            can_publish: true,
            blockers: [],
            warnings: [],
            risk_level: 'pass',
            article_check: { status: 'done', fixes: [], issues: [], notes: [] },
            resolved_tags: ['乳品'],
            company_options: companyOptions,
            company_ids: serverCompanyIds,
            unresolved_proofread: 0,
            publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
            category_label: '食品新闻',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/manual/publish')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>
        publishPayloads.push(body)
        return new Response(
          JSON.stringify({
            job_id: 199,
            stage: 'published',
            foodtalks_news_id: 68001,
            article_url: 'https://www.foodtalks.cn/news/68001',
            published_at: '2026-12-25T10:00:00Z',
            can_unpublish: true,
            lifecycle_version: 'l1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('{}', { status: 200 })
    })
    const origFetch = globalThis.fetch
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const mockSite = {
      setTitle: vi.fn(),
      setAuthor: vi.fn(),
      setSummary: vi.fn(),
      setTags: vi.fn(),
      setStrategy: vi.fn(),
      applyPrefill: vi.fn(),
    } as unknown as SiteEditor
    let articleIdVal = 40
    const hookCtl = {
      site: () => mockSite,
      mp: () => null,
      articleSession: () => ({ articleId: articleIdVal, input: { payload: { cover_url: 'https://cdn.example.com/c.jpg' } } }),
      currentArticleUrl: () => '',
      ftCheckActions: () => null,
      copyRichHtml: vi.fn(async () => true),
    } as unknown as EditorController
    const editorUser: CurrentUser = {
      id: 'feishu:fbif:ou_1',
      name: '发稿编辑丙',
      auth_mode: 'feishu',
      role: 'editor',
      capabilities: { feishu_documents: true, rule_admin: false, rule_super_admin: false, agent: false, foodtalks_publish: true },
    }

    let latest!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    function Harness({ articleId }: { articleId: number }) {
      const state = {
        articleId,
        chrome: { view: 'article', title: `测试稿${articleId}`, copy: { tone: 'idle', label: '复制' }, retry: { visible: false, busy: false }, progress: { visible: false }, input: { text: '', links: [] }, formats: [] },
        rule: { state: 'resolved', message: '' },
        site: { meta: { title: `测试稿${articleId}`, author: '', summary: '', tags: ['乳品'] }, strategy: 'original', imported: { kind: 'text', text: `demo-${articleId}` }, collapsed: true, footer: null },
      } as unknown as EditorState
      const toastRef = useRef(vi.fn())
      latest = useSitePublish({ channel: 'ft', user: editorUser, ctl: hookCtl, state, contentRef, scrollRef, toast: toastRef.current })
      return (
        <div ref={scrollRef}>
          <div ref={contentRef} />
        </div>
      )
    }

    try {
      const { rerender } = render(<Harness articleId={39} />)
      contentRef.current!.innerHTML = '<p>伊利与蒙牛正文内容</p>'

      // 1. 稿件 40：enrich 返回 company_mentions 与 company_subjects；普通打开不带 company_ids 和 retry_risk
      articleIdVal = 40
      rerender(<Harness articleId={40} />)
      await waitFor(() => expect(mockSite.applyPrefill).toHaveBeenCalledTimes(1))

      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(precheckPayloads[0].company_mentions).toEqual(['伊利', '蒙牛'])
      expect(precheckPayloads[0].company_subjects).toEqual(['伊利'])
      expect('company_ids' in precheckPayloads[0]).toBe(false)
      expect('retry_risk' in precheckPayloads[0]).toBe(false)
      expect(latest.publishCompanyIds).toEqual([101])

      // 2. 点击「重新检查」带 retry_risk: true；若误传非布尔对象（如点击事件）不带 retry_risk
      await act(async () => {
        await latest.openPublishConfirm(true)
      })
      expect(precheckPayloads[1].retry_risk).toBe(true)
      expect('company_ids' in precheckPayloads[1]).toBe(false)

      await act(async () => {
        await latest.openPublishConfirm({} as unknown as boolean)
      })
      expect('retry_risk' in precheckPayloads[2]).toBe(false)

      // 未修改公司时直接发布：不带 company_ids、不带 retry_risk，但原样带 company_mentions / company_subjects
      await act(async () => {
        await latest.confirmPublish()
      })
      expect('company_ids' in publishPayloads[0]).toBe(false)
      expect('retry_risk' in publishPayloads[0]).toBe(false)
      expect(publishPayloads[0].company_mentions).toEqual(['伊利', '蒙牛'])
      expect(publishPayloads[0].company_subjects).toEqual(['伊利'])

      // 3. 修改公司不重跑预检/风险；取消重开与清空（[]）均透传并不丢选择
      const precheckCountBeforeEdit = precheckPayloads.length
      act(() => {
        latest.setPublishCompanyIds?.([102])
      })
      expect(precheckPayloads.length).toBe(precheckCountBeforeEdit)
      expect(latest.publishCompanyIds).toEqual([102])
      act(() => {
        latest.closePublishConfirm()
      })
      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(precheckPayloads[precheckPayloads.length - 1].company_ids).toEqual([102])
      expect(latest.publishCompanyIds).toEqual([102])

      act(() => {
        latest.setPublishCompanyIds?.([])
        latest.closePublishConfirm()
      })
      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(precheckPayloads[precheckPayloads.length - 1].company_ids).toEqual([])
      expect(latest.publishCompanyIds).toEqual([])
      await act(async () => {
        await latest.confirmPublish()
      })
      expect(publishPayloads[1].company_ids).toEqual([])
      expect('retry_risk' in publishPayloads[1]).toBe(false)

      // 4. 切换稿件 41：enrich 返回 company_subjects: []（明确无主体），完整原样带给 precheck 与 publish；上篇 company_ids 不串稿
      enrichMode = 'empty-subjects'
      articleIdVal = 41
      rerender(<Harness articleId={41} />)
      await waitFor(() => expect(mockSite.applyPrefill).toHaveBeenCalledTimes(2))
      expect(latest.publishCompanyIds).toBeNull()
      await act(async () => {
        await latest.openPublishConfirm()
      })
      const p41 = precheckPayloads[precheckPayloads.length - 1]
      expect(p41.company_mentions).toEqual(['元气森林'])
      expect(p41.company_subjects).toEqual([])
      expect('company_ids' in p41).toBe(false)
      await act(async () => {
        await latest.confirmPublish()
      })
      const pub41 = publishPayloads[publishPayloads.length - 1]
      expect(pub41.company_mentions).toEqual(['元气森林'])
      expect(pub41.company_subjects).toEqual([])
      expect('company_ids' in pub41).toBe(false)

      // 5. 切换稿件 42：慢 enrich 晚于手动修改公司返回，不得覆写手动选择的 company_ids
      enrichMode = 'slow'
      articleIdVal = 42
      rerender(<Harness articleId={42} />)
      await waitFor(() => expect(resolveSlowEnrich).not.toBeNull())
      await act(async () => {
        await latest.openPublishConfirm()
      })
      act(() => {
        latest.setPublishCompanyIds?.([102])
      })
      await act(async () => {
        resolveSlowEnrich?.(
          new Response(JSON.stringify({ company_mentions: ['晚到品牌'], company_subjects: ['晚到主体'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        )
      })
      await waitFor(() => expect(mockSite.applyPrefill).toHaveBeenCalledTimes(3))
      expect(latest.publishCompanyIds).toEqual([102])
      await act(async () => {
        await latest.confirmPublish()
      })
      const pub42 = publishPayloads[publishPayloads.length - 1]
      expect(pub42.company_ids).toEqual([102])
      expect(pub42.company_mentions).toEqual(['晚到品牌'])
      expect(pub42.company_subjects).toEqual(['晚到主体'])

      // 6. 切换稿件 43：enrich 未返回 company_mentions / company_subjects，不加这两个字段
      enrichMode = 'omitted'
      articleIdVal = 43
      rerender(<Harness articleId={43} />)
      await waitFor(() => expect(mockSite.applyPrefill).toHaveBeenCalledTimes(4))
      await act(async () => {
        await latest.openPublishConfirm()
      })
      const p43 = precheckPayloads[precheckPayloads.length - 1]
      expect('company_mentions' in p43).toBe(false)
      expect('company_subjects' in p43).toBe(false)
      expect('company_ids' in p43).toBe(false)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('useSitePublish 自动转载公司契约：不带 mentions/subjects、取消重开与重查不丢选择、候选变更自动收敛、review_version 变更隔离旧选', async () => {
    const precheckPayloads: Array<Record<string, unknown>> = []
    const publishPayloads: Array<Record<string, unknown>> = []
    let precheckRound = 0
    let publishMode: 'error' | 'version-conflict' = 'error'

    const baseJob = {
      job_id: 88,
      stage: 'awaiting_review',
      review_version: 'v1',
      lifecycle_version: 'l1',
      can_edit: true,
      can_publish: true,
      can_reject: true,
      can_unpublish: false,
      source_url: 'https://mp.weixin.qq.com/s/reprint88',
      title: '自动转载公司联调测试',
      summary: '摘要',
      cover_url: 'https://cdn.example.com/c.jpg',
      tags: ['乳品'],
      author: '作者甲',
      source_name: '食业家',
      source_type: 1,
      category_key: '53',
      content_html: '<p>正文内容</p>',
      candidate_images: [],
      risk_level: 'pass',
      article_check: { status: 'done', fixes: [], issues: [], notes: [] },
      has_basis: true,
      publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
    }

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/foodtalks/publish/meta')) {
        return new Response(
          JSON.stringify({
            categories: [{ key: '53', label: '食品新闻', primary_id: 53, ids: [53] }],
            default_original_category: '52,58',
            default_repost_category: '53',
            reject_reasons: [],
            publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
            target: 'production',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/reprints/88/precheck')) {
        precheckRound++
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>
        precheckPayloads.push(body)
        // 第二轮模拟编辑删掉正文中的光明提及，候选不再包含 103
        const opts: PublishCompanyOption[] =
          precheckRound === 2
            ? [
                { id: 101, name: '内蒙古伊利实业集团股份有限公司', word: '伊利', count: 6, primary: true },
                { id: 102, name: '内蒙古蒙牛乳业（集团）股份有限公司', word: '蒙牛', count: 3, primary: false },
              ]
            : [
                { id: 101, name: '内蒙古伊利实业集团股份有限公司', word: '伊利', count: 6, primary: true },
                { id: 102, name: '内蒙古蒙牛乳业（集团）股份有限公司', word: '蒙牛', count: 3, primary: false },
                { id: 103, name: '光明乳业股份有限公司', word: '光明', count: 2, primary: false },
              ]
        return new Response(
          JSON.stringify({
            can_publish: true,
            blockers: [],
            warnings: [],
            risk_level: 'pass',
            article_check: { status: 'done', fixes: [], issues: [], notes: [] },
            resolved_tags: ['乳品'],
            company_options: opts,
            company_ids: [101],
            unresolved_proofread: 0,
            publisher: { id: 'feishu:fbif:ou_1', name: '发稿编辑丙', has_real_name: true },
            category_label: '食品新闻',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/reprints/88/publish')) {
        const body = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>
        publishPayloads.push(body)
        if (publishMode === 'error') {
          return new Response(JSON.stringify({ error: '临时校验未过' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(
          JSON.stringify({ error: '稿件已被他人更新', job: { ...baseJob, review_version: 'v2' } }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/reprints/88')) {
        return new Response(JSON.stringify(baseJob), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 200 })
    })

    const origFetch = globalThis.fetch
    const origUrl = window.location.pathname + window.location.search + window.location.hash
    globalThis.fetch = fetchMock as unknown as typeof fetch
    window.history.replaceState({}, '', '?publish_job=88')

    const mockSite = {
      setTitle: vi.fn(),
      setAuthor: vi.fn(),
      setSummary: vi.fn(),
      setTags: vi.fn(),
      setStrategy: vi.fn(),
      applyPrefill: vi.fn(),
    } as unknown as SiteEditor
    const hookCtl = {
      site: () => mockSite,
      mp: () => null,
      openReprintView: vi.fn(),
      articleSession: () => null,
      currentArticleUrl: () => '',
      ftCheckActions: () => null,
      copyRichHtml: vi.fn(async () => true),
    } as unknown as EditorController
    const editorUser: CurrentUser = {
      id: 'feishu:fbif:ou_1',
      name: '发稿编辑丙',
      auth_mode: 'feishu',
      role: 'editor',
      capabilities: { feishu_documents: true, rule_admin: false, rule_super_admin: false, agent: false, foodtalks_publish: true },
    }

    let latest!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    function ReprintHarness() {
      const state = {
        phase: 'ready',
        chrome: { view: 'article', title: baseJob.title, copy: { tone: 'idle', label: '复制' }, retry: { visible: false, busy: false }, progress: { visible: false }, input: { text: '', links: [] }, formats: [] },
        rule: { state: 'resolved', message: '' },
        site: { meta: { title: baseJob.title, author: baseJob.author, summary: baseJob.summary, tags: baseJob.tags }, strategy: 'repost', imported: { kind: 'link', text: baseJob.source_url }, collapsed: true, footer: null },
      } as unknown as EditorState
      const toastRef = useRef(vi.fn())
      latest = useSitePublish({ channel: 'ft', user: editorUser, ctl: hookCtl, state, contentRef, scrollRef, toast: toastRef.current })
      return (
        <div ref={scrollRef}>
          <div ref={contentRef} />
        </div>
      )
    }

    try {
      render(<ReprintHarness />)
      await waitFor(() => expect(latest.reprint?.job_id).toBe(88))

      // 1. 首次预检：自动转载不带 company_mentions / company_subjects，未修改不带 company_ids，不带 retry_risk
      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect('company_mentions' in precheckPayloads[0]).toBe(false)
      expect('company_subjects' in precheckPayloads[0]).toBe(false)
      expect('company_ids' in precheckPayloads[0]).toBe(false)
      expect('retry_risk' in precheckPayloads[0]).toBe(false)
      expect(latest.publishCompanyIds).toEqual([101])

      // 2. 编辑改为 [101, 103]，取消后点重新检查：透传 company_ids 与 retry_risk，且当 103 退出候选时自动收敛为 [101]
      act(() => {
        latest.setPublishCompanyIds?.([101, 103])
        latest.closePublishConfirm()
      })
      await act(async () => {
        await latest.openPublishConfirm(true)
      })
      expect(precheckPayloads[1].company_ids).toEqual([101, 103])
      expect(precheckPayloads[1].retry_risk).toBe(true)
      expect(latest.publishCompanyIds).toEqual([101])

      // 3. 普通 400 失败保留选择，仍为 [101]；不带 retry_risk
      await act(async () => {
        await latest.confirmPublish()
      })
      expect(publishPayloads[0].company_ids).toEqual([101])
      expect('retry_risk' in publishPayloads[0]).toBe(false)
      expect(latest.publishCompanyIds).toEqual([101])

      // 4. 409 版本冲突返回 review_version='v2'：立即清掉旧 v1 的公司选择，下次预检不带旧 company_ids
      publishMode = 'version-conflict'
      await act(async () => {
        await latest.confirmPublish()
      })
      expect(latest.reprint?.review_version).toBe('v2')
      expect(latest.publishCompanyIds).toBeNull()

      await act(async () => {
        await latest.openPublishConfirm()
      })
      expect(precheckPayloads[2].review_version).toBe('v2')
      expect('company_ids' in precheckPayloads[2]).toBe(false)
    } finally {
      globalThis.fetch = origFetch
      window.history.replaceState({}, '', origUrl || '/')
    }
  })
})
