import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { AssetsPage } from '../src/admin/AssetsPage'
import { confirmPop, route, sent, serve, renderAdmin } from './admin-harness'
import { rulesDoc, rulesServer } from './admin-rules-fixture'

vi.mock('../src/lib/auth', async () => ({ authFetch: (await import('./admin-harness')).authFetch }))
vi.mock('../src/lib/kernel', async original => ({ ...(await original<object>()), kernel: (await import('./admin-harness')).kernelFromPublic }))

interface SavedAsset {
  id: string
  label: string
  url: string
  scope: string
  tags: string[]
}

let server: ReturnType<typeof rulesServer>

async function open() {
  history.replaceState(null, '', '/admin/assets?account=fbif')
  renderAdmin(<AssetsPage />)
  await screen.findByText('示例二维码', {}, { timeout: 5000 })
}

const row = (label: string) => screen.getByText(label).closest('tr') as HTMLElement
const saveButton = () => screen.getByRole('button', { name: /保存素材库/ }) as HTMLButtonElement
const savedAssets = () => (sent('POST', '/api/rules/admin/presets')[0].body as { config: { modules: { asset_library: { assets: SavedAsset[] } } } }).config.modules.asset_library.assets

beforeEach(async () => {
  server = rulesServer(await rulesDoc())
  serve(server.routes)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('素材库', () => {
  it('列出素材和被谁引用；还在用的不能删', async () => {
    await open()
    expect(within(row('示例标志')).getByText('2 处引用')).toBeTruthy()
    expect((within(row('示例标志')).getByRole('button', { name: '删除示例标志' }) as HTMLButtonElement).disabled).toBe(true)
    expect(within(row('示例二维码')).getByText('没被引用')).toBeTruthy()
    // 列表只写名字，不挂英文代号（真用检查 2026-12-10）
    expect(within(row('示例二维码')).queryByText('demo_qr')).toBeNull()
    expect(saveButton().disabled).toBe(true)
  })

  it('按标签搜', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('搜索素材'), { target: { value: '二维码' } })
    await waitFor(() => expect(screen.queryByText('示例标志')).toBeNull())
    expect(screen.getByText('示例二维码')).toBeTruthy()
  })

  it('删一个没人用的素材再保存：存进规则并应用到账号', async () => {
    await open()
    fireEvent.click(within(row('示例二维码')).getByRole('button', { name: '删除示例二维码' }))
    await confirmPop('删除')
    await waitFor(() => expect(saveButton().disabled).toBe(false))
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1))
    expect(savedAssets().map(a => a.id)).toEqual(['demo_logo'])
    expect(sent('POST', '/api/rules/admin/presets')[0].body).toMatchObject({ id: 'default', base_revision: 2 })
  })

  it('保存等待期间输入的无效链接保留在抽屉，不能进入服务端', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const saveOnServer = server.routes['POST /api/rules/admin/presets']
    route('POST /api/rules/admin/presets', async (body: unknown) => {
      await pending
      return saveOnServer(body)
    })
    await open()
    fireEvent.click(screen.getByRole('button', { name: /添加链接/ }))
    fireEvent.change(await screen.findByLabelText('名称'), { target: { value: '合成素材' } })
    const link = screen.getByLabelText('链接') as HTMLInputElement
    fireEvent.change(link, { target: { value: '/before.png' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('POST', '/api/rules/admin/presets')).toHaveLength(1))
    fireEvent.change(link, { target: { value: '还没输完' } })
    fireEvent.blur(link)
    await act(async () => { finish(); await pending })
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByText(/处没保存/)).toBeNull())
    expect((screen.getByLabelText('链接') as HTMLInputElement).value).toBe('还没输完')
    expect(savedAssets().find(a => a.label === '合成素材')?.url).toBe('/before.png')
    expect(saveButton().disabled).toBe(true)
    fireEvent.change(link, { target: { value: '/after.png' } })
    await waitFor(() => expect(saveButton().disabled).toBe(false))
  })

  it('添加链接：抽屉里填名称和链接，保存后带上', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: /添加链接/ }))
    const drawer = (await screen.findByLabelText('名称')).closest('.lark-drawer') ?? document.body
    fireEvent.change(within(drawer as HTMLElement).getByLabelText('名称'), { target: { value: '活动横幅' } })
    fireEvent.change(within(drawer as HTMLElement).getByLabelText('链接'), { target: { value: 'https://static.foodtalks.cn/image/demo-banner.png' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('POST', '/api/rules/admin/presets')).toHaveLength(1))
    const added = savedAssets().find(a => a.label === '活动横幅')
    expect(added).toMatchObject({ url: 'https://static.foodtalks.cn/image/demo-banner.png', scope: 'fbif' })
  })

  it('上传图片：传到图床，拿回的地址进素材库', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ results: { x: 'https://static.foodtalks.cn/image/uploaded.png' } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await open()
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([137, 80, 78, 71])], '新海报.png', { type: 'image/png' })
    // jsdom 的 File 没有 arrayBuffer，内核上传前要读成 base64
    Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([137, 80, 78, 71]).buffer })
    fireEvent.change(input, { target: { files: [file] } })
    expect(await screen.findByText('新海报')).toBeTruthy()
    expect(String(fetchMock.mock.calls[0]?.[0] ?? '')).toMatch(/api\/oss-upload$/)
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('POST', '/api/rules/admin/presets')).toHaveLength(1))
    expect(savedAssets().find(a => a.label === '新海报')).toMatchObject({ url: 'https://static.foodtalks.cn/image/uploaded.png', tags: ['上传'] })
  })

  it('FoodTalks 常规资讯与什么是系列在「本号和共用」下双向看到同一批 FoodTalks 素材（P1-3）', async () => {
    const doc = await rulesDoc()
    const ftAssets = {
      schema_version: 1,
      assets: [
        { id: 'ft_std_qr', type: 'image', usage: 'qr_group', scope: 'ft-default', label: '常规资讯二维码', url: '/assets/std.png', tags: [] },
        { id: 'ft_legacy_series', type: 'image', usage: 'avatar', scope: 'ft-series', label: '历史系列旧素材', url: '/assets/series.png', tags: [] },
        { id: 'fbif_only', type: 'image', usage: 'avatar', scope: 'fbif', label: '公众号专属素材', url: '/assets/mp.png', tags: [] },
      ],
    }
    doc.presets.push(
      { ...structuredClone(doc.presets[0]), id: 'ft-default-v1', name: 'FoodTalks 常规', channel: 'ft', rule_family: 'foodtalks-site', baseline_id: 'ft-default-v1', config: { ...doc.presets[0].config, modules: { ...doc.presets[0].config.modules, asset_library: ftAssets } } },
      { ...structuredClone(doc.presets[0]), id: 'ft-series-v1', name: 'FoodTalks 系列', channel: 'ft', rule_family: 'foodtalks-site', baseline_id: 'ft-series-v1', config: { ...doc.presets[0].config, modules: { ...doc.presets[0].config.modules, asset_library: ftAssets } } },
    )
    doc.accounts.push(
      { id: 'ft-default', name: 'FoodTalks', active_id: 'ft-default-v1', active_revision: 1 },
      { id: 'ft-series', name: 'FoodTalks·什么是系列', active_id: 'ft-series-v1', active_revision: 1 },
    )
    server = rulesServer(doc)
    serve(server.routes)

    history.replaceState(null, '', '/admin/assets?account=ft-default')
    renderAdmin(<AssetsPage />)
    await screen.findByText('常规资讯二维码', {}, { timeout: 5000 })
    expect(screen.getByText('历史系列旧素材')).toBeTruthy()
    expect(screen.queryByText('公众号专属素材')).toBeNull()
  })
})
