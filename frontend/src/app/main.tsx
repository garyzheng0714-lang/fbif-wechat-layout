import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Empty, openToast } from 'lark-design'
import '../theme'
import './app.css'
import { authSession } from '../lib/auth'
import { ReviewTool } from '../lib/review'
import { App } from './App'
import { UserContext } from './user'

async function boot() {
  const auth = await authSession()
  const user = await auth.ensureAuthenticatedSession()
  // 没登录、要去授权飞书：内核已经在跳了，页面不渲染
  if (!user) return
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <UserContext value={user}>
        <App />
      </UserContext>
      <ReviewTool />
    </StrictMode>,
  )
  const grant = auth.takeFeishuGrantResult()
  if (grant) openToast(grant, { type: 'warning', duration: 6000 })
}

boot().catch(error => {
  // 登录状态都没取到（服务没起来、网断了）：给一句话，不留白屏。
  console.error('[app] boot failed', error)
  createRoot(document.getElementById('root')!).render(
    <Empty className="app-boot-failed" title="排版工具没打开" description={(error as Error)?.message || '请检查网络后刷新页面'} />,
  )
})
