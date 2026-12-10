import { ApiError, api } from '../lib/api'
import type { DistributeView, SaveBody } from './types'

/** 审核卡链接上带的：哪篇（job）和这篇的签名（t）。 */
export interface DistributeLink {
  job: string
  token: string
}

export function readLink(search: string): DistributeLink {
  const params = new URLSearchParams(search)
  return { job: (params.get('job') || '').trim(), token: (params.get('t') || '').trim() }
}

function endpoint(link: DistributeLink, name: 'draft' | 'cover'): string {
  const query = link.token ? `?t=${encodeURIComponent(link.token)}` : ''
  return `api/publish/jobs/${encodeURIComponent(link.job)}/external-distribution/${name}${query}`
}

export function loadView(link: DistributeLink): Promise<DistributeView> {
  return api<DistributeView>(endpoint(link, 'draft'), { cache: 'no-store' })
}

/** 只改这个平台推出去的版本；服务端重查，过了就推。 */
export function saveDraft(link: DistributeLink, body: SaveBody): Promise<DistributeView> {
  return api<DistributeView>(endpoint(link, 'draft'), { method: 'PUT', json: body })
}

/** 传上去就换成这个平台的封面；form 里带 account、file，和改好的 title、summary。 */
export function uploadCover(link: DistributeLink, form: FormData): Promise<DistributeView> {
  return api<DistributeView>(endpoint(link, 'cover'), { method: 'POST', body: form })
}

/** 没连上服务：网断了，或网关、服务挂了回来的不是服务自己的话。 */
export function isOffline(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true
  const payload = error.payload as { error?: unknown } | null
  return error.status >= 500 && !(payload && typeof payload === 'object' && typeof payload.error === 'string' && payload.error)
}

/** 出错时给人看的话；offline 是连不上服务时说的。 */
export function errorText(error: unknown, offline: string): string {
  if (isOffline(error)) return offline
  const status = (error as ApiError).status
  if (status === 403) return '请从审核卡里的链接打开'
  if (status === 404) return '文章不存在'
  return (error as ApiError).message
}
