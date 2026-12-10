import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Empty, openToast } from 'lark-design'
import '../theme'
import './app.css'
import { authSession } from '../lib/auth'
import { preloadKernel } from '../lib/kernel'
import { parseRoute } from '../lib/route'
import { ReviewTool } from '../lib/review'
import { App } from './App'
import { adminSectionsFor } from './nav'
import { UserContext } from './user'

async function boot() {
  // 和登录同时开始：这一页开机要用的内核模块和预览样式一次全取上，左栏不用等它们一层层排队（2026-12-10 线上开机转圈）
  const route = parseRoute(location.pathname)
  void preloadKernel(route)
  const auth = await authSession()
  const user = await auth.ensureAuthenticatedSession()
  // 没登录、要去授权飞书：内核已经在跳了，页面不渲染
  if (!user) return
  // 另一页也顺手取上：管理员从头像菜单进后台、后台点回到排版，都不用再等
  if (route.page === 'admin') void preloadKernel({ page: 'editor', channel: 'mp' })
  else if (adminSectionsFor(user).length) void preloadKernel({ page: 'admin', section: '' })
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
