import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { FailedJobsPage, failedStageLabel } from '../src/admin/FailedJobsPage'
import { calls, confirmPop, fail, sent, serve, renderAdmin } from './admin-harness'

vi.mock('../src/lib/auth', async () => ({ authFetch: (await import('./admin-harness')).authFetch }))

const JOBS = [
  { id: 7, title: '一篇抓不到原文的稿', source_url: 'https://mp.weixin.qq.com/s/abc', failed_stage: 'fetching', created_at: '2026-12-01T02:30:00Z', error: '原文打不开', retryable: true, abandonable: false },
  { id: 8, title: '', source_url: '', failed_stage: 'mystery', created_at: '', error: '', retryable: false, abandonable: true },
]

const row = (text: string) => screen.getByText(text).closest('tr') as HTMLElement

beforeEach(() => {
  serve({ 'GET /api/publish/failed-jobs': { jobs: JOBS } })
})

describe('失败任务', () => {
  it('列出失败的稿：卡在哪一步、原因、进来时间，没标题的写清楚', async () => {
    renderAdmin(<FailedJobsPage />)
    expect(await screen.findByText('一篇抓不到原文的稿')).toBeTruthy()
    expect(within(row('一篇抓不到原文的稿')).getByText('抓原文失败')).toBeTruthy()
    expect(within(row('一篇抓不到原文的稿')).getByText('12-01 10:30')).toBeTruthy()
    expect(screen.getByText('暂无标题')).toBeTruthy()
    expect(screen.getByText('mystery 失败')).toBeTruthy()
    expect(screen.getByText('2 篇')).toBeTruthy()
    // 服务端说不能重试、不能放弃的，不给对应的键
    expect(within(row('暂无标题')).queryByRole('button', { name: /重试/ })).toBeNull()
    expect(within(row('一篇抓不到原文的稿')).queryByRole('button', { name: /放弃/ })).toBeNull()
  })

  it('重试：调重试接口，再重新读一遍列表', async () => {
    serve({ 'GET /api/publish/failed-jobs': { jobs: JOBS }, 'POST /api/publish/jobs/7/retry': {} })
    renderAdmin(<FailedJobsPage />)
    await screen.findByText('一篇抓不到原文的稿')
    fireEvent.click(within(row('一篇抓不到原文的稿')).getByRole('button', { name: /重试/ }))
    await waitFor(() => expect(sent('POST', '/api/publish/jobs/7/retry')).toHaveLength(1))
    await waitFor(() => expect(sent('GET', '/api/publish/failed-jobs')).toHaveLength(2))
  })

  it('放弃：先确认，再调放弃接口并写明原因', async () => {
    serve({ 'GET /api/publish/failed-jobs': { jobs: JOBS }, 'POST /api/publish/jobs/8/abandon': {} })
    renderAdmin(<FailedJobsPage />)
    await screen.findByText('暂无标题')
    const abandon = within(row('暂无标题')).getByRole('button', { name: /放弃/ })
    fireEvent.click(abandon)
    expect(sent('POST', '/api/publish/jobs/8/abandon')).toHaveLength(0)
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '留着' }))
    expect(sent('POST', '/api/publish/jobs/8/abandon')).toHaveLength(0)
    fireEvent.click(abandon)
    await confirmPop('放弃')
    await waitFor(() => expect(sent('POST', '/api/publish/jobs/8/abandon')).toHaveLength(1))
    expect(sent('POST', '/api/publish/jobs/8/abandon')[0].body).toEqual({ reason: '在管理后台放弃' })
  })

  it('没有失败任务时给空状态', async () => {
    serve({ 'GET /api/publish/failed-jobs': { jobs: [] } })
    renderAdmin(<FailedJobsPage />)
    expect(await screen.findByText('没有失败的任务')).toBeTruthy()
  })

  it('没权限时说清楚，能重新读', async () => {
    serve({ 'GET /api/publish/failed-jobs': fail(403) })
    renderAdmin(<FailedJobsPage />)
    expect(await screen.findByText('当前账号没有发布管理权限')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /重新读取/ }))
    await waitFor(() => expect(calls).toHaveLength(2))
  })

  it('阶段名照旧版', () => {
    expect(failedStageLabel('staging')).toBe('存进 FoodTalks 失败')
    expect(failedStageLabel(undefined)).toBe('处理失败')
  })
})
