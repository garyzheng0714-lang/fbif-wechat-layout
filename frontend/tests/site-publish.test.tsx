import { createRef, useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../src/lib/auth', () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}))

import { CopyActions, showFoodTalksCopiedToast } from '../src/editor/CopyActions'
import { CheckCard } from '../src/editor/CheckCard'
import { FOODTALKS_ADMIN_URL } from '../src/editor/paste'
import { predictFeedbackKind } from '../src/editor/EditorFeedbackModal'
import { SiteBodyEditor, clampBubblePosition, convertBlockLevel, flushInlineEdit } from '../src/editor/SiteBodyEditor'
import { SitePanels } from '../src/editor/SitePanel'
import { SitePublishModals } from '../src/editor/SitePublishModals'
import { formatReprintRejectedNote, isValidRejectNote, replacementToHtml, useSitePublish, type SitePublishController } from '../src/editor/site-publish'
import type { CurrentUser } from '../src/lib/auth'
import type { EditorController, EditorState } from '../src/editor/controller'
import type { SiteEditor, SiteView } from '../src/editor/site'

const baseChrome = {
  view: 'article',
  copy: { tone: 'idle', label: '复制全文' },
  copying: false,
  retry: { visible: false, busy: false },
  formats: ['.docx'],
  progress: { visible: false },
  input: { text: '', links: [] },
}

const baseState = {
  chrome: baseChrome,
  rule: { state: 'resolved', message: '' },
  pasteTargets: [],
  accounts: [],
  variants: [],
  feishu: { capable: true },
} as unknown as EditorState

const baseSiteView: SiteView = {
  meta: { title: '益生菌新品发布', author: '作者甲', summary: '摘要内容', tags: ['乳品'] },
  strategy: 'repost',
  imported: { kind: 'link', text: 'https://mp.weixin.qq.com/s/demo' },
  collapsed: true,
  footer: null,
}

const mockSite = {
  setTitle: vi.fn(),
  setAuthor: vi.fn(),
  setSummary: vi.fn(),
  setTags: vi.fn(),
  setStrategy: vi.fn(),
  setPreset: vi.fn(),
  setFooterEnabled: vi.fn(),
  setSegment: vi.fn(),
  setImage: vi.fn(),
  resetImage: vi.fn(),
  setBdCard: vi.fn(),
  moveSegment: vi.fn(),
  expandImport: vi.fn(),
} as unknown as SiteEditor

const mockCtl = {
  copy: vi.fn(),
  site: () => mockSite,
  mp: () => null,
  switchAccount: vi.fn(),
} as unknown as EditorController

function makePublish(overrides: Partial<SitePublishController> = {}): SitePublishController {
  return {
    enabled: true,
    noPermissionForJob: false,
    isReprintMode: false,
    reprintJobId: null,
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
      reject_reasons: [
        { code: 'fact_error', label: '事实错误' },
        { code: 'duplicate', label: '内容重复' },
      ],
      publisher: { id: 'feishu:fbif:ou_1', name: '编辑张三', avatar_url: 'https://img.example.com/a.png', has_real_name: true },
      target: 'production',
    },
    coverUrl: 'https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/c1.png',
    candidateImages: ['https://fbif-gary-img-hz.oss-cn-hangzhou.aliyuncs.com/wechat-layout/c1.png'],
    categoryKey: '53',
    sourceName: '食业家',
    setCoverUrl: vi.fn(),
    uploadCoverFile: vi.fn(),
    coverUploading: false,
    setCategoryKey: vi.fn(),
    setSourceName: vi.fn(),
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
    confirmOpen: false,
    precheck: null,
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

describe('FoodTalks 编辑器顶栏四态', () => {
  it('空态无正文内容：右上角不出现发布和复制按钮（有权限、无权限与公众号一致）', () => {
    const emptyState = { ...baseState, chrome: { ...baseChrome, view: 'empty' } } as unknown as EditorState
    for (const [channel, pub] of [
      ['ft', makePublish({ enabled: true })],
      ['ft', makePublish({ enabled: false })],
      ['mp', null],
    ] as const) {
      const { container, unmount } = render(<CopyActions ctl={mockCtl} state={emptyState} channel={channel} publish={pub} />)
      expect(container.innerHTML).toBe('')
      unmount()
    }
  })

  it('无发稿权限用户：单颗干净的蓝色主按钮复制正文，无下拉箭头且不在顶栏叠外链', () => {
    const copiedState = {
      ...baseState,
      chrome: { ...baseChrome, copy: { tone: 'success', label: '已复制' } },
      pasteTargets: [{ label: '管理后台', url: FOODTALKS_ADMIN_URL }],
    } as unknown as EditorState
    const { container, rerender } = render(<CopyActions ctl={mockCtl} state={baseState} channel="ft" publish={makePublish({ enabled: false })} />)
    expect(container.querySelector('.lark-dropdown-button')).toBeNull()
    expect(screen.getByRole('button', { name: /复制正文/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '更多复制方式' })).toBeNull()
    expect(screen.queryByRole('button', { name: '发布到 FoodTalks' })).toBeNull()
    rerender(<CopyActions ctl={mockCtl} state={copiedState} channel="ft" publish={makePublish({ enabled: false })} />)
    expect(screen.getByRole('button', { name: /已复制正文/ })).toBeTruthy()
    expect(screen.queryByRole('link', { name: /管理后台/ })).toBeNull()
  })

  it('有发稿权限手动贴链接：1 颗组合主按钮发布到 FoodTalks|⌄，下拉只留复制正文（无复制 HTML）', async () => {
    const user = userEvent.setup()
    const pub = makePublish()
    const { container } = render(<CopyActions ctl={mockCtl} state={baseState} channel="ft" publish={pub} />)
    const split = container.querySelector('.lark-dropdown-button.ed-split-primary')
    expect(split).toBeTruthy()
    const pubBtn = screen.getByRole('button', { name: '发布到 FoodTalks' })
    const moreBtn = screen.getByRole('button', { name: '更多复制方式' })
    expect(split?.contains(pubBtn)).toBe(true)
    expect(split?.contains(moreBtn)).toBe(true)
    expect(pubBtn.className).toContain('lark-button--filled')
    expect((pubBtn as HTMLButtonElement).disabled).toBe(false)
    expect(screen.queryByRole('button', { name: /复制全文|复制正文/ })).toBeNull()
    expect(screen.queryByRole('button', { name: '不发' })).toBeNull()
    expect(screen.queryByRole('button', { name: '更多操作' })).toBeNull()

    await user.click(moreBtn)
    const copyItem = await screen.findByRole('menuitem', { name: '复制正文' })
    expect(screen.queryByRole('menuitem', { name: '复制 HTML' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '查看原文' })).toBeNull()
    await user.click(copyItem)
    expect(pub.copyCurrentRich).toHaveBeenCalledOnce()
  })

  it('自动转载待审单：提供不发次按钮与发布组合主按钮，阻断风险只禁发布不禁不发和下拉复制正文', async () => {
    const user = userEvent.setup()
    const pub = makePublish({
      isReprintMode: true,
      reprintJobId: 88,
      hasBlockRisk: true,
      reprint: {
        job_id: 88,
        stage: 'awaiting_review',
        review_version: 'v1',
        lifecycle_version: 'l1',
        can_edit: true,
        can_publish: false,
        can_reject: true,
        can_unpublish: false,
        source_url: 'https://mp.weixin.qq.com/s/reprint88',
        title: '自动转载稿',
        summary: '摘要',
        cover_url: '',
        tags: [],
        author: '',
        source_name: '食业家',
        source_type: 1,
        category_key: '53',
        content_html: '<p>正文</p>',
        candidate_images: [],
        risk_level: 'block',
        article_check: { status: 'done', fixes: [], issues: [], notes: [] },
        has_basis: true,
        publisher: { id: 'feishu:fbif:ou_1', name: '编辑张三', has_real_name: true },
      },
    })
    const { container } = render(<CopyActions ctl={mockCtl} state={baseState} channel="ft" publish={pub} />)
    expect(container.querySelector('.lark-dropdown-button.ed-split-primary')).toBeTruthy()
    const rejectBtn = screen.getByRole('button', { name: '不发' }) as HTMLButtonElement
    expect(rejectBtn.disabled).toBe(false)
    expect(rejectBtn.className).toContain('lark-button--outlined')
    await user.click(rejectBtn)
    expect(pub.openRejectModal).toHaveBeenCalledOnce()

    expect(screen.queryByRole('button', { name: '更多操作' })).toBeNull()
    expect((screen.getByRole('button', { name: '发布到 FoodTalks' }) as HTMLButtonElement).disabled).toBe(true)
    const moreBtn = screen.getByRole('button', { name: '更多复制方式' }) as HTMLButtonElement
    expect(moreBtn.disabled).toBe(false)

    await user.click(moreBtn)
    expect(await screen.findByRole('menuitem', { name: '复制正文' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: '复制 HTML' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: '查看原文' })).toBeNull()
  })

  it('自动转载已标不发终态：收起不发和发布按钮，只留复制正文次按钮', async () => {
    const user = userEvent.setup()
    const pub = makePublish({
      isReprintMode: true,
      reprintJobId: 89,
      reprint: {
        job_id: 89,
        stage: 'rejected',
        review_version: 'v1',
        lifecycle_version: 'l1',
        can_edit: false,
        can_publish: false,
        can_reject: false,
        can_unpublish: false,
        source_url: 'https://mp.weixin.qq.com/s/reprint89',
        title: '已拒稿件',
        summary: '摘要',
        cover_url: '',
        tags: [],
        author: '',
        source_name: '食业家',
        source_type: 1,
        category_key: '53',
        content_html: '<p>正文</p>',
        candidate_images: [],
        risk_level: 'pass',
        article_check: { status: 'done', fixes: [], issues: [], notes: [] },
        has_basis: true,
        reject_note: '昨日快讯已完整报道同一新品发布',
        publisher: { id: 'feishu:fbif:ou_1', name: '编辑张三', has_real_name: true },
      },
    })
    render(<CopyActions ctl={mockCtl} state={baseState} channel="ft" publish={pub} />)
    expect(screen.queryByRole('button', { name: '不发' })).toBeNull()
    expect(screen.queryByRole('button', { name: '发布到 FoodTalks' })).toBeNull()
    const copyBtn = screen.getByRole('button', { name: /复制正文/ })
    await user.click(copyBtn)
    expect(pub.copyCurrentRich).toHaveBeenCalledOnce()
  })

  it('复制正文成功提示条：展示已复制正文并附带打开 FoodTalks 后台有框外链按钮', async () => {
    const close = showFoodTalksCopiedToast()
    try {
      expect(await screen.findByText('已复制正文')).toBeTruthy()
      const link = screen.getByRole('link', { name: /打开 FoodTalks 后台/ }) as HTMLAnchorElement
      expect(link.href).toBe(FOODTALKS_ADMIN_URL)
      expect(link.className).toContain('lark-button--outlined')
    } finally {
      close()
    }
  })

  it('发布成功后：自然切换为查看官网文章外链与 8 小时内下线，不再显示发布按钮', () => {
    render(
      <CopyActions
        ctl={mockCtl}
        state={baseState}
        channel="ft"
        publish={makePublish({ publishedUrl: 'https://www.foodtalks.cn/news/64012', canUnpublish: true })}
      />,
    )
    expect(screen.queryByRole('button', { name: '发布到 FoodTalks' })).toBeNull()
    expect(screen.getByRole('button', { name: '下线' })).toBeTruthy()
    const link = screen.getByRole('link', { name: /查看官网文章/ }) as HTMLAnchorElement
    expect(link.href).toContain('https://www.foodtalks.cn/news/64012')
  })
})

describe('左栏瘦身、AI 校对按需出现与设置折叠', () => {
  it('左栏文章顶部信息只留 4 项（无封面/分类/来源/选稿依据/审核人），AI 校对有问题时出现、零问题隐藏', () => {
    const pubWithFix = makePublish({
      checkState: {
        status: 'done',
        error: '',
        busy: false,
        fixes: [{ wrong: '107CFU/g', correct: '10⁷CFU/g', evidence: '活菌含量 107CFU/g', spot: null, done: false, fixable: true }],
        issues: [],
        notes: [],
        openCount: 1,
      },
      checkActions: {
        retry: vi.fn(),
        fixAll: vi.fn(),
        fix: vi.fn(),
        undo: vi.fn(),
        show: vi.fn(),
        setNotesOpen: vi.fn(),
      },
    })
    const { rerender } = render(<SitePanels ctl={mockCtl} state={baseState} view={baseSiteView} publish={pubWithFix} />)
    expect(screen.getByText('AI 校对')).toBeTruthy()
    expect(screen.getAllByText('107CFU/g').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '更换封面' })).toBeNull()
    expect(screen.queryByText('网站分类')).toBeNull()
    expect(screen.queryByText('来源出处')).toBeNull()
    expect(screen.queryByText('选稿依据')).toBeNull()
    expect(screen.queryByText('责任编辑')).toBeNull()
    expect(screen.queryByText('审核人')).toBeNull()
    // 有文章时排版设置默认折叠成单行
    const settingsToggle = screen.getByRole('button', { name: /排版设置/ })
    expect(settingsToggle.getAttribute('aria-expanded')).toBe('false')

    // AI 校对零错字零风险零待核时自动隐藏不占空间
    const pubClean = makePublish({
      checkState: {
        status: 'done',
        error: '',
        busy: false,
        fixes: [],
        issues: [],
        notes: [],
        openCount: 0,
      },
      checkActions: pubWithFix.checkActions,
    })
    rerender(<SitePanels ctl={mockCtl} state={baseState} view={baseSiteView} publish={pubClean} />)
    expect(screen.queryByText('AI 校对')).toBeNull()
  })

  it('未导入空态时左栏隐藏文章顶部信息、排版设置与底部拖尾，不干扰导入', () => {
    const emptyState = { ...baseState, chrome: { ...baseChrome, view: 'empty' } } as unknown as EditorState
    const { container } = render(<SitePanels ctl={mockCtl} state={emptyState} view={baseSiteView} publish={makePublish()} />)
    expect(container.innerHTML).toBe('')
    expect(screen.queryByRole('region', { name: '文章顶部信息' })).toBeNull()
    expect(screen.queryByRole('button', { name: /排版设置/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /文章底部拖尾/ })).toBeNull()
  })
})

describe('校对结果与待核提示', () => {
  const actions = { show: vi.fn(), fix: vi.fn(), fixAll: vi.fn(), undo: vi.fn(), setNotesOpen: vi.fn() }
  const done = { status: 'done' as const, fixes: [], issues: [], notes: [], openCount: 0, error: '', busy: false }

  it('有待核项或阻断提示时不显示检查通过，确实无问题时才显示', () => {
    const note = { block: false, reason: '请核实统计口径', evidence: '覆盖 100 个城市' }
    const ctl = { ...actions, retry: vi.fn() }
    const { rerender } = render(<CheckCard actions={ctl} check={{ ...done, notes: [note] }} />)
    expect(screen.getByText('待核 1 条')).toBeTruthy()
    expect(screen.queryByText('没发现错误')).toBeNull()
    rerender(<CheckCard actions={ctl} check={done} blockNotice="风险阻断" />)
    expect(screen.queryByText('没发现错误')).toBeNull()
    rerender(<CheckCard actions={ctl} check={done} />)
    expect(screen.getByText('没发现错误')).toBeTruthy()
  })

  it('转载定稿未检查时直接提示人工核对，只有提供重试动作的页面才显示重试', () => {
    const failed = { ...done, status: 'failed' as const, error: '校对未完成，请人工核对全文。' }
    const { rerender } = render(<CheckCard actions={actions} check={failed} hideWhenClean hideTitle />)
    expect(screen.getByText(failed.error)).toBeTruthy()
    expect(screen.queryByText('没发现错误')).toBeNull()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    const retry = vi.fn()
    rerender(<CheckCard actions={{ ...actions, retry }} check={failed} />)
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(retry).toHaveBeenCalledOnce()
  })
})

describe('发布设置与确认弹窗', () => {
  it('弹窗内提供封面/分类/来源就地修改与带头像真名审核人（不再显示责任编辑），有阻断项时禁用确认发布', () => {
    const pub = makePublish({
      confirmOpen: true,
      precheck: {
        can_publish: false,
        blockers: ['FoodTalks 已有同名已发布文章'],
        warnings: ['还有 1 处风险需留意'],
        risk_level: 'warning',
        article_check: { status: 'done', fixes: [], issues: [], notes: [] },
        resolved_tags: ['乳品'],
        unresolved_proofread: 1,
        publisher: { id: 'feishu:fbif:ou_1', name: '编辑张三', avatar_url: 'https://img.example.com/a.png', has_real_name: true },
        category_label: '食品新闻',
      },
    })
    render(<SitePublishModals publish={pub} meta={baseSiteView.meta} strategy="repost" />)
    expect(screen.queryByRole('button', { name: '更换封面' })).toBeNull()
    const coverSlot = screen.getByLabelText(/文章封面/)
    fireEvent.mouseEnter(coverSlot)
    expect(screen.getByRole('button', { name: '更换封面' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '上传文件' })).toBeTruthy()
    expect(screen.getByText('网站分类')).toBeTruthy()
    expect(screen.getByText('来源出处')).toBeTruthy()
    expect(screen.getByText('审核人')).toBeTruthy()
    expect(screen.queryByText('责任编辑')).toBeNull()
    expect(screen.getByText('编辑张三')).toBeTruthy()
    expect(screen.getByText('FoodTalks 已有同名已发布文章')).toBeTruthy()
    expect((screen.getByRole('button', { name: '确认发布' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('不发弹窗：敷衍用语禁用确认不发并提示错误，具体原因可提交', async () => {
    const user = userEvent.setup()
    const pub = makePublish({ isReprintMode: true, rejectOpen: true })
    render(<SitePublishModals publish={pub} meta={baseSiteView.meta} strategy="repost" />)

    const submitBtn = screen.getByRole('button', { name: '确认不发' }) as HTMLButtonElement
    expect(submitBtn.disabled).toBe(true)
    expect(isValidRejectNote('不合适')).toBe(false)
    expect(isValidRejectNote('昨日快讯已报道同一新品')).toBe(true)

    const textarea = screen.getByPlaceholderText(/请写明具体原因/)
    await user.type(textarea, '不合适')
    expect(submitBtn.disabled).toBe(true)
    expect(screen.getByText(/请写明具体原因（最多 300 字/)).toBeTruthy()

    await user.clear(textarea)
    await user.type(textarea, '昨日快讯已完整报道同一新品发布')
    expect(submitBtn.disabled).toBe(false)
    await user.click(submitBtn)
    expect(pub.confirmReject).toHaveBeenCalledWith('', '昨日快讯已完整报道同一新品发布')

    const note = formatReprintRejectedNote(
      {
        reviewed_by_name: '本地测试编辑',
        reviewed_at: '2026-12-22T10:20:00Z',
        reject_reason: 'duplicate',
        reject_note: '昨日快讯已完整报道同一新品发布',
      },
      pub.metaInfo?.reject_reasons,
    )
    expect(note).toContain('本地测试编辑')
    expect(note).toContain('内容重复')
    expect(note).toContain('昨日快讯已完整报道同一新品发布')
  })

  it('已标不发只读态：文章底部拖尾开关与素材选择同步进入禁用只读', () => {
    const viewWithFooter: SiteView = {
      ...baseSiteView,
      meta: { ...baseSiteView.meta, tags: [] },
      footer: {
        editable: true,
        enabled: true,
        presetId: 'default',
        presetOverride: '',
        autoPreset: { id: 'default', name: '常规拖尾' },
        presets: [{ id: 'default', name: '常规拖尾' }],
        missingAssets: [],
        assets: [{ id: 'a1', label: '图一', thumb: 'https://example.com/1.png' }],
        tip: { key: 'tip', label: '出处声明', checked: true, image: null, bdCard: null },
        segments: [
          {
            key: 'qr',
            label: '二维码',
            checked: true,
            image: { value: 'a1', thumb: 'https://example.com/1.png', overridden: true },
            bdCard: null,
          },
        ],
      },
    }
    const pub = makePublish({
      isReprintMode: true,
      reprintJobId: 1003,
      reprint: {
        job_id: 1003,
        stage: 'rejected',
        review_version: 'v1',
        lifecycle_version: 'l1',
        can_edit: false,
        can_publish: false,
        can_reject: false,
        can_unpublish: false,
        source_url: 'https://mp.weixin.qq.com/s/reprint1003',
        title: '已标不发稿件',
        summary: '摘要',
        cover_url: '',
        tags: [],
        author: '',
        source_name: '食品板',
        source_type: 1,
        category_key: '53',
        content_html: '<p>正文</p>',
        candidate_images: [],
        risk_level: 'pass',
        article_check: { status: 'done', fixes: [], issues: [], notes: [] },
        has_basis: true,
        publisher: { id: 'feishu:fbif:ou_1', name: '编辑张三', has_real_name: true },
      },
    })
    render(<SitePanels ctl={mockCtl} state={baseState} view={viewWithFooter} publish={pub} />)
    expect(screen.getByText('无标签')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /文章底部拖尾/ }))
    const switches = screen.getAllByRole('switch')
    expect(switches.length).toBeGreaterThan(0)
    for (const sw of switches) {
      expect((sw as HTMLButtonElement).disabled).toBe(true)
    }
  })
})

describe('Shift Left 上下文智能反馈类型预判', () => {
  it('按报错 / 自动转载 / 手动正文 / 空态自动猜默认反馈类型', () => {
    const errState = { ...baseState, chrome: { ...baseChrome, error: '抓取失败' } } as unknown as EditorState
    expect(predictFeedbackKind('ft', errState, makePublish())).toBe('error')
    expect(predictFeedbackKind('ft', baseState, makePublish({ isReprintMode: true }))).toBe('selection')
    expect(predictFeedbackKind('ft', baseState, makePublish())).toBe('layout')
    const emptyState = { ...baseState, chrome: { ...baseChrome, view: 'empty' } } as unknown as EditorState
    expect(predictFeedbackKind('mp', emptyState, null)).toBe('suggestion')
  })
})

describe('轻编辑与上下标改法转换', () => {
  it('replacementToHtml 把 Unicode 上下标转成标准 <sup>/<sub> 标签', () => {
    expect(replacementToHtml('10⁷CFU/g')).toBe('10<sup>7</sup>CFU/g')
    expect(replacementToHtml('H₂O 与 CO₂')).toBe('H<sub>2</sub>O 与 CO<sub>2</sub>')
  })

  it('点击段落原地进入编辑，失焦记录修改；悬停块浮出删除按钮并可删除', async () => {
    const user = userEvent.setup()
    const onRecordEdit = vi.fn()
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()
    render(
      <div ref={scrollRef}>
        <div ref={contentRef}>
          <p data-testid="source">
            <em>本文为食业家原创，作者：林清，FoodTalks经授权发布。</em>
          </p>
          <p data-testid="p1">第一段正文</p>
          <p data-testid="p2">第二段待删</p>
        </div>
        <SiteBodyEditor enabled contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={onRecordEdit} />
      </div>,
    )

    // 开头斜体来源声明悬停不浮出删除按钮
    const sourceP = screen.getByTestId('source')
    Object.defineProperty(sourceP, 'getBoundingClientRect', {
      value: () => ({ top: 80, left: 100, right: 600, bottom: 104, width: 500, height: 24 }),
    })
    fireEvent.mouseMove(sourceP)
    expect(screen.queryByRole('button', { name: '删除此块' })).toBeNull()

    const p1 = screen.getByTestId('p1')
    expect(p1.contentEditable).not.toBe('true')
    // 只点击进入再失焦未改字：不记录假撤销，且不留下脏属性（contenteditable / 空 class）
    const originalOuterHtml = p1.outerHTML
    fireEvent.click(p1)
    expect(p1.contentEditable).toBe('true')
    fireEvent.focusOut(p1)
    expect(p1.contentEditable).not.toBe('true')
    expect(p1.getAttribute('contenteditable')).toBeNull()
    expect(p1.outerHTML).toBe(originalOuterHtml)
    expect(onRecordEdit).not.toHaveBeenCalled()

    // 真正改字后失焦：记录一次修改并恢复属性
    fireEvent.click(p1)
    expect(p1.contentEditable).toBe('true')
    p1.textContent = '第一段修改后正文'
    fireEvent.focusOut(p1)
    expect(p1.contentEditable).not.toBe('true')
    expect(p1.getAttribute('contenteditable')).toBeNull()
    expect(onRecordEdit).toHaveBeenCalledTimes(1)
    expect(onRecordEdit).toHaveBeenCalledWith(expect.stringContaining('第一段正文'), 'text')

    const p2 = screen.getByTestId('p2')
    Object.defineProperty(p2, 'getBoundingClientRect', {
      value: () => ({ top: 120, left: 100, right: 600, bottom: 150, width: 500, height: 30 }),
    })
    fireEvent.mouseMove(p2)
    const delBtn = await screen.findByRole('button', { name: '删除此块' })
    await user.click(delBtn)
    expect(screen.queryByTestId('p2')).toBeNull()
    expect(onRecordEdit).toHaveBeenCalledWith(expect.stringContaining('第二段待删'), 'delete')
  })

  it('无标题纯文字稿连续修改标题不重复触发 AI 预填，不清空撤销栈与已选封面，删正文图后候选封面同步移除', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/foodtalks/publish/meta')) {
        return new Response(
          JSON.stringify({
            categories: [
              { key: '52,58', label: '独家专栏 / 有料', primary_id: 52, ids: [52, 58], default_for: 0 },
              { key: '53', label: '食品新闻', primary_id: 53, ids: [53], default_for: 1 },
            ],
            default_original_category: '52,58',
            default_repost_category: '53',
            reject_reasons: [],
            publisher: { id: 'feishu:fbif:ou_1', name: '编辑张三', has_real_name: true },
            target: 'production',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.includes('/api/foodtalks/manual/enrich')) {
        return new Response(JSON.stringify({ summary: '自动摘要', tags: ['乳品'], source_type: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response('{}', { status: 200 })
    })
    const origFetch = globalThis.fetch
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const copyRichHtml = vi.fn(async () => true)
    let currentSession: { articleId: number; title: string; input: { payload: Record<string, unknown> } } = {
      articleId: 1,
      title: '',
      input: { payload: { cover_url: 'https://cdn.example.com/orig-cover.jpg' } },
    }
    const hookCtl = {
      ...mockCtl,
      articleSession: () => currentSession,
      currentArticleUrl: () => '',
      ftCheckActions: () => null,
      copyRichHtml,
    } as unknown as EditorController
    const editorUser: CurrentUser = {
      id: 'feishu:fbif:ou_1',
      name: '编辑张三',
      auth_mode: 'feishu',
      role: 'editor',
      capabilities: { feishu_documents: true, rule_admin: false, rule_super_admin: false, agent: false, foodtalks_publish: true },
    }

    let latestPublish!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    function Harness({ title, articleId }: { title: string; articleId: number }) {
      const state = {
        ...baseState,
        articleId,
        chrome: { ...baseChrome, view: 'article', title },
        site: { ...baseSiteView, imported: { kind: 'text', text: '已导入内容' }, meta: { ...baseSiteView.meta, title } },
      } as unknown as EditorState
      const toastRef = useRef(vi.fn())
      latestPublish = useSitePublish({
        channel: 'ft',
        user: editorUser,
        ctl: hookCtl,
        state,
        contentRef,
        scrollRef,
        toast: toastRef.current,
      })
      return (
        <div ref={scrollRef}>
          <div ref={contentRef} />
        </div>
      )
    }

    try {
      const { rerender } = render(<Harness title="" articleId={1} />)
      contentRef.current!.innerHTML =
        '<p>第一段正文</p><figure class="image"><img src="https://cdn.example.com/body-img.jpg" /></figure>'
      // 触发首次带内容的导入
      currentSession = {
        articleId: 2,
        title: '',
        input: { payload: { cover_url: 'https://cdn.example.com/orig-cover.jpg' } },
      }
      rerender(<Harness title="" articleId={2} />)

      const enrichCalls = () => fetchMock.mock.calls.filter(c => String(c[0]).includes('/api/foodtalks/manual/enrich')).length
      await waitFor(() => expect(enrichCalls()).toBe(1))

      // 记录一次轻编辑并手选封面与分类
      act(() => {
        latestPublish.recordInlineEdit('<p>旧正文</p>', 'text')
        latestPublish.setCoverUrl('https://cdn.example.com/custom-cover.jpg')
        latestPublish.setCategoryKey('52,58')
      })
      expect(latestPublish.canUndo).toBe(true)
      expect(latestPublish.candidateImages).toContain('https://cdn.example.com/body-img.jpg')

      // 连续敲 6 个标题字：严禁重发 AI 预填、严禁清空撤销栈或重置封面/分类
      for (const t of ['益', '益生', '益生菌', '益生菌新', '益生菌新品', '益生菌新品发布']) {
        rerender(<Harness title={t} articleId={2} />)
      }
      await new Promise(r => setTimeout(r, 20))
      expect(enrichCalls()).toBe(1)
      expect(latestPublish.canUndo).toBe(true)
      expect(latestPublish.coverUrl).toBe('https://cdn.example.com/custom-cover.jpg')
      expect(latestPublish.categoryKey).toBe('52,58')

      // 实时复制直接传 DOM 节点，不再传字符串重解析整篇 DOM
      await act(async () => {
        await latestPublish.copyCurrentRich()
      })
      expect(copyRichHtml).toHaveBeenCalledWith(contentRef.current)

      // 删除正文中的图片块后，该图立即从候选封面列表中消失，原稿封面仍在
      act(() => {
        const prev = contentRef.current!.innerHTML
        contentRef.current!.querySelector('figure')?.remove()
        latestPublish.recordInlineEdit(prev, 'delete')
      })
      expect(latestPublish.candidateImages).not.toContain('https://cdn.example.com/body-img.jpg')
      expect(latestPublish.candidateImages).toContain('https://cdn.example.com/orig-cover.jpg')

      // 真正换入下一篇无标题稿件（articleId=3）：重新初始化并只触发一次新预填
      currentSession = { articleId: 3, title: '', input: { payload: {} } }
      rerender(<Harness title="" articleId={3} />)
      await waitFor(() => expect(enrichCalls()).toBe(2))
      expect(latestPublish.canUndo).toBe(false)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('选中正文段落可切换大标题/小标题/还原正文，保留链接与行内样式、清掉 mctoc_ id、窄屏收边不挤出，图注与页脚不开放切标题', async () => {
    const user = userEvent.setup()
    const onRecordEdit = vi.fn()
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    const origInnerWidth = window.innerWidth
    const origInnerHeight = window.innerHeight
    const origRangeRect = Range.prototype.getBoundingClientRect
    let mockRect = { top: 180, bottom: 204, left: 4, width: 120, height: 24 }
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 812 })
    Range.prototype.getBoundingClientRect = function () {
      return {
        ...mockRect,
        right: mockRect.left + mockRect.width,
        x: mockRect.left,
        y: mockRect.top,
        toJSON: () => ({}),
      } as DOMRect
    }

    const selectInside = (node: Node, rect: { top: number; bottom: number; left: number; width: number; height: number }) => {
      mockRect = rect
      const range = document.createRange()
      range.selectNodeContents(node)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      fireEvent(document, new Event('selectionchange'))
    }

    try {
      render(
        <div ref={scrollRef}>
          <div ref={contentRef} />
          <SiteBodyEditor enabled contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={onRecordEdit} />
        </div>,
      )
      contentRef.current!.innerHTML = [
        '<p style="text-align: justify;"><em>本文为食业家原创，转载请联系出处。</em></p>',
        '<p style="text-align: justify;"><br></p>',
        '<p style="text-align: justify;">前文正文内容。</p>',
        '<p style="text-align: justify;"><br></p>',
        '<p id="mctoc_old1" style="text-align: justify;">自己做茶，<a href="https://example.com/tea" target="_blank" rel="noopener">零售商</a>做了<strong>10<sup>7</sup></strong>些什么？</p>',
        '<p style="text-align: justify;"><br></p>',
        '<p style="text-align: justify;">后文第一段。</p>',
        '<p style="text-align: justify;"><br></p>',
        '<figure class="image"><img src="https://cdn.example.com/a.jpg" width="600" class="mc-img"><figcaption><p style="text-align: center;"><span style="font-size: 12px; color: #888888;">更多精彩文章</span></p></figcaption></figure>',
        '<p style="text-align: center;"><br></p>',
        '<!--fbif-preview-footer-->',
        '<p style="text-align: justify;">提示：</p>',
        '<div data-block-id="qr"><p>页脚文案</p></div>',
      ].join('')

      const targetP = contentRef.current!.querySelector('#mctoc_old1') as HTMLElement
      fireEvent.click(targetP)
      // 模拟极贴近左边缘的窄屏选区，浮条不得溢出左/右视口
      selectInside(targetP, { top: 180, bottom: 204, left: 4, width: 120, height: 24 })

      const toolbar = await screen.findByRole('toolbar', { name: '文本格式' })
      expect(Number.parseFloat(toolbar.style.left)).toBeGreaterThanOrEqual(8)
      expect(screen.getByRole('button', { name: '正文' }).getAttribute('aria-pressed')).toBe('true')
      expect(screen.getByRole('button', { name: '大标题' }).getAttribute('aria-pressed')).toBe('false')
      expect(screen.getByRole('button', { name: '小标题' }).getAttribute('aria-pressed')).toBe('false')

      // 1. 切大标题 -> h2，保留链接/strong/sup，清掉旧 mctoc_ id，收掉紧跟的空行
      await user.click(screen.getByRole('button', { name: '大标题' }))
      const h2 = contentRef.current!.querySelector('h2') as HTMLElement
      expect(h2).toBeTruthy()
      expect(h2.getAttribute('id')).toBeNull()
      expect(h2.style.textAlign).toBe('justify')
      expect(h2.querySelector('a')?.getAttribute('href')).toBe('https://example.com/tea')
      expect(h2.querySelector('strong')?.textContent).toBe('107')
      expect(h2.querySelector('sup')?.textContent).toBe('7')
      expect(h2.nextElementSibling?.textContent).toBe('后文第一段。')
      expect(onRecordEdit).toHaveBeenCalledTimes(1)
      expect(onRecordEdit.mock.calls[0][0]).not.toContain('contenteditable')
      expect(onRecordEdit.mock.calls[0][0]).not.toContain('ed-inline-editing')

      // 2. 切小标题 -> h3，段前段后紧贴，保留文字/链接/行内样式
      await user.click(screen.getByRole('button', { name: '小标题' }))
      const h3 = contentRef.current!.querySelector('h3') as HTMLElement
      expect(h3).toBeTruthy()
      expect(contentRef.current!.querySelector('h2')).toBeNull()
      expect(h3.querySelector('a')?.getAttribute('href')).toBe('https://example.com/tea')
      expect(h3.previousElementSibling?.textContent).toBe('前文正文内容。')
      expect(h3.nextElementSibling?.textContent).toBe('后文第一段。')

      // 3. 还原正文 -> p，恢复标准前后段间空行且保留全部行内内容
      await user.click(screen.getByRole('button', { name: '正文' }))
      expect(contentRef.current!.querySelector('h3')).toBeNull()
      const restoredP = Array.from(contentRef.current!.querySelectorAll('p')).find(p => p.textContent?.includes('自己做茶'))!
      expect(restoredP).toBeTruthy()
      expect(restoredP.style.textAlign).toBe('justify')
      expect(restoredP.querySelector('a')?.getAttribute('href')).toBe('https://example.com/tea')
      expect(restoredP.querySelector('sup')?.textContent).toBe('7')
      expect(restoredP.previousElementSibling?.innerHTML).toBe('<br>')
      expect(restoredP.nextElementSibling?.innerHTML).toBe('<br>')

      // 失焦收口不残留脏属性
      flushInlineEdit(contentRef.current)
      expect(contentRef.current!.innerHTML).not.toContain('contenteditable')
      expect(contentRef.current!.innerHTML).not.toContain('ed-inline-editing')

      // 4. 选中图注文字：只显示加粗/上标/下标，绝不出现大标题/小标题/正文，且程序调用 convertBlockLevel 也拒绝转换
      const capP = contentRef.current!.querySelector('figcaption p') as HTMLElement
      fireEvent.click(capP)
      selectInside(capP, { top: 260, bottom: 280, left: 320, width: 60, height: 20 })
      const capToolbar = await screen.findByRole('toolbar', { name: '文本格式' })
      expect(Number.parseFloat(capToolbar.style.left)).toBeGreaterThanOrEqual(8)
      expect(screen.queryByRole('button', { name: '大标题' })).toBeNull()
      expect(screen.queryByRole('button', { name: '小标题' })).toBeNull()
      expect(screen.queryByRole('button', { name: '正文' })).toBeNull()
      expect(screen.getByRole('button', { name: '加粗' })).toBeTruthy()
      expect(convertBlockLevel(capP, 'h2', contentRef.current!)).toBeNull()
      expect(convertBlockLevel(contentRef.current!.querySelector('[data-block-id="qr"] p')!, 'h2', contentRef.current!)).toBeNull()
      expect(convertBlockLevel(contentRef.current!.querySelector('figure')!, 'h2', contentRef.current!)).toBeNull()
    } finally {
      window.getSelection()?.removeAllRanges()
      Range.prototype.getBoundingClientRect = origRangeRect
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
    }
  })

  it('删除图片下方图注“更多精彩文章”后自动清理空壳与空 figcaption，保留图片、正文换行、后文与稿件尾部有意空行', () => {
    const onRecordEdit = vi.fn()
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    render(
      <div ref={scrollRef}>
        <div ref={contentRef} />
        <SiteBodyEditor enabled contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={onRecordEdit} />
      </div>,
    )

    contentRef.current!.innerHTML = [
      '<p style="text-align: justify;">第一行<br>第二行</p>',
      '<p style="text-align: justify;"><br></p>',
      '<figure class="image"><img src="https://cdn.example.com/photo.jpg" width="600" class="mc-img"><figcaption><p style="text-align: center;"><span style="font-size: 12px; color: #888888;">更多精彩文章</span></p></figcaption></figure>',
      '<p style="text-align: center;"><br></p>',
      '<p style="text-align: justify;">后文第一段不能被误删。</p>',
      '<p style="text-align: justify;"><br></p>',
      '<p style="text-align: justify;">尾段</p>',
      '<p style="text-align: justify;"><br></p>',
      '<p style="text-align: justify;"><br></p>',
    ].join('')

    // 1. 选中图注删空（模拟浏览器 contenteditable 留下的 <span><br></span>）后失焦：空 p 与 figcaption 彻底消失
    const capP = contentRef.current!.querySelector('figcaption p') as HTMLElement
    fireEvent.click(capP)
    capP.innerHTML = '<span style="font-size: 12px; color: #888888;"><br></span>'
    fireEvent.focusOut(capP)

    expect(contentRef.current!.querySelector('figure img')?.getAttribute('src')).toBe('https://cdn.example.com/photo.jpg')
    expect(contentRef.current!.querySelector('figcaption')).toBeNull()
    const fig = contentRef.current!.querySelector('figure')!
    // 图后只留 1 个常规段距空行，不残留居中空壳，不误删后文与尾部多行空段
    expect(fig.nextElementSibling?.tagName).toBe('P')
    expect((fig.nextElementSibling as HTMLElement).style.textAlign).toBe('justify')
    expect(fig.nextElementSibling?.innerHTML).toBe('<br>')
    expect(fig.nextElementSibling?.nextElementSibling?.textContent).toBe('后文第一段不能被误删。')
    const tailPs = Array.from(contentRef.current!.children).slice(-2)
    expect(tailPs.map(n => n.innerHTML)).toEqual(['<br>', '<br>'])
    expect(onRecordEdit).toHaveBeenCalledWith(expect.stringContaining('更多精彩文章'), 'delete')

    // 2. 正文含 <br> 正常换行编辑失焦后保留换行不被误删
    const multilineP = contentRef.current!.children[0] as HTMLElement
    fireEvent.click(multilineP)
    multilineP.innerHTML = '第一行改字<br>第二行'
    fireEvent.focusOut(multilineP)
    expect(multilineP.innerHTML).toBe('第一行改字<br>第二行')

    // 3. 多行图注清空第一行只删该行，第二行仍保留；清空第二行后按退格立刻清掉 figcaption 空壳
    contentRef.current!.innerHTML =
      '<figure class="image"><img src="https://cdn.example.com/p2.jpg" class="mc-img"><figcaption><p style="text-align: center;">第一行图注</p><p style="text-align: center;">图片来源：官方</p></figcaption></figure><p style="text-align: justify;">后文</p>'
    const [cap1, cap2] = Array.from(contentRef.current!.querySelectorAll<HTMLElement>('figcaption p'))
    fireEvent.click(cap1)
    cap1.innerHTML = '<br>'
    fireEvent.focusOut(cap1)
    expect(contentRef.current!.querySelectorAll('figcaption p').length).toBe(1)
    expect(contentRef.current!.querySelector('figcaption')?.textContent).toBe('图片来源：官方')

    fireEvent.click(cap2)
    cap2.innerHTML = '&nbsp;'
    fireEvent.keyDown(cap2, { key: 'Backspace' })
    expect(contentRef.current!.querySelector('figcaption')).toBeNull()
    expect(contentRef.current!.querySelector('figure img')?.getAttribute('src')).toBe('https://cdn.example.com/p2.jpg')
    expect(contentRef.current!.textContent).toBe('后文')

    // 4. 整段清空后未先失焦直接触发保存/复制收口（flushInlineEdit）：同样清干净空壳与脏属性
    contentRef.current!.innerHTML =
      '<figure class="image"><img src="https://cdn.example.com/p3.jpg" class="mc-img"><figcaption>直接文字图注</figcaption></figure><p>后文</p>'
    const directCap = contentRef.current!.querySelector('figcaption') as HTMLElement
    fireEvent.click(directCap)
    directCap.innerHTML = ''
    flushInlineEdit(contentRef.current)
    expect(contentRef.current!.querySelector('figcaption')).toBeNull()
    expect(contentRef.current!.innerHTML).not.toContain('contenteditable')
    expect(contentRef.current!.querySelector('figure img')).toBeTruthy()
  })

  it('恢复带 bodyEdited 的手动草稿后，复制正文仍读取编辑后的 DOM（含大标题与删图注结果）而非旧缓存', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    const copyRichHtml = vi.fn(async () => true)
    const fallbackCopy = vi.fn()
    const setBodyEdited = vi.fn()
    const hookCtl = {
      ...mockCtl,
      copy: fallbackCopy,
      copyRichHtml,
      site: () => ({ ...mockSite, setBodyEdited }),
      articleSession: () => ({ articleId: 99, input: { payload: {} } }),
      currentArticleUrl: () => '',
      ftCheckActions: () => null,
    } as unknown as EditorController
    const editorUser: CurrentUser = {
      id: 'feishu:fbif:ou_1',
      name: '编辑张三',
      auth_mode: 'feishu',
      role: 'editor',
      capabilities: { feishu_documents: true, rule_admin: false, rule_super_admin: false, agent: false, foodtalks_publish: true },
    }
    let latestPublish!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()
    function Harness() {
      const state = {
        ...baseState,
        articleId: 99,
        site: { ...baseSiteView, bodyEdited: true },
      } as unknown as EditorState
      const toastRef = useRef(vi.fn())
      latestPublish = useSitePublish({ channel: 'ft', user: editorUser, ctl: hookCtl, state, contentRef, scrollRef, toast: toastRef.current })
      return (
        <div ref={scrollRef}>
          <div ref={contentRef} />
        </div>
      )
    }
    try {
      render(<Harness />)
      contentRef.current!.innerHTML = '<h2 style="text-align: justify;">改好的大标题</h2><figure class="image"><img src="https://cdn.example.com/a.jpg" /></figure>'
      expect(latestPublish.hasBodyEdited).toBe(true)
      await act(async () => {
        await latestPublish.copyCurrentRich()
      })
      expect(copyRichHtml).toHaveBeenCalledWith(contentRef.current)
      expect(fallbackCopy).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('选字格式条水平定位限制在预览滚动区可见内侧，两边与滚动条轨道留空，不遮挡左栏滚动条并兼顾手机与宽度不足', async () => {
    const onRecordEdit = vi.fn()
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    const origInnerWidth = window.innerWidth
    const origInnerHeight = window.innerHeight
    const origRangeRect = Range.prototype.getBoundingClientRect
    let mockRect = { top: 200, bottom: 224, left: 400, width: 225, height: 24 }

    const makeDomRect = (r: { left: number; top: number; width: number; height: number }): DOMRect =>
      ({
        ...r,
        right: r.left + r.width,
        bottom: r.top + r.height,
        x: r.left,
        y: r.top,
        toJSON: () => ({}),
      }) as DOMRect

    const mockScrollBox = (
      el: HTMLElement,
      box: { left: number; top: number; width: number; height: number; clientLeft?: number; clientWidth: number; clientHeight: number; scrollHeight: number },
    ) => {
      Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => makeDomRect(box),
      })
      Object.defineProperty(el, 'clientLeft', { configurable: true, value: box.clientLeft ?? 0 })
      Object.defineProperty(el, 'clientWidth', { configurable: true, value: box.clientWidth })
      Object.defineProperty(el, 'clientHeight', { configurable: true, value: box.clientHeight })
      Object.defineProperty(el, 'scrollHeight', { configurable: true, value: box.scrollHeight })
    }

    Range.prototype.getBoundingClientRect = function () {
      return makeDomRect(mockRect)
    }

    const selectInside = (node: Node, rect: { top: number; bottom: number; left: number; width: number; height: number }) => {
      mockRect = rect
      const range = document.createRange()
      range.selectNodeContents(node)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(range)
      fireEvent(document, new Event('selectionchange'))
    }

    try {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 760 })

      render(
        <div ref={scrollRef}>
          <div ref={contentRef} />
          <SiteBodyEditor enabled contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={onRecordEdit} />
        </div>,
      )
      contentRef.current!.innerHTML = '<p data-testid="body-p" style="text-align: justify;">1000x760 桌面选字位置实测回归正文段落。</p>'

      const scrollEl = scrollRef.current!
      const bodyP = screen.getByTestId('body-p')

      // 1. 1000×760 桌面端：左栏占 0..360（滚动条约在 x=355），右侧预览滚区 360..1000，含 15px 经典右侧滚动条（clientWidth=625）
      mockScrollBox(scrollEl, {
        left: 360,
        top: 56,
        width: 640,
        height: 704,
        clientWidth: 625,
        clientHeight: 704,
        scrollHeight: 1800,
      })

      // 贴近预览区左侧选字（此前居中算出 x=345..680 遮住左栏 x=355 滚动条）
      fireEvent.click(bodyP)
      selectInside(bodyP, { top: 200, bottom: 224, left: 400, width: 225, height: 24 })
      const toolbar = await screen.findByRole('toolbar', { name: '文本格式' })
      const leftOnLeftSel = Number.parseFloat(toolbar.style.left)
      expect(leftOnLeftSel).toBeGreaterThanOrEqual(372)
      expect(Number.parseFloat(toolbar.style.maxWidth)).toBe(601)

      // 贴近预览区右侧选字：右边缘与 15px 经典滚动条轨道（x=985..1000）之间留出 >=12px 空隙
      selectInside(bodyP, { top: 200, bottom: 224, left: 860, width: 100, height: 24 })
      const leftOnRightSel = Number.parseFloat(toolbar.style.left)
      expect(leftOnRightSel + 276).toBeLessThanOrEqual(973)

      // 精确验证紧凑单行 276px 浮条宽度在左右两侧及动态左栏宽度（如左栏 420px）下均严格贴预览区可见内侧，不硬编码左栏宽度
      const exactLeft = clampBubblePosition({ top: 200, bottom: 224, left: 400, width: 225 }, 276, 36, scrollEl)
      expect(exactLeft.left).toBe(375)
      expect(exactLeft.left + 276).toBeLessThanOrEqual(973)

      const exactRight = clampBubblePosition({ top: 200, bottom: 224, left: 860, width: 100 }, 276, 36, scrollEl)
      expect(exactRight.left + 276).toBeLessThanOrEqual(973)

      // 2. macOS 覆盖式滚动条（clientWidth 等于 width 但 scrollHeight > clientHeight）：右侧额外预留轨道空隙
      mockScrollBox(scrollEl, {
        left: 360,
        top: 56,
        width: 640,
        height: 704,
        clientWidth: 640,
        clientHeight: 704,
        scrollHeight: 1800,
      })
      const overlayRight = clampBubblePosition({ top: 200, bottom: 224, left: 880, width: 100 }, 335, 34, scrollEl)
      expect(overlayRight.left + 335).toBeLessThanOrEqual(976)
      expect(overlayRight.maxWidth).toBe(604)

      // 3. 动态变化的左栏/预览起始位置（如 420px）：随 scrollEl 实测左边界移动，无硬编码 360
      mockScrollBox(scrollEl, {
        left: 420,
        top: 56,
        width: 580,
        height: 704,
        clientWidth: 565,
        clientHeight: 704,
        scrollHeight: 1400,
      })
      const shifted = clampBubblePosition({ top: 200, bottom: 224, left: 440, width: 120 }, 335, 34, scrollEl)
      expect(shifted.left).toBe(432)
      expect(shifted.maxWidth).toBe(541)

      // 4. 预览区宽度不足（例如窄桌面窗口下右侧预览仅 280px，含 15px 滚动条）：下调 maxWidth 促使折行，不越左栏也不压右轨
      mockScrollBox(scrollEl, {
        left: 360,
        top: 56,
        width: 280,
        height: 704,
        clientWidth: 265,
        clientHeight: 704,
        scrollHeight: 1400,
      })
      selectInside(bodyP, { top: 200, bottom: 224, left: 380, width: 120, height: 24 })
      expect(Number.parseFloat(toolbar.style.left)).toBe(368)
      expect(Number.parseFloat(toolbar.style.maxWidth)).toBe(249)
      const wrappedNarrow = clampBubblePosition({ top: 200, bottom: 224, left: 380, width: 120 }, 210, 64, scrollEl)
      expect(wrappedNarrow.left).toBeGreaterThanOrEqual(368)
      expect(wrappedNarrow.left + 210).toBeLessThanOrEqual(617)

      // 5. 手机窄屏（375×812 与极窄 320×568）：不遮底栏、不溢左右并预留覆盖式滚动条轨道空隙
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 812 })
      mockScrollBox(scrollEl, {
        left: 0,
        top: 52,
        width: 375,
        height: 698,
        clientWidth: 375,
        clientHeight: 698,
        scrollHeight: 1600,
      })
      const mobile375 = clampBubblePosition({ top: 710, bottom: 734, left: 16, width: 80 }, 335, 34, scrollEl)
      expect(mobile375.left).toBe(8)
      expect(mobile375.maxWidth).toBe(347)
      expect(mobile375.left + 335).toBeLessThanOrEqual(355)
      expect(mobile375.top + 34).toBeLessThanOrEqual(742)

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 568 })
      mockScrollBox(scrollEl, {
        left: 0,
        top: 52,
        width: 320,
        height: 456,
        clientWidth: 320,
        clientHeight: 456,
        scrollHeight: 1200,
      })
      const mobile320 = clampBubblePosition({ top: 180, bottom: 204, left: 12, width: 90 }, 276, 36, scrollEl)
      expect(mobile320.left).toBe(8)
      expect(mobile320.maxWidth).toBe(292)
      expect(mobile320.left + 276).toBeLessThanOrEqual(300)
      expect(mobile320.left + mobile320.maxWidth).toBeLessThanOrEqual(300)
    } finally {
      window.getSelection()?.removeAllRanges()
      Range.prototype.getBoundingClientRect = origRangeRect
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: origInnerHeight })
    }
  })
})
