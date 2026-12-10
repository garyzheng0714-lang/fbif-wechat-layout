import { authFetch } from './auth'
import { sitePath } from './kernel'

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly payload: unknown) {
    super(message)
  }
}

function errorMessage(payload: unknown, status: number): string {
  if (payload && typeof payload === 'object') {
    const p = payload as { error?: unknown; message?: unknown }
    if (typeof p.error === 'string' && p.error) return p.error
    if (typeof p.message === 'string' && p.message) return p.message
  }
  return `请求没成功（${status}）`
}

/** 调本项目的 JSON 接口：path 不以 / 开头（api/rules/…）。失败抛 ApiError，带服务端给的原因。 */
export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, headers, ...rest } = init
  const response = await authFetch(sitePath(path), {
    ...rest,
    headers: json === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: json === undefined ? rest.body : JSON.stringify(json),
  })
  const text = await response.text()
  let payload: unknown = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = text
    }
  }
  if (!response.ok) throw new ApiError(errorMessage(payload, response.status), response.status, payload)
  return payload as T
}
