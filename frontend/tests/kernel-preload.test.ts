// 2026-12-10 线上开机左栏转好几秒圈：内核模块一层取完才知道下一层，线上每一趟都要过登录入口。
// 现在开机按构建时算好的整张图一次全取（scripts/kernel-graph.mjs、src/lib/kernel.ts preloadKernel），这里守住图要全、地址要和真正去取的一字不差。
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deployedBuild, findDuplicateKernelModules, kernelGraph } from '../scripts/kernel-graph.mjs'
import { ADMIN_KERNEL, AUTH_KERNEL, EDITOR_KERNEL } from '../src/lib/kernel-roots'
import { kernelFromPublic } from './admin-harness'

const JS_DIR = resolve(import.meta.dirname, '../../public/js')
const has = (graph: { path: string; versioned: boolean }[], path: string, versioned: boolean) =>
  graph.some(m => m.path === path && m.versioned === versioned)

describe('开机要取的内核模块图', () => {
  it('编辑页：入口和 + assetQuery 的动态 import 带构建号，静态 import 不带，模板一路找到底', async () => {
    const graph = await kernelGraph(JS_DIR, [AUTH_KERNEL, ...EDITOR_KERNEL, 'templates/fbif.js'])
    for (const root of [AUTH_KERNEL, ...EDITOR_KERNEL]) expect(has(graph, root, true), root).toBe(true)
    expect(has(graph, 'parser.js', true), 'engine.js 开头 await import 的').toBe(true)
    expect(has(graph, 'fetch-timeout.js', false), 'editor-shell.js 静态 import 的').toBe(true)
    expect(has(graph, 'templates/shared/wechat-text.js', true), '模板开头 await import 的').toBe(true)
  })

  it('后台：入口都在', async () => {
    const graph = await kernelGraph(JS_DIR, [AUTH_KERNEL, ...ADMIN_KERNEL])
    for (const root of [AUTH_KERNEL, ...ADMIN_KERNEL]) expect(has(graph, root, true), root).toBe(true)
  })

  it('入口写错了构建就失败，不悄悄少取', async () => {
    await expect(kernelGraph(JS_DIR, ['no-such-module.js'])).rejects.toThrow('js/no-such-module.js')
  })

  it('编辑页和后台的内核模块图都没有重复模块身份（带版本号与不带版本号不并存）', async () => {
    const templates = readdirSync(join(JS_DIR, 'templates'))
      .filter(name => name.endsWith('.js'))
      .map(name => `templates/${name}`)
    const editorGraph = await kernelGraph(JS_DIR, [AUTH_KERNEL, ...EDITOR_KERNEL, ...templates])
    const adminGraph = await kernelGraph(JS_DIR, [AUTH_KERNEL, ...ADMIN_KERNEL])
    expect(findDuplicateKernelModules(editorGraph)).toEqual([])
    expect(findDuplicateKernelModules(adminGraph)).toEqual([])
    expect(
      findDuplicateKernelModules([
        { path: 'site-base.js', versioned: true },
        { path: 'site-base.js', versioned: false },
        { path: 'fetch-timeout.js', versioned: false },
      ]),
    ).toEqual(['site-base.js'])
  })
})

describe('页面挂在哪段路径下', () => {
  afterEach(() => vi.resetModules())

  it('取内核前页面自己读的 <base href>，和内核 site-base.js 认法一样', async () => {
    const { readBase } = await import('../src/lib/kernel')
    const kernel = await kernelFromPublic<{ readBase(doc: unknown): string }>('site-base.js')
    for (const href of [null, '', '/', '/layout/', 'layout/', '/layout', 'https://work.fbif.com/layout/']) {
      const doc = document.implementation.createHTMLDocument('')
      if (href !== null) {
        const base = doc.createElement('base')
        base.setAttribute('href', href)
        doc.head.append(base)
      }
      expect(readBase(doc), String(href)).toBe(kernel.readBase(doc))
    }
    expect(readBase(document)).toBe('/')
  })
})

describe('部署的构建号写进页面', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kernel-build-'))
  const file = (name: string, body: string) => {
    const path = join(dir, name)
    writeFileSync(path, body)
    return path
  }

  it('部署写的 version.json 有构建号就用；本机的 dev、没有文件都不写', () => {
    expect(deployedBuild(file('deployed.json', '{"build":"abc123","commit":"abc123"}'))).toBe('abc123')
    expect(deployedBuild(file('dev.json', '{"build":"dev","commit":"dev"}'))).toBe('')
    expect(deployedBuild(join(dir, 'missing.json'))).toBe('')
  })
})

describe('开机预取', () => {
  afterEach(() => {
    document.head.innerHTML = ''
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('页面写了构建号：不去问 version.json，模块和预览样式按真正去取的地址一次全挂上', async () => {
    document.head.innerHTML = '<meta name="fbif-build" content="abc123">'
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const { preloadKernel } = await import('../src/lib/kernel')
    await preloadKernel({ page: 'editor', channel: 'ft' })
    expect(fetchSpy).not.toHaveBeenCalled()
    const hrefs = (selector: string) => [...document.head.querySelectorAll<HTMLLinkElement>(selector)].map(l => new URL(l.href).pathname + new URL(l.href).search)
    const modules = hrefs('link[rel=modulepreload]')
    expect(modules).toContain('/js/engine.js?v=abc123')
    expect(modules).toContain('/js/fetch-timeout.js')
    expect(hrefs('link[rel=preload][as=style]')).toEqual(['/css/wx-theme.css?v=abc123', '/css/wx-preview.css?v=abc123', '/css/ft-preview.css?v=abc123'])
  })

  it('本机没写构建号：照旧先问 version.json', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"build":"xyz"}'))
    const { preloadKernel } = await import('../src/lib/kernel')
    await preloadKernel({ page: 'admin', section: 'rules' })
    expect(String(fetchSpy.mock.calls[0][0])).toContain('version.json')
    expect([...document.head.querySelectorAll<HTMLLinkElement>('link[rel=modulepreload]')].some(l => l.href.endsWith('/js/auth-session.js?v=xyz'))).toBe(true)
    expect(document.head.querySelector('link[rel=preload][as=style]')).toBeNull()
  })

  it('本机开发（version.json 写 dev）：每次载入换一个新的 dev-时间 构建号，内核不吃浏览器缓存', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"build":"dev"}'))
    const { buildInfo, preloadKernel } = await import('../src/lib/kernel')
    const { buildId } = await buildInfo()
    expect(buildId).toMatch(/^dev-\d+$/)
    await preloadKernel({ page: 'admin', section: 'rules' })
    expect([...document.head.querySelectorAll<HTMLLinkElement>('link[rel=modulepreload]')].some(l => l.href.endsWith(`/js/auth-session.js?v=${buildId}`))).toBe(true)
  })
})
