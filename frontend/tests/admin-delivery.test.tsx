import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { DeliveryPage } from '../src/admin/DeliveryPage'
import { fail, route, sent, serve, renderAdmin } from './admin-harness'

vi.mock('../src/lib/auth', async () => ({ authFetch: (await import('./admin-harness')).authFetch }))

const SETTINGS = { app_profile_id: 'review', chat_ids: ['oc_review'], auto_publish: false }
const OWNERS_PATH = '/api/publish/delivery-settings/distribution-owners'

function owners(overrides: Record<string, unknown> = {}) {
  return {
    candidates: [
      { open_id: 'ou_a', name: '编辑甲', avatar: 'https://img.example/a.png', department: '内容部', job_title: '主编' },
      { open_id: 'ou_b', name: '编辑乙', avatar: 'https://img.example/b.png', department: '内容部' },
    ],
    owners: [{ open_id: 'ou_a', name: '编辑甲' }],
    stale: false,
    proofread: { owners: [], stale: false },
    edit_report: { owners: [{ open_id: 'ou_b', name: '编辑乙' }], stale: true },
    ...overrides,
  }
}

function standard() {
  serve({
    'GET /api/publish/delivery-settings': { apps: [{ id: 'review', name: '审核应用' }, { id: 'test', name: '测试应用' }], settings: SETTINGS },
    'GET /api/feishu/chats': {
      chats: [
        { chat_id: 'oc_review', name: '文章审核群', avatar: 'https://img.example/c.png', description: '每篇稿的审核卡' },
        { chat_id: 'oc_ops', name: '网站运营群', avatar: 'https://img.example/d.png', description: '', external: true },
      ],
    },
    [`GET ${OWNERS_PATH}`]: owners(),
  })
}

const saveButton = () => screen.getByRole('button', { name: /保存/ }) as HTMLButtonElement
const picker = (label: string) => screen.getByText(label).closest('.lark-form__item')!.querySelector('[role="combobox"]') as HTMLInputElement

async function pick(label: string, name: string) {
  const box = picker(label)
  fireEvent.focus(box)
  fireEvent.change(box, { target: { value: name } })
  // 前一个选人框的下拉可能还开着，只在这个框自己的下拉里找
  const list = await waitFor(() => {
    const el = document.getElementById(box.getAttribute('aria-controls') || '')
    if (!el) throw new Error(`${label}的下拉没打开`)
    return el
  })
  fireEvent.click(await within(list).findByRole('option', { name: new RegExp(name) }))
}

beforeEach(standard)

describe('发布链路', () => {
  it('读三处：推送应用、群、负责人；群和人带头像，已选的人显示出来', async () => {
    renderAdmin(<DeliveryPage />)
    expect(await screen.findByText('文章审核群')).toBeTruthy()
    expect(screen.getByText('编辑甲')).toBeTruthy()
    expect(sent('GET', '/api/publish/delivery-settings')).toHaveLength(1)
    expect(sent('GET', '/api/feishu/chats')).toHaveLength(1)
    expect(sent('GET', OWNERS_PATH)).toHaveLength(1)
    // 换过推送应用的那一组要提醒重选，已选的清空
    expect(screen.getByText('换了推送应用，原来选的人收不到提醒，请重新选')).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
  })

  it.each([false, true])('更新群列表只请求群并保留设置和负责人修改，读取失败为 %s', async failRead => {
    renderAdmin(<DeliveryPage />)
    await screen.findByText('文章审核群')
    fireEvent.click(screen.getByRole('switch', { name: '自动发布' }))
    await pick('校对负责人', '编辑乙')
    route('GET /api/feishu/chats', failRead ? fail(403) : { chats: [{ chat_id: 'oc_review', name: '更新后的审核群' }] })
    fireEvent.click(screen.getByRole('button', { name: /更新群列表/ }))
    await screen.findByText(failRead ? '要用飞书账号登录才能读群列表' : '更新后的审核群')
    expect(sent('GET', '/api/feishu/chats')).toHaveLength(2)
    expect(sent('GET', '/api/publish/delivery-settings')).toHaveLength(1)
    expect(sent('GET', OWNERS_PATH)).toHaveLength(1)
    expect(screen.getByRole('switch', { name: '自动发布' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByText('2 处没保存')).toBeTruthy()
    expect(saveButton().disabled).toBe(false)
  })

  it('重新读取负责人保留正在修改的发布设置，不重新读群', async () => {
    route(`GET ${OWNERS_PATH}`, owners({ candidates_error: '合成错误' }))
    renderAdmin(<DeliveryPage />)
    await screen.findByText('读不到审核群成员：合成错误')
    fireEvent.click(screen.getByRole('switch', { name: '自动发布' }))
    route(`GET ${OWNERS_PATH}`, owners())
    fireEvent.click(screen.getByRole('button', { name: /重新读取/ }))
    await waitFor(() => expect(screen.queryByText('读不到审核群成员：合成错误')).toBeNull())
    expect(sent('GET', OWNERS_PATH)).toHaveLength(2)
    expect(sent('GET', '/api/feishu/chats')).toHaveLength(1)
    expect(sent('GET', '/api/publish/delivery-settings')).toHaveLength(1)
    expect(screen.getByRole('switch', { name: '自动发布' }).getAttribute('aria-checked')).toBe('true')
    expect(saveButton().disabled).toBe(false)
  })

  it('打开自动发布再保存：只写发布设置，没动的负责人不写', async () => {
    route('PUT /api/publish/delivery-settings', (body: unknown) => ({ settings: body }))
    renderAdmin(<DeliveryPage />)
    await screen.findByText('文章审核群')
    fireEvent.click(screen.getByRole('switch', { name: '自动发布' }))
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/publish/delivery-settings')).toHaveLength(1))
    expect(sent('PUT', '/api/publish/delivery-settings')[0].body).toEqual({ ...SETTINGS, auto_publish: true })
    expect(puts()).toHaveLength(1)
    await waitFor(() => expect(saveButton().disabled).toBe(true))
  })

  it('加一个审核群、加一个校对负责人：两处各写一次', async () => {
    route('PUT /api/publish/delivery-settings', (body: unknown) => ({ settings: body }))
    route('PUT /api/publish/delivery-settings/proofread-owners', (body: { open_ids: string[] }) => ({ proofread_owners: { owners: body.open_ids.map(id => ({ open_id: id })) } }))
    renderAdmin(<DeliveryPage />)
    await screen.findByText('文章审核群')
    await pick('审核群', '网站运营群')
    await pick('校对负责人', '编辑乙')
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/publish/delivery-settings/proofread-owners')).toHaveLength(1))
    expect(sent('PUT', '/api/publish/delivery-settings')[0].body).toEqual({ ...SETTINGS, chat_ids: ['oc_review', 'oc_ops'] })
    expect(sent('PUT', '/api/publish/delivery-settings/proofread-owners')[0].body).toEqual({ open_ids: ['ou_b'] })
  })

  it('选人时看得到部门和职务', async () => {
    renderAdmin(<DeliveryPage />)
    await screen.findByText('文章审核群')
    const box = picker('校对负责人')
    fireEvent.focus(box)
    fireEvent.change(box, { target: { value: '编辑' } })
    expect(await screen.findByText('内容部 / 主编')).toBeTruthy()
  })

  it('群列表读不到（不是飞书登录）：说清楚，已保存的群照旧能保存别的改动', async () => {
    route('GET /api/feishu/chats', fail(403))
    route('PUT /api/publish/delivery-settings', (body: unknown) => ({ settings: body }))
    renderAdmin(<DeliveryPage />)
    expect(await screen.findByText('要用飞书账号登录才能读群列表')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: '自动发布' }))
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/publish/delivery-settings')).toHaveLength(1))
    expect(sent('PUT', '/api/publish/delivery-settings')[0].body).toEqual({ ...SETTINGS, auto_publish: true })
  })

  it('推送应用读不到：整页报错，不能保存', async () => {
    route('GET /api/publish/delivery-settings', fail(403))
    renderAdmin(<DeliveryPage />)
    expect(await screen.findByText('当前账号没有配置权限')).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
  })

  it('分发负责人、手改周报接收人：各自单独写一次，没动的不写', async () => {
    route(`PUT ${OWNERS_PATH}`, (body: { open_ids: string[] }) => ({ distribution_owners: { owners: body.open_ids.map(id => ({ open_id: id })) } }))
    route('PUT /api/publish/delivery-settings/edit-report-owners', (body: { open_ids: string[] }) => ({ edit_report_owners: { owners: body.open_ids.map(id => ({ open_id: id })) } }))
    renderAdmin(<DeliveryPage />)
    await screen.findByText('文章审核群')
    await pick('分发负责人', '编辑乙')
    await pick('手改周报接收人', '编辑甲')
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/publish/delivery-settings/edit-report-owners')).toHaveLength(1))
    expect(sent('PUT', OWNERS_PATH)).toHaveLength(1)
    expect(sent('PUT', OWNERS_PATH)[0].body).toEqual({ open_ids: ['ou_a', 'ou_b'] })
    // 手改周报接收人原来那份已过期（stale），不带回来，只写新选的人
    expect(sent('PUT', '/api/publish/delivery-settings/edit-report-owners')[0].body).toEqual({ open_ids: ['ou_a'] })
    expect(sent('PUT', '/api/publish/delivery-settings')).toHaveLength(0)
    expect(sent('PUT', '/api/publish/delivery-settings/proofread-owners')).toHaveLength(0)
  })

  it('审核群成员读不到：负责人那块说清楚，别的设置照样能存', async () => {
    route(`GET ${OWNERS_PATH}`, owners({ candidates: [], candidates_error: '飞书暂时连不上' }))
    route('PUT /api/publish/delivery-settings', (body: unknown) => ({ settings: body }))
    renderAdmin(<DeliveryPage />)
    const notice = await screen.findByText('读不到审核群成员：飞书暂时连不上')
    // 和审核群那条提示、下面的选人框一样待在控件那一列（左边线对齐），不整行顶到标签前面
    expect(notice.closest('.lark-form__item__control')).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: '自动发布' }))
    fireEvent.click(saveButton())
    await waitFor(() => expect(sent('PUT', '/api/publish/delivery-settings')).toHaveLength(1))
    expect(sent('PUT', '/api/publish/delivery-settings')[0].body).toEqual({ ...SETTINGS, auto_publish: true })
    expect(puts().filter(c => c.url.includes('owners'))).toHaveLength(0)
  })
})

function puts() {
  return sent('PUT', '/api/publish/delivery-settings').concat(
    sent('PUT', OWNERS_PATH),
    sent('PUT', '/api/publish/delivery-settings/proofread-owners'),
    sent('PUT', '/api/publish/delivery-settings/edit-report-owners'),
  )
}
