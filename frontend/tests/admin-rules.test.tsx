import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { RulesPage } from '../src/admin/RulesPage'
import { loadAdminKernel } from '../src/admin/kernel'
import { onRulesChanged } from '../src/lib/rule-events'
import { navigate } from '../src/lib/route'
import { chooseOption, confirmPop, route, sent, serve, renderAdmin } from './admin-harness'
import { rulesDoc, rulesServer } from './admin-rules-fixture'

vi.mock('../src/lib/auth', async () => ({ authFetch: (await import('./admin-harness')).authFetch }))
vi.mock('../src/lib/kernel', async original => ({ ...(await original<object>()), kernel: (await import('./admin-harness')).kernelFromPublic }))

let server: ReturnType<typeof rulesServer>

async function open(account = 'fbif') {
  history.replaceState(null, '', `/admin/rules?account=${account}`)
  const page = renderAdmin(<RulesPage />)
  await screen.findByLabelText('规则名称', {}, { timeout: 5000 })
  return page
}

const saveButton = () => screen.getByRole('button', { name: /保存并应用/ }) as HTMLButtonElement
const ruleSelect = () => document.querySelector('.admin-rule-select [role="combobox"]') as HTMLElement

beforeAll(async () => { await loadAdminKernel() }, 30000)
beforeEach(async () => {
  server = rulesServer(await rulesDoc())
  serve(server.routes)
})

describe('排版规则', () => {
  it('系列账号编辑单套页脚只改本规则，新建用系列原始素材，并保留账号专有配置', async () => {
    const doc = await rulesDoc()
    const original = doc.presets[0]
    const series = (id: string, name: string, image: string) => ({
      ...structuredClone(original), id, name, rule_family: 'foodtalks-series', baseline_id: 'series-base',
      config: { ...original.config, modules: { ...structuredClone(original.config.modules),
        bottom_blocks: { schema_version: 1, enabled: true, order: [], blocks: {}, gap: 'blank_line' },
        ft_series_materials: { cards: { example: image } },
      } },
    })
    doc.presets.push(series('series-base', '系列原始规则', '/assets/example/base.jpg'), series('series-edited', '系列在用规则', '/assets/example/edited.jpg'))
    doc.accounts.push({ id: 'foodtalks-series', name: 'FoodTalks什么是系列', active_id: 'series-edited', active_revision: 1 })
    server = rulesServer(doc)
    serve(server.routes)
    await open('foodtalks-series')
    expect((screen.getByLabelText('规则名称') as HTMLInputElement).value).toBe('系列在用规则')
    fireEvent.click(screen.getByText('页脚默认结构'))
    fireEvent.click(screen.getByRole('switch', { name: '模块间默认空行' }))
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1))
    const edited = server.doc().presets.find((item: { id: string }) => item.id === 'series-edited')
    expect(edited.config.modules.bottom_blocks).toMatchObject({ schema_version: 1, gap: 'none' })
    expect(edited.config.modules.ft_series_materials.cards.example).toBe('/assets/example/edited.jpg')
    expect(edited.config.modules).not.toHaveProperty('fbif_footer')

    const add = screen.getByRole('button', { name: '新建规则' }) as HTMLButtonElement
    await waitFor(() => expect(add.disabled).toBe(false))
    fireEvent.click(add)
    await waitFor(() => expect((screen.getByLabelText('规则名称') as HTMLInputElement).value).toBe('新规则'))
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(2))
    const current = server.doc()
    const id = current.accounts.find((a: { id: string }) => a.id === 'foodtalks-series').active_id
    const fresh = current.presets.find((p: { id: string }) => p.id === id)
    expect(fresh.baseline_id).toBe('series-base')
    expect(fresh.config.modules.bottom_blocks.gap).toBe('blank_line')
    expect(fresh.config.modules.ft_series_materials.cards.example).toBe('/assets/example/base.jpg')
  }, 15000)

  it('只调整转载底部顺序，原创照旧，保存时不带单套结构遗留的字段', async () => {
    const doc = await rulesDoc()
    const blocks = doc.presets[0].config.modules.bottom_blocks
    blocks.presets.push({ ...structuredClone(blocks.presets[0]), id: 'repost', name: '转载' })
    Object.assign(blocks, { order: ['old'], blocks: { old: {} }, gap: 'blank_line' })
    server = rulesServer(doc)
    serve(server.routes)
    await open()
    fireEvent.click(screen.getByText('页脚默认结构'))
    fireEvent.click(screen.getByText('转载'))
    fireEvent.click(screen.getByLabelText('下移提示标题'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1))
    const saved = server.doc().presets[0].config.modules.bottom_blocks
    expect(saved.presets.map((p: { order: string[] }) => p.order)).toEqual([
      ['tip_title', 'sp1', 'byline'], ['sp1', 'tip_title', 'byline'],
    ])
    for (const field of ['blocks', 'order', 'gap']) expect(saved).not.toHaveProperty(field)
  })

  it('非 FBIF 账号启用空的文章默认方案时创建普通作者，保存后不带 Mote 规则', async () => {
    await open('wowfood')
    fireEvent.click(screen.getByText('文章默认方案'))
    const toggle = screen.getByRole('switch', { name: '启用文章默认方案' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1))
    expect(server.doc().presets[0].config.modules.article_footer_defaults).toMatchObject({
      enabled: true, profiles: [{ id: 'author_default', name: '新作者默认' }],
    })
  })

  it.each(['手改标题', '下移', '删除'])('抓取默认推荐时%s，旧回包不能覆盖新标题、次序或下一张卡', async operation => {
    const k = await loadAdminKernel()
    let reply!: (value: { title: string }) => void
    const pending = new Promise<{ title: string }>(resolve => { reply = resolve })
    const fetchMeta = vi.spyOn(k, 'fetchMoreArticleMetaCached').mockReturnValue(pending)
    try {
      await open()
      fireEvent.click(screen.getByText('更多文章', { selector: 'button, button *' }))
      const titles = screen.getAllByLabelText('标题') as HTMLInputElement[]
      const original = titles.map(field => field.value)
      let expected = [...original]
      fireEvent.click(screen.getAllByText('抓取标题和图片')[0].closest('button')!)
      expect(fetchMeta).toHaveBeenCalledTimes(1)
      if (operation === '手改标题') {
        expected[0] = '编辑刚刚改好的标题'
        fireEvent.change(titles[0], { target: { value: expected[0] } })
      } else if (operation === '下移') {
        expected = [original[1], original[0], ...original.slice(2)]
        fireEvent.click(screen.getAllByLabelText('下移')[0])
      } else {
        expected = original.slice(1)
        fireEvent.click(screen.getAllByLabelText('删除这篇')[0])
        await confirmPop('删除')
      }
      await act(async () => { reply({ title: '延迟返回的标题' }); await pending })
      expect(screen.getAllByLabelText('标题').map(field => (field as HTMLInputElement).value)).toEqual(expected)
    } finally {
      fetchMeta.mockRestore()
    }
  }, 12000)

  it.each([
    ['保存并应用', '离开后台'], ['复制为新规则', '离开后台'], ['保存并应用', '换账号'],
  ])('%s 在写入途中%s，晚回的保存不再绑定账号', async (action, leave) => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const saveOnServer = server.routes['POST /api/rules/admin/presets']
    route('POST /api/rules/admin/presets', async (body: unknown) => {
      await pending
      return saveOnServer(body)
    })
    const page = await open()
    fireEvent.change(screen.getByLabelText('说明'), { target: { value: '更新规则说明' } })
    fireEvent.click(screen.getByRole('button', { name: action }))
    await waitFor(() => expect(sent('POST', '/api/rules/admin/presets')).toHaveLength(1))
    if (leave === '换账号') {
      const account = document.querySelector<HTMLElement>('.admin-account-select [role="combobox"]')!
      await chooseOption(account, 'WowFood')
      fireEvent.click(await screen.findByRole('button', { name: '不保存' }))
      await waitFor(() => expect(new URLSearchParams(location.search).get('account')).toBe('wowfood'))
    } else {
      page.unmount()
    }
    await act(async () => { finish(); await pending })
    expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(0)
  })

  it('基线待确认的规则不能编辑、复制并绑定到账号', async () => {
    const doc = await rulesDoc()
    Object.assign(doc.presets[1], { migration_required: true })
    server = rulesServer(doc)
    serve(server.routes)
    await open()
    await chooseOption(ruleSelect(), '宽松段距')
    const confirm = await screen.findByRole('button', { name: '确认基线' }) as HTMLButtonElement
    const field = screen.queryByLabelText('正文字号') as HTMLInputElement | null
    const copy = screen.queryByRole('button', { name: '复制为新规则' }) as HTMLButtonElement | null
    expect(!field || field.disabled || field.readOnly || !!field.closest('fieldset:disabled, [inert]')).toBe(true)
    expect(!copy || copy.disabled).toBe(true)
    expect(confirm.disabled).toBe(true)
    fireEvent.click(confirm)
    expect(sent('POST', '/api/rules/admin/presets')).toHaveLength(0)
    const notice = within(confirm.closest<HTMLElement>('.lark-notice')!)
    await chooseOption(notice.getByRole('combobox'), 'FBIF默认规则（fbif）')
    const selected = notice.getByRole('button', { name: '确认基线' }) as HTMLButtonElement
    expect(selected.disabled).toBe(false)
    fireEvent.click(selected)
    await waitFor(() => expect(sent('POST', '/api/rules/admin/presets')).toHaveLength(1))
    expect(sent('POST', '/api/rules/admin/presets')[0].body).toMatchObject({
      id: 'fbif-wide', baseline_id: 'default', migration_confirmed: true,
    })
    expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(0)
  })

  it('打开就是这个账号正在用的规则，没改时不能保存', async () => {
    await open()
    expect((screen.getByLabelText('规则名称') as HTMLInputElement).value).toBe('FBIF默认规则')
    expect(screen.getAllByText('FBIF食品饮料创新').length).toBeGreaterThan(0)
    expect(saveButton().disabled).toBe(true)
    expect(screen.getByText('排版参数')).toBeTruthy()
    expect(screen.getByText('页脚默认结构')).toBeTruthy()
    expect(screen.getByText('文章默认方案')).toBeTruthy()
  })

  it('改正文字号：样张立刻跟着变，保存时带着新值和版本号，再应用到账号并通知编辑器', async () => {
    const changed = vi.fn()
    const off = onRulesChanged(changed)
    await open()
    const size = screen.getByLabelText('正文字号') as HTMLInputElement
    fireEvent.focus(size)
    fireEvent.change(size, { target: { value: '17' } })
    fireEvent.change(screen.getByLabelText('说明'), { target: { value: '' } })
    const sample = screen.getByLabelText('排版样张')
    await waitFor(() => expect(sample.querySelector('p')!.style.fontSize).toBe('17px'))
    expect(screen.getByText(/处没保存/)).toBeTruthy()

    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1))
    const saved = sent('POST', '/api/rules/admin/presets')[0].body as { id: string; name: string; base_revision: number; config: { modules: { theme: Record<string, unknown> } } }
    expect(saved.id).toBe('default')
    expect(saved.name).toBe('FBIF默认规则')
    expect(saved).toHaveProperty('description', '')
    expect(saved.base_revision).toBe(2)
    // 新参数写在主题模块里，服务端以模块为准（api/rule_config_validation.go flattenRuleConfig）
    expect(String(saved.config.modules.theme.font_size)).toBe('17')
    expect(sent('PUT', '/api/rules/admin/active')[0].body).toEqual({ id: 'default', account_id: 'fbif', base_revision: 4 })
    await waitFor(() => expect(changed).toHaveBeenCalledWith({ accountID: 'fbif' }))
    await waitFor(() => expect(saveButton().disabled).toBe(true))
    off()
  })

  it('改了没存就站内跳走：先问，选留下就不走', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('规则名称'), { target: { value: 'FBIF默认规则（改）' } })
    await screen.findByText(/处没保存/)
    navigate('admin/assets')
    expect(await screen.findByText('有 1 处改动没保存')).toBeTruthy()
    fireEvent.click(screen.getByText('留下').closest('button')!)
    expect(location.pathname).toBe('/admin/rules')
  })

  it('删规则：先确认，再调删除接口，回到账号正在用的那条', async () => {
    const changed = vi.fn()
    const off = onRulesChanged(changed)
    await open()
    await chooseOption(ruleSelect(), '宽松段距')
    await waitFor(() => expect((screen.getByLabelText('规则名称') as HTMLInputElement).value).toBe('宽松段距'))
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    await confirmPop('删除')
    await waitFor(() => expect(sent('DELETE', '/api/rules/admin/presets/fbif-wide')).toHaveLength(1))
    await waitFor(() => expect((screen.getByLabelText('规则名称') as HTMLInputElement).value).toBe('FBIF默认规则'))
    expect(changed).toHaveBeenCalled()
    off()
  })

  it('另一条规则可以一键应用到账号', async () => {
    await open()
    await chooseOption(ruleSelect(), '宽松段距')
    fireEvent.click(await screen.findByRole('button', { name: /应用到这个账号/ }))
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1))
    expect(sent('PUT', '/api/rules/admin/active')[0].body).toEqual({ id: 'fbif-wide', account_id: 'fbif', base_revision: 4 })
  })
})
