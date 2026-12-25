import { authFetch } from '../lib/auth'

export interface PublishProgress {
  start: number
  steps: string[]
  error?: string
}

export async function postPublishRequest(
  url: string,
  payload: unknown,
  onStep: (step: string) => void,
  signal?: AbortSignal,
) {
  const res = await authFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
    body: JSON.stringify(payload),
    signal,
  })
  // 登录、权限、参数错误在进度开始前仍按原 HTTP 状态码返回。
  if (!res.headers.get('Content-Type')?.includes('application/x-ndjson')) {
    if (res.status >= 500 && url.endsWith('/publish')) throw new Error('未收到完整的发布结果')
    const data = await res.json()
    return { ok: res.ok, data }
  }

  const reader = res.body?.getReader()
  if (!reader) throw new Error('未收到服务器响应')
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = done ? '' : lines.pop()!
      for (const line of lines) {
        if (!line.trim()) continue
        const event = JSON.parse(line)
        if (typeof event.step === 'string') {
          const incomplete =
            event.status === 'failed' ||
            event.status === 'incomplete' ||
            event.failed === true ||
            event.incomplete === true
          const stepName =
            incomplete && !event.step.endsWith('_failed') && !event.step.endsWith('_incomplete')
              ? `${event.step}_failed`
              : event.step
          onStep(stepName)
        } else if (Number.isInteger(event.status) && event.result) {
          return { ok: event.status === 200, data: event.result }
        }
      }
      if (done) throw new Error('连接中断，未收到最终结果')
    }
  } finally {
    reader.releaseLock()
  }
}
