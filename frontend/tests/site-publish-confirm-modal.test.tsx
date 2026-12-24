import { createRef, useRef, useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../src/lib/auth', () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}))

import { postPublishRequest } from '../src/editor/publish-progress'
import { SitePublishModals } from '../src/editor/SitePublishModals'
import type { EditorController, EditorState } from '../src/editor/controller'
import type { SiteEditor, SiteMeta } from '../src/editor/site'
import { useSitePublish, type PublishTagOption, type SitePublishController } from '../src/editor/site-publish'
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
      stream.enqueue(enc.encode('{"step":"checks"}\n'))
      await waitFor(() => expect(step).toHaveBeenCalledWith('checks'))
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

  it('并行检查逐项完成，复查期间收到授权进度不会退回第一步', () => {
    const progress = { start: Date.now(), steps: ['prepare', 'tags', 'risk', 'tags_done'] }
    const publish = makePublish({ progress, isReprintMode: false })
    const { rerender } = render(<SitePublishModals publish={publish} meta={sampleMeta} strategy="original" />)
    expect(screen.getByText('检查正文风险').parentElement?.textContent).toContain('进行中')
    expect(screen.getByText('匹配 FoodTalks 标签').parentElement?.textContent).toContain('已完成')
    expect(screen.queryByText('核对转载授权')).toBeNull()
    expect(screen.queryByRole('button', { name: '确认发布' })).toBeNull()
    const posting = makePublish({ publishing: true, progress: { ...progress, steps: ['prepare', 'checks', 'permission_done', 'duplicates'] } })
    rerender(<SitePublishModals publish={posting} meta={sampleMeta} strategy="repost" />)
    expect(screen.getByText('复查授权和重复稿件').parentElement?.textContent).toContain('进行中')
    expect(screen.getByText('公开文章').parentElement?.textContent).toContain('等待中')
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
})
