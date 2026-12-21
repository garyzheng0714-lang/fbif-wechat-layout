import { kernel } from './kernel'
import { AUTH_KERNEL } from './kernel-roots'

// 登录由入口统一拦截；页面开着以后的事（401 去登录、切回标签页续登录、飞书云文档授权）都在内核的 auth-session.js，这里只给它补上类型。

export interface CurrentUser {
  id: string
  name: string
  avatar_url?: string
  email?: string
  auth_mode: 'feishu' | 'password' | string
  role: string
  /** ok 已授权飞书云文档；required 要授权；none 授权不了。 */
  feishu?: 'ok' | 'required' | 'none' | string
  capabilities: {
    feishu_documents: boolean
    rule_admin: boolean
    rule_super_admin: boolean
    agent: boolean
    foodtalks_publish?: boolean
  }
}

export interface AuthSession {
  authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>
  ensureAuthenticatedSession(): Promise<CurrentUser | null>
  loadCurrentUser(): Promise<CurrentUser | null>
  logoutSession(): Promise<void>
  feishuGrantURL(): string
  takeFeishuGrantResult(): string
}

let session: Promise<AuthSession> | null = null

export function authSession(): Promise<AuthSession> {
  session ??= kernel<AuthSession>(AUTH_KERNEL).catch(error => {
    // 没取到不记住这次失败，下次再取
    session = null
    throw error
  })
  return session
}

/** 调本项目接口：401 去登录，不再往下走。 */
export async function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return (await authSession()).authFetch(input, init)
}
