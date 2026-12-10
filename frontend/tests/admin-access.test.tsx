import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { AccessPage } from '../src/admin/AccessPage'
import { chooseOption, sent, serve, renderAdmin } from './admin-harness'

vi.mock('../src/lib/auth', async () => ({ authFetch: (await import('./admin-harness')).authFetch }))

const USERS = [
  { id: 'feishu:ou_boss', name: '超管甲', avatar_url: '', auth_mode: 'feishu', role: 'super_admin' },
  { id: 'feishu:ou_editor', name: '编辑乙', avatar_url: '', auth_mode: 'feishu', role: 'user' },
  { id: 'account:ops', name: '运营丙', auth_mode: 'password', role: 'admin' },
]

const row = (name: string) => screen.getByText(name).closest('tr') as HTMLElement

beforeEach(() => {
  serve({ 'GET /api/rules/admin/access-users': { users: USERS } })
})

describe('权限管理', () => {
  it('超级管理员固定不能改，其他人能选角色；登录方式用标签', async () => {
    renderAdmin(<AccessPage />)
    await screen.findByText('超管甲')
    expect(within(row('超管甲')).getByText('超级管理员')).toBeTruthy()
    expect(within(row('超管甲')).queryByRole('combobox')).toBeNull()
    expect(within(row('编辑乙')).getByRole('combobox')).toBeTruthy()
    expect(within(row('编辑乙')).getByText('飞书登录')).toBeTruthy()
    expect(within(row('运营丙')).getByText('账号登录')).toBeTruthy()
  })

  it('改成管理员：调更新接口，按服务端回的人更新', async () => {
    serve({
      'GET /api/rules/admin/access-users': { users: USERS },
      'PUT /api/rules/admin/access-users/feishu%3Aou_editor': (body: unknown) => ({ user: { ...USERS[1], ...(body as object) } }),
    })
    renderAdmin(<AccessPage />)
    await screen.findByText('编辑乙')
    await chooseOption(within(row('编辑乙')).getByRole('combobox'), '管理员')
    await waitFor(() => expect(sent('PUT', '/api/rules/admin/access-users/feishu%3Aou_editor')).toHaveLength(1))
    expect(sent('PUT', '/api/rules/admin/access-users/feishu%3Aou_editor')[0].body).toEqual({ role: 'admin' })
  })

  it('没人登录过时给空状态', async () => {
    serve({ 'GET /api/rules/admin/access-users': { users: [] } })
    renderAdmin(<AccessPage />)
    expect(await screen.findByText('还没有其他账号登录过。让对方先登录一次，就会出现在这里。')).toBeTruthy()
  })
})
