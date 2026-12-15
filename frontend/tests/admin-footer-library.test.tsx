import { beforeAll, describe, expect, it, vi } from 'vitest'
import { renderAdmin } from './admin-harness'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { FooterLibrary } from '../src/admin/FooterLibrary'
import { loadAdminKernel, type AdminKernel, type Json } from '../src/admin/kernel'

vi.mock('../src/lib/kernel', async original => ({ ...(await original<object>()), kernel: (await import('./admin-harness')).kernelFromPublic }))

function Library({ k, onChange, initial = {} }: { k: AdminKernel; onChange: (footer: Json) => void; initial?: Json }) {
  const [footer, setFooter] = useState<Json>(initial)
  return (
    <FooterLibrary
      k={k}
      scope={k.SITE_FOOTER_ASSET_SCOPE}
      footer={footer}
      original={initial}
      assetLibrary={{ assets: [] }}
      onChange={next => {
        setFooter(next)
        onChange(next)
      }}
    />
  )
}

const headers = () => Array.from(document.querySelectorAll('.lark-collapse-header'), h => h.textContent?.trim())
let k: AdminKernel
beforeAll(async () => { k = await loadAdminKernel() }, 30000)

describe('页脚内容库', () => {
  it('服务端新增的片段可以编辑，内容格式不合要求时保留原稿', async () => {
    const changed = vi.fn()
    const initial = { segments: { '新增栏目': { html_lines: ['<p>原稿</p>'] } } }
    renderAdmin(<Library k={k} onChange={changed} initial={initial} />)
    fireEvent.click(screen.getByRole('button', { name: '新增栏目' }))
    const field = screen.getByLabelText('新增栏目HTML 内容')
    fireEvent.change(field, { target: { value: '<h6>这类标题不可用</h6>' } })
    fireEvent.blur(field)
    expect(await screen.findByText(/内容不安全/)).toBeTruthy()
    expect(changed).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: '<p>新稿</p>' } })
    fireEvent.blur(field)
    expect(changed.mock.calls.at(-1)?.[0].segments['新增栏目'].html_lines).toEqual(['<p>新稿</p>'])
    expect(initial.segments['新增栏目'].html_lines).toEqual(['<p>原稿</p>'])
  })

  it('折叠面板标题里没有按钮套按钮；调顺序在展开后的面板里', async () => {
    const changed = vi.fn()
    renderAdmin(<Library k={k} onChange={changed} />)

    // 面板标题整条是按钮，里面再放按钮浏览器会拆坏结构，读屏也读不对
    expect(document.querySelectorAll('button button')).toHaveLength(0)

    const second = headers()[1]!
    fireEvent.click(screen.getByRole('button', { name: second }))
    const panel = screen.getByRole('region', { name: second })
    fireEvent.click(Array.from(panel.querySelectorAll('button')).find(b => b.textContent === '上移')!)

    await waitFor(() => expect(headers()[0]).toBe(second))
    expect(changed.mock.calls.at(-1)![0].segment_order[0]).toBe(k.FOOTER_SEGMENT_ORDER_DEFAULT.filter((x: string) => x !== 'tip')[1])
  })
})
