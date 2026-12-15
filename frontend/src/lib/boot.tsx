import { StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { authSession, type AuthSession, type CurrentUser } from './auth'
import { ReviewTool } from './review'

// 开一页（排版工具主页、外发改稿页都走这里）：先登录，没登录时内核已经在跳登录了，页面不画；
// 登录了画出这一页（带审阅工具）；开不起来时有 failed 就画它，没有就留空。

export function bootPage({
  name,
  start,
  render,
  rendered,
  failed,
}: {
  /** 出错时日志里的名字。 */
  name: string
  /** 和登录同时开始的事（预取这一页的内核）。 */
  start?: () => void
  render: (user: CurrentUser) => ReactNode
  /** 画上以后的事（预取别的页、飞书授权结果提示）。 */
  rendered?: (user: CurrentUser, auth: AuthSession) => void
  failed?: (error: unknown) => ReactNode
}) {
  const root = () => createRoot(document.getElementById('root')!)
  const run = async () => {
    start?.()
    const auth = await authSession()
    const user = await auth.ensureAuthenticatedSession()
    if (!user) return
    root().render(
      <StrictMode>
        {render(user)}
        <ReviewTool />
      </StrictMode>,
    )
    rendered?.(user, auth)
  }
  run().catch(error => {
    console.error(`[${name}] boot failed`, error)
    if (failed) root().render(failed(error))
  })
}
