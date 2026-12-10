import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AgentConnect } from '../src/app/AgentConnect'

vi.mock('../src/lib/kernel', async () => ({
  kernel: (await import('./admin-harness')).kernelFromPublic,
  sitePath: (path: string) => '/' + path,
}))

function serveResource(resource: unknown) {
  vi.stubGlobal('fetch', async () => ({ ok: true, status: 200, json: async () => ({ resource }) }) as Response)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('接入智能体', () => {
  it('服务器给了完整网址：提示词里带上它，能复制', async () => {
    serveResource('https://layout.example.com/mcp')
    render(<AgentConnect open onClose={() => {}} />)
    expect(await screen.findByDisplayValue('https://layout.example.com/mcp')).toBeTruthy()
    expect(screen.getByRole('button', { name: '复制提示词' }).hasAttribute('disabled')).toBe(false)
  })

  it.each([['/mcp'], [''], [42]])('服务器给的不是完整网址（%s）：报错，不给复制', async resource => {
    serveResource(resource)
    render(<AgentConnect open onClose={() => {}} />)
    expect(await screen.findByText('服务器没给完整的 MCP 地址')).toBeTruthy()
    expect(screen.getByRole('button', { name: '复制提示词' }).hasAttribute('disabled')).toBe(true)
  })
})
