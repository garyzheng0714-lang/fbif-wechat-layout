import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { AssignmentsPage } from '../src/admin/AssignmentsPage'
import { onRulesChanged } from '../src/lib/rule-events'
import { chooseOption, fail, route, sent, serve, renderAdmin } from './admin-harness'
import { rulesDoc, rulesServer } from './admin-rules-fixture'

vi.mock('../src/lib/auth', async () => ({ authFetch: (await import('./admin-harness')).authFetch }))
vi.mock('../src/lib/kernel', async original => ({ ...(await original<object>()), kernel: (await import('./admin-harness')).kernelFromPublic }))

const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement

let server: ReturnType<typeof rulesServer>
beforeEach(async () => {
  server = rulesServer(await rulesDoc())
  serve(server.routes)
})

describe('账号', () => {
  it('按渠道列出每个账号用的规则，并在 FoodTalks 下用标签区分版式', async () => {
    renderAdmin(<AssignmentsPage />)
    await screen.findByText('FBIF食品饮料创新', {}, { timeout: 5000 })
    expect(screen.getByText('公众号')).toBeTruthy()
    expect(screen.getAllByText('FoodTalks').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('常规资讯')).toBeTruthy()
    expect(screen.getByText('什么是系列')).toBeTruthy()
    expect(within(row('FBIF食品饮料创新')).getByText('FBIF默认规则')).toBeTruthy()
  })

  it('换规则：带上绑定修订号写进去，并通知编辑器重排', async () => {
    const changed = vi.fn()
    const off = onRulesChanged(changed)
    renderAdmin(<AssignmentsPage />)
    await screen.findByText('FBIF食品饮料创新', {}, { timeout: 5000 })
    await chooseOption(within(row('FBIF食品饮料创新')).getByRole('combobox'), '宽松段距')
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1))
    expect(sent('PUT', '/api/rules/admin/active')[0].body).toEqual({ id: 'fbif-wide', account_id: 'fbif', base_revision: 4 })
    await waitFor(() => expect(changed).toHaveBeenCalledWith({ accountID: 'fbif' }))
    expect(server.doc().accounts[0].active_id).toBe('fbif-wide')
    off()
  })

  it('服务端拒绝更换规则时提示权限不足，保留当前绑定，编辑器不重排', async () => {
    route('PUT /api/rules/admin/active', fail(403))
    const changed = vi.fn()
    const off = onRulesChanged(changed)
    try {
      renderAdmin(<AssignmentsPage />)
      await screen.findByText('FBIF食品饮料创新', {}, { timeout: 5000 })
      const account = within(row('FBIF食品饮料创新'))
      await chooseOption(account.getByRole('combobox'), '宽松段距')
      await screen.findByText('当前账号没有配置权限')
      expect(account.getByText('FBIF默认规则')).toBeTruthy()
      expect(changed).not.toHaveBeenCalled()
      expect(sent('PUT', '/api/rules/admin/active')).toHaveLength(1)
    } finally {
      off()
    }
  })

  it('改规则：带着账号跳到排版规则页', async () => {
    renderAdmin(<AssignmentsPage />)
    await screen.findByText('WowFood爆品超市', {}, { timeout: 5000 })
    fireEvent.click(within(row('WowFood爆品超市')).getByRole('button', { name: /改规则/ }))
    expect(location.pathname + location.search).toMatch(/admin\/rules\?account=wowfood$/)
  })
})
