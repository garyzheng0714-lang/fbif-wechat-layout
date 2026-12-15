import { useCallback, useEffect, useRef, useState } from 'react'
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

/** 出错时怎么说：按状态码给的话（没权限、找不到……），和连不上服务时说的话。 */
export interface ErrorTexts {
  status?: Record<number, string>
  /** 给了才按「连不上服务」另说（见 isOffline）；不给的话，网断了说「连不上服务，稍后再试」，网关的错照服务给的原因说。 */
  offline?: string
}

/** 没连上服务：网断了，或网关、服务挂了回来的不是服务自己的话。 */
export function isOffline(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true
  const payload = error.payload as { error?: unknown } | null
  return error.status >= 500 && !(payload && typeof payload === 'object' && typeof payload.error === 'string' && payload.error)
}

/** 接口出错时给人看的一句话（后台、分发页都从这里取）。 */
export function errorText(error: unknown, { status = {}, offline }: ErrorTexts = {}): string {
  if (offline !== undefined && isOffline(error)) return offline
  if (error instanceof ApiError) return status[error.status] ?? error.message
  if (error instanceof TypeError) return '连不上服务，稍后再试'
  return (error as Error)?.message || '没成功'
}

/**
 * 整页读一份数据：一进页面就读，reload 再读；读的时候 loading，失败给 describe 出的一句话，留着上次读到的。
 * clearErrorFirst：重读一开始就收掉上次的错（规则总表这样；别的页错误一直留到这次读完）。
 */
export function useApiResource<T>(
  read: () => Promise<T>,
  { initial, describe, clearErrorFirst = false }: { initial: T; describe: (error: unknown) => string; clearErrorFirst?: boolean },
) {
  const [data, setData] = useState<T>(initial)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const latest = useRef({ read, describe })
  latest.current = { read, describe }
  const reload = useCallback(async (): Promise<T | null> => {
    setLoading(true)
    if (clearErrorFirst) setError('')
    try {
      const next = await latest.current.read()
      setData(next)
      setError('')
      return next
    } catch (e) {
      setError(latest.current.describe(e))
      return null
    } finally {
      setLoading(false)
    }
  }, [clearErrorFirst])
  useEffect(() => {
    void reload()
  }, [reload])
  return { data, setData, loading, error, reload }
}
