import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CopyActions } from '../src/editor/CopyActions'
import { ImportPanel } from '../src/editor/ImportPanel'
import type { EditorController, EditorState } from '../src/editor/controller'

const copy = { tone: 'idle', label: '复制全文' }
const chrome = (view = 'article') => ({ view, copy, copying: false, retry: { visible: false, busy: false }, formats: ['.docx'], progress: { visible: false }, input: { text: '', links: [] } })
const stateWith = (patch: Record<string, unknown>) =>
  ({ chrome: chrome(), rule: { state: 'resolved', message: '' }, pasteTargets: [], accounts: [], feishu: { capable: true }, ...patch }) as unknown as EditorState
const ctl = { copy: vi.fn(), copyHtml: vi.fn(), wechatIconPath: () => '' } as unknown as EditorController

// 回归：新界面规则没取回时复制键照样能点（rule-readiness.js 写的是先锁住）。服务端没确认的规则不许出成品。
describe('复制键跟着规则就绪锁住', () => {
  it.each(['unresolved', 'loading', 'stale-cache', 'failed'])('规则%s时复制键禁用', ruleState => {
    render(<CopyActions ctl={ctl} state={stateWith({ rule: { state: ruleState, message: '' } })} channel="ft" />)
    expect((screen.getByRole('button', { name: /复制全文/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '更多复制方式' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('规则经服务端确认、稿已排好才能复制', () => {
    render(<CopyActions ctl={ctl} state={stateWith({})} channel="mp" />)
    expect((screen.getByRole('button', { name: /复制全文/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('FoodTalks 的更多复制方式只触发源码复制，迟到的成功状态不能解开规则锁', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<CopyActions ctl={ctl} state={stateWith({})} channel="ft" />)
    const more = screen.getByRole('button', { name: '更多复制方式' })
    await user.click(more)
    await user.click(await screen.findByRole('menuitem', { name: '复制 HTML' }))
    expect(ctl.copyHtml).toHaveBeenCalledOnce()
    expect(ctl.copy).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: '复制 HTML' })).toBeNull())

    const locked = stateWith({
      rule: { state: 'loading', message: '' },
      chrome: { ...chrome(), copy: { tone: 'success', label: '已复制 HTML 源码' } },
    })
    rerender(<CopyActions ctl={ctl} state={locked} channel="ft" />)
    expect((screen.getByRole('button', { name: /已复制 HTML 源码/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((more as HTMLButtonElement).disabled).toBe(true)
  })
})

// 回归：粘贴链接后在抓原文的几秒里导入卡没任何动静，像没反应（旧版显示「正在提取」）。
it('链接在抓原文时导入卡里转圈说正在提取', () => {
  const { rerender } = render(<ImportPanel ctl={ctl} state={stateWith({ urlBusy: true })} channel="mp" />)
  expect(screen.getByText('正在提取原文')).toBeTruthy()
  rerender(<ImportPanel ctl={ctl} state={stateWith({ urlBusy: false })} channel="mp" />)
  expect(screen.queryByText('正在提取原文')).toBeNull()
})

// 回归：图片上传失败只是一行小灰字，容易漏看就去复制（真用检查 2026-12-10）。
it('图片上传失败时左栏出红色提示，平常的进度说明还是一行灰字', () => {
  const failed = stateWith({ chrome: { ...chrome(), status: '4张图片上传失败', retry: { visible: true, busy: false } } })
  const { rerender } = render(<ImportPanel ctl={ctl} state={failed} channel="mp" />)
  expect(screen.getByRole('alert').textContent).toContain('4张图片上传失败')
  rerender(<ImportPanel ctl={ctl} state={stateWith({ chrome: { ...chrome(), status: '共 1200 字' } })} channel="mp" />)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('共 1200 字')).toBeTruthy()
})
