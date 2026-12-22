// 规则后台测试共用：假接口记下每次调用（路径、方法、请求体），排版内核直接取 public/js 里的真模块。
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { afterEach } from 'vitest'
import { UserContext } from '../src/app/user'
import type { CurrentUser } from '../src/lib/auth'

export interface Call {
  url: string
  method: string
  body: unknown
}

type Reply = unknown | ((body: unknown, url: string) => unknown)

export const calls: Call[] = []
let routes: Record<string, Reply> = {}

/** 失败时的回复：serve({'GET /api/x': fail(403, '没权限')})。 */
export class Failure {
  constructor(readonly status: number, readonly error: string) {}
}
export const fail = (status: number, error = '出错了') => new Failure(status, error)

/** 回一段不是 JSON 的原文（比如网关的错误页）：serve({'GET /api/x': rawReply(502, '<html>Bad Gateway</html>')})。 */
export class RawReply {
  constructor(readonly status: number, readonly text: string) {}
}
export const rawReply = (status: number, text: string) => new RawReply(status, text)

/** 按 方法+路径 配回复；没配的一律 404。 */
export function serve(table: Record<string, Reply>) {
  calls.length = 0
  routes = table
}

export function route(key: string, reply: Reply) {
  routes[key] = reply
}

export const sent = (method: string, path: string) => calls.filter(c => c.method === method && c.url.split('?')[0] === path)

// 还在路上的请求：测试看到请求发出就收尾时，回包和后续（通知编辑器、改状态）可能等到页面环境拆掉才跑，
// 碰 window 就报错。每条测试收尾先等它们回来（故意挂着不回的最多等 2 秒，之后不再等它，免得拖慢后面每一条）。
const inflight = new Set<Promise<Response>>()
afterEach(async () => {
  const pending = Promise.allSettled([...inflight])
  await Promise.race([pending, new Promise(resolve => setTimeout(resolve, 2000))])
  inflight.clear()
  for (let i = 0; i < 3; i++) await new Promise(resolve => setTimeout(resolve, 0))
})

export function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const reply = respond(input, init)
  inflight.add(reply)
  void reply.finally(() => inflight.delete(reply)).catch(() => {})
  return reply
}

async function respond(input: RequestInfo | URL, init: RequestInit): Promise<Response> {
  const url = String(input)
  const method = (init.method ?? 'GET').toUpperCase()
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
  calls.push({ url, method, body })
  const key = `${method} ${url.split('?')[0]}`
  let status = 200
  let payload: unknown
  let raw: string | null = null
  if (!(key in routes)) {
    status = 404
    payload = { error: `没配这个接口：${key}` }
  } else {
    const reply = routes[key]
    const value = typeof reply === 'function' ? await (reply as (b: unknown, u: string) => unknown)(body, url) : reply
    if (value instanceof Failure) {
      status = value.status
      payload = { error: value.error }
    } else if (value instanceof RawReply) {
      status = value.status
      raw = value.text
    } else payload = value
  }
  const text = raw ?? (payload === undefined ? '' : JSON.stringify(payload))
  return { ok: status >= 200 && status < 300, status, text: async () => text, json: async () => JSON.parse(text || '{}') } as Response
}

// 内核在前端目录外、路径里有中文：拼出来的绝对路径 vite 取不到，交给 glob 在转换时就解析好（只登记，用到才加载）。
const kernelModules = import.meta.glob('../../public/js/**/*.{js,mjs}')

/** 替换 lib/kernel 的 kernel()：直接取仓库里的内核模块。 */
export function kernelFromPublic<T>(path: string): Promise<T> {
  const load = kernelModules[`../../public/js/${path}`]
  if (!load) return Promise.reject(new Error(`内核里没有 ${path}`))
  return load() as Promise<T>
}

export function publicModule<T>(path: string): Promise<T> {
  return kernelFromPublic<T>(path)
}

/** 打开一个 lark-design Select 并点选项（选项不到 40 个时没有 option 角色，按文字找）。 */
export async function chooseOption(combobox: HTMLElement, text: string) {
  const selector = combobox.closest('.lark-select__selector') as HTMLElement
  fireEvent.mouseDown(selector)
  const item = await waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('.lark-select__list__item')].find(el => el.textContent?.includes(text))
    if (!found) throw new Error(`下拉里没有「${text}」`)
    return found
  })
  fireEvent.click(item)
}

/** 点 Popconfirm 里的确认键。 */
export async function confirmPop(okText: string) {
  const dialog = await screen.findByRole('alertdialog')
  const ok = [...dialog.querySelectorAll('button')].find(b => b.textContent?.includes(okText))
  if (!ok) throw new Error(`确认框里没有「${okText}」`)
  fireEvent.click(ok)
}

/** 后台各页由登录后的外壳画，页头的页签按当前用户的权限列；测试里用超级管理员。 */
export const SUPER_ADMIN: CurrentUser = {
  id: 'ou_admin',
  name: '测试管理员',
  auth_mode: 'feishu',
  role: 'super_admin',
  capabilities: { feishu_documents: true, rule_admin: true, rule_super_admin: true, agent: false },
}

export function renderAdmin(ui: ReactElement) {
  return render(ui, { wrapper: ({ children }: { children: ReactNode }) => createElement(UserContext, { value: SUPER_ADMIN }, children) })
}
