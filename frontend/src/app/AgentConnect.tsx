import { useEffect, useState } from 'react'
import { Button, CodeBlock, Input, Modal, Notice, Space, openToast } from 'lark-design'
import { ApiError, api } from '../lib/api'
import { kernel } from '../lib/kernel'

// 接入智能体（红线 51）：给一段提示词和 MCP 地址，同事发给自己的智能体照着接。
// 提示词只在内核 agent-connect.js 的 agentConnectPrompt 写一份；MCP 地址以服务器的受保护资源元数据为准。

interface Ready {
  prompt: string
  url: string
  /** 内核 clipboard.js 的复制（点复制时同步选中复制，不等再取模块）。 */
  copyText(text: string): Promise<boolean>
}

async function loadAgentConnect(): Promise<Ready> {
  const [{ agentConnectPrompt }, { copyText }, meta] = await Promise.all([
    kernel<{ agentConnectPrompt(mcpURL: string): string }>('agent-connect.js'),
    kernel<Pick<Ready, 'copyText'>>('clipboard.js'),
    api<{ resource?: unknown } | null>('.well-known/oauth-protected-resource/mcp', { cache: 'no-store' }).catch((error: unknown) => {
      throw error instanceof ApiError ? new Error(`读不到 MCP 地址（${error.status}）`) : error
    }),
  ])
  // 不是完整网址的不给复制：智能体拿去也连不上
  const resource = typeof meta?.resource === 'string' ? meta.resource : ''
  if (!/^https?:\/\//.test(resource)) throw new Error('服务器没给完整的 MCP 地址')
  return { prompt: agentConnectPrompt(resource), url: resource, copyText }
}

async function copy(ready: Ready, text: string, done: string) {
  const ok = await ready.copyText(text)
  openToast(ok ? done : '复制没成，请手动选中复制', { type: ok ? 'success' : 'warning' })
}

export function AgentConnect({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [state, setState] = useState<Ready | { error: string } | null>(null)
  useEffect(() => {
    if (!open || (state && !('error' in state))) return
    let live = true
    loadAgentConnect().then(
      value => live && setState(value),
      (error: Error) => live && setState({ error: error.message }),
    )
    return () => {
      live = false
    }
  }, [open, state])
  const ready = state && !('error' in state) ? state : null
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="接入智能体"
      size="lg"
      footer={
        <Button variant="filled" disabled={!ready} onClick={() => ready && void copy(ready, ready.prompt, '提示词已复制')}>
          复制提示词
        </Button>
      }
    >
      {state && 'error' in state ? (
        <Notice type="error">{state.error}</Notice>
      ) : (
        <Space direction="vertical" size={12} style={{ width: '100%' }}>
          <CodeBlock code={ready?.prompt ?? '正在读取…'} title="提示词" wrap maxHeight={360} />
          <Space size={8} style={{ width: '100%' }}>
            <Input value={ready?.url ?? ''} readOnly aria-label="MCP 地址" style={{ flex: 1 }} />
            <Button variant="outlined" disabled={!ready} onClick={() => ready && void copy(ready, ready.url, 'MCP 地址已复制')}>
              复制地址
            </Button>
          </Space>
        </Space>
      )}
    </Modal>
  )
}
