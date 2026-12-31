import { createRef, useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'

vi.mock('../src/lib/auth', () => ({
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init),
}))

import { useSitePublish, type SitePublishController } from '../src/editor/site-publish'
import { createSiteEditor, type SiteDeps, type SiteEditor, type SiteView } from '../src/editor/site'
import { canChangeBlockLevel } from '../src/editor/SiteBodyEditor'
import { extractBlocksFromSiteContent } from '../src/editor/channel-handoff'
import type { CurrentUser } from '../src/lib/auth'
import type { EditorController, EditorState } from '../src/editor/controller'
import type { EditorKernel, RulePack } from '../src/editor/kernel'
import { kernelFromPublic } from './admin-harness'

const editorUser: CurrentUser = {
  id: 'feishu:fbif:ou_reg',
  name: '测试编辑',
  auth_mode: 'feishu',
  role: 'editor',
  capabilities: {
    feishu_documents: true,
    rule_admin: false,
    rule_super_admin: false,
    agent: false,
    foodtalks_publish: true,
  },
}

const baseChrome = {
  view: 'article',
  copy: { tone: 'idle', label: '复制全文', missing: 0, at: 0 },
  copying: false,
  retry: { visible: false, busy: false },
  formats: ['.docx'],
  progress: { visible: false },
  input: { text: '', links: [] },
}

const baseSiteView: SiteView = {
  meta: { title: '测试标题', author: '作者甲', summary: '摘要', tags: ['乳品'] },
  strategy: 'repost',
  imported: { kind: 'link', text: 'https://mp.weixin.qq.com/s/reg-demo' },
  collapsed: true,
  bodyEdited: false,
  footer: null,
}

describe('FoodTalks 网站轻编辑撤销栈、迟到预填、阻断提示与跨稿失败回滚回归', () => {
  it('1 次改字全撤销归零；30 次改字全撤销归零；31 次改字后撤销 30 次仍保留首改且继续走编辑复制口；撤销后不复活红框', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch

    const copyRichHtml = vi.fn(async () => ({ ok: true, blocked: false, reason: 'copied', message: '' }))
    const fallbackCopy = vi.fn()
    const syncFailedImageMarks = vi.fn()
    let siteBodyEdited = false
    let triggerRerender!: () => void

    const mockSite = {
      setTitle: vi.fn(),
      setAuthor: vi.fn(),
      setSummary: vi.fn(),
      setTags: vi.fn(),
      setStrategy: vi.fn(),
      setBodyEdited: vi.fn((edited: boolean) => {
        siteBodyEdited = edited
        triggerRerender()
      }),
      view: () => ({ ...baseSiteView, bodyEdited: siteBodyEdited }),
    } as unknown as SiteEditor

    const hookCtl = {
      copy: fallbackCopy,
      copyRichHtml,
      syncFailedImageMarks,
      site: () => mockSite,
      mp: () => null,
      switchAccount: vi.fn(),
      articleSession: () => ({ articleId: 501, input: { payload: {} } }),
      currentArticleUrl: () => 'https://mp.weixin.qq.com/s/undo-cap',
      ftCheckActions: () => null,
      setExternalArticleSource: vi.fn(),
    } as unknown as EditorController

    let latestPublish!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()
    const toast = vi.fn()

    function Harness({ tick }: { tick: number }) {
      const state = {
        phase: 'ready',
        bootError: '',
        fatal: '',
        articleId: 501,
        chrome: baseChrome,
        rule: { state: 'resolved', message: '' },
        pasteTargets: [],
        accounts: [],
        variants: [],
        feishu: { capable: true },
        site: { ...baseSiteView, bodyEdited: siteBodyEdited },
      } as unknown as EditorState
      latestPublish = useSitePublish({
        channel: 'ft',
        user: editorUser,
        ctl: hookCtl,
        state,
        contentRef,
        scrollRef,
        toast,
      })
      return (
        <div ref={scrollRef} data-tick={tick}>
          <div ref={contentRef} />
        </div>
      )
    }

    try {
      let tickCount = 0
      const { rerender } = render(<Harness tick={0} />)
      triggerRerender = () => {
        tickCount += 1
        rerender(<Harness tick={tickCount} />)
      }

      const initialHtml = '<p>原始正文</p><figure><img src="https://mmbiz.qpic.cn/mmbiz_jpg/u1/640"></figure>'
      contentRef.current!.innerHTML = initialHtml

      // 1) 改 1 次字后 Cmd+Z 全部撤销：应归零回退到 ctl.copy()，不能被 Effect 4b 锁死
      act(() => {
        const prev = contentRef.current!.innerHTML
        contentRef.current!.querySelector('p')!.textContent = '临时改一字'
        latestPublish.recordInlineEdit(prev, 'text')
      })
      expect(latestPublish.hasBodyEdited).toBe(true)
      expect(siteBodyEdited).toBe(true)

      act(() => {
        expect(latestPublish.undoInlineEdit()).toBe(true)
      })
      expect(latestPublish.hasBodyEdited).toBe(false)
      expect(siteBodyEdited).toBe(false)
      expect(contentRef.current!.textContent).toBe('原始正文')

      await act(async () => {
        await latestPublish.copyCurrentRich()
      })
      expect(fallbackCopy).toHaveBeenCalledTimes(1)
      expect(copyRichHtml).not.toHaveBeenCalled()

      // 2) 连续 30 次编辑（正好不溢出 30 格撤销栈）后全部撤销 30 次：应归零
      for (let i = 1; i <= 30; i += 1) {
        act(() => {
          const prev = contentRef.current!.innerHTML
          contentRef.current!.querySelector('p')!.textContent = `改${i}`
          latestPublish.recordInlineEdit(prev, 'text')
        })
      }
      for (let i = 0; i < 30; i += 1) {
        act(() => {
          expect(latestPublish.undoInlineEdit()).toBe(true)
        })
      }
      expect(latestPublish.undoInlineEdit()).toBe(false)
      expect(contentRef.current!.textContent).toBe('原始正文')
      expect(latestPublish.hasBodyEdited).toBe(false)
      expect(siteBodyEdited).toBe(false)

      // 3) 连续 31 次编辑（第 1 次改字被挤出 30 条撤销栈）后连撤 30 次：
      //    DOM 仍含「首改必保留」，hasBodyEdited 与 site.bodyEdited 必须保持 true，复制走 copyRichHtml
      act(() => {
        const prev = contentRef.current!.innerHTML
        contentRef.current!.querySelector('p')!.textContent = '首改必保留'
        latestPublish.recordInlineEdit(prev, 'text')
      })
      for (let i = 2; i <= 31; i += 1) {
        act(() => {
          const prev = contentRef.current!.innerHTML
          contentRef.current!.querySelector('p')!.textContent = `首改必保留-改${i}`
          latestPublish.recordInlineEdit(prev, 'text')
        })
      }
      let undone = 0
      while (true) {
        let ok = false
        act(() => {
          ok = latestPublish.undoInlineEdit()
        })
        if (!ok) break
        undone += 1
      }
      expect(undone).toBe(30)
      expect(contentRef.current!.textContent).toBe('首改必保留')
      expect(latestPublish.hasBodyEdited).toBe(true)
      expect(siteBodyEdited).toBe(true)

      await act(async () => {
        await latestPublish.copyCurrentRich()
      })
      expect(copyRichHtml).toHaveBeenCalledWith(contentRef.current)

      // 4) 失败态下录下撤销快照，重试成功后撤销不得复活红框、outline-offset 与失败 title
      act(() => {
        const img = contentRef.current!.querySelector('img') as HTMLImageElement
        img.style.outline = '3px solid #ff4d4f'
        img.style.outlineOffset = '-3px'
        img.title = '上传失败 — 点击"重试上传"'
        const prev = contentRef.current!.innerHTML
        contentRef.current!.querySelector('p')!.textContent = '失败态改字'
        latestPublish.recordInlineEdit(prev, 'text')
        // 模拟重试上传成功清掉了实时 DOM 红框
        img.style.removeProperty('outline')
        img.style.removeProperty('outline-offset')
        img.removeAttribute('title')
      })
      act(() => {
        expect(latestPublish.undoInlineEdit()).toBe(true)
      })
      const restoredImg = contentRef.current!.querySelector('img') as HTMLImageElement
      expect(restoredImg.style.outline).toBe('')
      expect(restoredImg.style.outlineOffset).toBe('')
      expect(restoredImg.getAttribute('title')).toBeNull()
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('异步 AI 预填晚到返回不同 source_type 时，若用户已做原地轻编辑，不得改策略触发重排冲掉改字', async () => {
    let resolveEnrich!: (res: Response) => void
    const enrichPromise = new Promise<Response>(r => { resolveEnrich = r })
    const origFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/foodtalks/manual/enrich')) return enrichPromise
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const applyPrefill = vi.fn()
    const setStrategy = vi.fn()
    const setBodyEdited = vi.fn()
    const mockSite = {
      applyPrefill,
      setStrategy,
      setBodyEdited,
      setSummary: vi.fn(),
      setTags: vi.fn(),
      view: () => ({ ...baseSiteView, bodyEdited: true }),
    } as unknown as SiteEditor
    const hookCtl = {
      copy: vi.fn(),
      copyRichHtml: vi.fn(async () => ({ ok: true })),
      site: () => mockSite,
      mp: () => null,
      articleSession: () => ({ articleId: 601, input: { payload: {} } }),
      currentArticleUrl: () => 'https://mp.weixin.qq.com/s/enrich-race',
      ftCheckActions: () => null,
      setExternalArticleSource: vi.fn(),
    } as unknown as EditorController

    let latestPublish!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    function Harness({ articleId }: { articleId: number }) {
      const state = {
        phase: 'ready',
        articleId,
        chrome: baseChrome,
        rule: { state: 'resolved', message: '' },
        pasteTargets: [],
        accounts: [],
        variants: [],
        feishu: { capable: true },
        site: baseSiteView,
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
      const { rerender } = render(<Harness articleId={600} />)
      contentRef.current!.innerHTML = '<p>原始首段</p>'
      rerender(<Harness articleId={601} />)

      // 预填还在途，用户先改字
      act(() => {
        const prev = contentRef.current!.innerHTML
        contentRef.current!.querySelector('p')!.textContent = '用户手改不能被冲掉'
        latestPublish.recordInlineEdit(prev, 'text')
      })

      // 几秒后 enrich 晚到并返回与初始不同的 source_type=0 (original)
      await act(async () => {
        resolveEnrich(new Response(JSON.stringify({ summary: 'AI 摘要', tags: ['乳品'], source_type: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }))
        await enrichPromise
      })
      await waitFor(() => expect(applyPrefill).toHaveBeenCalled())
      const arg = applyPrefill.mock.calls[0][0]
      expect(arg.strategy).toBeUndefined()
      expect(arg.summary).toBe('AI 摘要')
      expect(setStrategy).not.toHaveBeenCalled()
      expect(contentRef.current!.textContent).toBe('用户手改不能被冲掉')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('copyCurrentRich 收到 blocked/stale/clipboard_failed 时：stale 静默、blocked 告警、底层失败不误导手动选中复制', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as unknown as typeof fetch

    const copyRichHtml = vi.fn()
    const toast = vi.fn()
    const hookCtl = {
      copy: vi.fn(),
      copyRichHtml,
      site: () => ({ setBodyEdited: vi.fn() }),
      mp: () => null,
      articleSession: () => ({ articleId: 701, input: { payload: {} } }),
      currentArticleUrl: () => '',
      ftCheckActions: () => null,
      setExternalArticleSource: vi.fn(),
    } as unknown as EditorController

    let latestPublish!: SitePublishController
    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()

    function Harness() {
      const state = {
        phase: 'ready',
        articleId: 701,
        chrome: baseChrome,
        rule: { state: 'resolved', message: '' },
        pasteTargets: [],
        accounts: [],
        variants: [],
        feishu: { capable: true },
        site: { ...baseSiteView, bodyEdited: true },
      } as unknown as EditorState
      latestPublish = useSitePublish({
        channel: 'ft',
        user: editorUser,
        ctl: hookCtl,
        state,
        contentRef,
        scrollRef,
        toast,
      })
      return (
        <div ref={scrollRef}>
          <div ref={contentRef} />
        </div>
      )
    }

    try {
      render(<Harness />)
      contentRef.current!.innerHTML = '<p>改字正文</p>'

      // 1) stale 静默
      copyRichHtml.mockResolvedValueOnce({ ok: false, blocked: true, reason: 'stale', message: '' })
      await act(async () => { await latestPublish.copyCurrentRich() })
      expect(toast).not.toHaveBeenCalled()

      // 2) blocked 弹出警告
      copyRichHtml.mockResolvedValueOnce({ ok: false, blocked: true, reason: 'uploading', message: '网站图片仍在转存，请稍后再复制' })
      await act(async () => { await latestPublish.copyCurrentRich() })
      expect(toast).toHaveBeenCalledWith('网站图片仍在转存，请稍后再复制', 'warning')

      // 3) 剪贴板写入失败：不得提示「手动选中复制」诱导用户把预览 DOM 的微信原图粘进官网
      toast.mockClear()
      copyRichHtml.mockResolvedValueOnce({ ok: false, blocked: false, reason: 'clipboard_failed', message: '复制失败，请重试' })
      await act(async () => { await latestPublish.copyCurrentRich() })
      expect(toast).toHaveBeenCalledWith('复制失败，请重试', 'error')
      expect(toast.mock.calls[0][0]).not.toContain('手动选中复制')
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('跨稿导入失败回滚：A 稿已轻编辑，导入 B 稿中途失败时恢复 A 稿的 bodyEdited 与文章信息，不静默丢失改字标记', async () => {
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
    const k = Object.assign({}, ...(await Promise.all(paths.map(path => kernelFromPublic<object>(path))))) as EditorKernel
    const pack = { id: 'ft-default', channel: 'ft', accountName: 'FoodTalks', previewAccountName: 'FBIF食品饮料创新', variantLabel: '常规资讯' } as unknown as RulePack
    const repost = vi.fn(async () => true)
    const deps: SiteDeps = {
      k,
      pack: () => pack,
      engine: () => ({ setArticleRepost: repost }) as never,
      activeConfig: () => ({ preset: { config: { modules: {} } } }),
      ruleReady: () => true,
      currentUrl: () => '',
      storage: localStorage,
      setChromeTitle: vi.fn(),
      sync: vi.fn(),
      onChange: vi.fn(),
    }
    const site = createSiteEditor(deps)
    site.inputStarted({ source: 'file', file: 'A.docx' })
    site.sessionActivated({ input: { kind: 'docx', payload: 'A正文' }, result: { title: 'A标题' } })
    site.setTitle('A手改标题')
    site.setBodyEdited(true)
    expect(site.view().bodyEdited).toBe(true)

    // 尝试在 bodyEdited=true 时 applyPrefill 切策略：必须被拦下，不触发 setArticleRepost
    site.applyPrefill({ summary: '补全摘要', strategy: 'repost' })
    expect(repost).not.toHaveBeenCalled()
    expect(site.view().meta.summary).toBe('补全摘要')

    // 开始导入 B 稿，但 B 稿解析失败。A 稿一直在预览里，改字标记也一直在
    site.inputStarted({ source: 'file', file: 'B-broken.docx' })
    expect(site.view().bodyEdited).toBe(true)
    expect(typeof site.inputFailed).toBe('function')
    site.inputFailed!()
    expect(site.view().bodyEdited).toBe(true)
    expect(site.view().meta.title).toBe('A手改标题')
  })

  it('带 fbif-site-footer-start 边界注释时：正文含「提示：」不被前端编辑/切渠道/采封面截断，无提示段的真实页脚仍受保护', () => {
    const root = document.createElement('div')
    root.innerHTML = [
      '<p style="text-align: justify;">第一段正文</p>',
      '<p style="text-align: justify;">提示：</p>',
      '<p id="after-tip" style="text-align: justify;">提示后面的正文内容</p>',
      '<figure class="image"><img src="https://cdn.fbif.test/body-after-tip.jpg" /></figure>',
      '<p style="text-align: justify;"><br></p>',
      '<!--fbif-site-footer-start-->',
      '<p id="real-footer" style="text-align: left;">真实拖尾方案Alpha</p>',
      '<p><img src="https://cdn.fbif.test/custom-qr.jpg" /></p>',
      '<!--fbif-preview-footer-->',
    ].join('')

    const afterTip = root.querySelector('#after-tip') as HTMLElement
    const realFooter = root.querySelector('#real-footer') as HTMLElement
    // 1) SiteBodyEditor：正文「提示：」之后的段落必须可编辑，而真实拖尾（即使无「提示：」）必须受保护不可编辑
    expect(canChangeBlockLevel(afterTip, root)).toBe(true)
    expect(canChangeBlockLevel(realFooter, root)).toBe(false)

    // 2) channel-handoff：抽取正文块必须保留「提示：」之后的段落与图片，且停在 fbif-site-footer-start 之前
    const blocks = extractBlocksFromSiteContent(root)
    const texts = blocks
      .map(b => b.text || (b.runs || []).map((r: { text?: string }) => r.text || '').join(''))
      .join('\n')
    const imgs = blocks.filter(b => b.k === 'img').map(b => b.src)
    expect(texts).toContain('提示后面的正文内容')
    expect(texts).not.toContain('真实拖尾方案Alpha')
    expect(imgs).toContain('https://cdn.fbif.test/body-after-tip.jpg')
    expect(imgs).not.toContain('https://cdn.fbif.test/custom-qr.jpg')
  })

  it('useSitePublish 遇 fbif-site-footer-start 时：采正文候选图跨过正文「提示：」、止于真实页脚，发往后端的 content_html 不含内部边界注释', async () => {
    const origFetch = globalThis.fetch
    let capturedEnrichBody: Record<string, unknown> | null = null
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/foodtalks/manual/enrich')) {
        capturedEnrichBody = JSON.parse(String(init?.body || '{}'))
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }) as unknown as typeof fetch

    const hookCtl = {
      copy: vi.fn(),
      copyRichHtml: vi.fn(async () => ({ ok: true })),
      site: () => ({ applyPrefill: vi.fn(), setBodyEdited: vi.fn(), setSummary: vi.fn(), setTags: vi.fn() }),
      mp: () => null,
      articleSession: () => ({ articleId: 801, input: { payload: {} } }),
      currentArticleUrl: () => 'https://mp.weixin.qq.com/s/footer-marker-cover',
      ftCheckActions: () => null,
      setExternalArticleSource: vi.fn(),
    } as unknown as EditorController

    const contentRef = createRef<HTMLDivElement>()
    const scrollRef = createRef<HTMLDivElement>()
    let latestPublish!: SitePublishController

    function Harness({ articleId }: { articleId: number }) {
      const state = {
        phase: 'ready',
        articleId,
        chrome: baseChrome,
        rule: { state: 'resolved', message: '' },
        pasteTargets: [],
        accounts: [],
        variants: [],
        feishu: { capable: true },
        site: baseSiteView,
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
      const { rerender } = render(<Harness articleId={800} />)
      contentRef.current!.innerHTML = [
        '<p style="text-align: justify;">第一段正文</p>',
        '<p style="text-align: justify;">提示：</p>',
        '<figure class="image"><img src="https://cdn.fbif.test/body-after-tip.jpg" /></figure>',
        '<p style="text-align: justify;"><br></p>',
        '<!--fbif-site-footer-start-->',
        '<p><img src="https://cdn.fbif.test/custom-footer-qr.jpg" /></p>',
        '<!--fbif-preview-footer-->',
      ].join('')
      rerender(<Harness articleId={801} />)

      await waitFor(() => expect(capturedEnrichBody).not.toBeNull())
      expect(latestPublish.candidateImages).toContain('https://cdn.fbif.test/body-after-tip.jpg')
      expect(latestPublish.candidateImages).not.toContain('https://cdn.fbif.test/custom-footer-qr.jpg')
      expect(capturedEnrichBody!.candidate_images).toContain('https://cdn.fbif.test/body-after-tip.jpg')
      expect(capturedEnrichBody!.candidate_images).not.toContain('https://cdn.fbif.test/custom-footer-qr.jpg')
      expect(String(capturedEnrichBody!.content_html || '')).not.toContain('fbif-site-footer-start')
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
