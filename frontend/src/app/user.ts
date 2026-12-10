import { createContext, use } from 'react'
import type { CurrentUser } from '../lib/auth'

export const UserContext = createContext<CurrentUser | null>(null)

/** 当前登录的人；页面只在登录确认后才渲染，所以一定有。 */
export function useUser(): CurrentUser {
  const user = use(UserContext)
  if (!user) throw new Error('页面在登录确认前渲染了')
  return user
}
