import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Shell } from 'lark-design'
import '../theme'
import { authSession } from '../lib/auth'
import { ReviewTool } from '../lib/review'
import { DistributePage } from './DistributePage'

// 外发改稿页：审核卡上的链接在飞书侧边栏打开，单独一页，不进编辑器侧栏。
async function boot() {
  const auth = await authSession()
  const user = await auth.ensureAuthenticatedSession().catch(() => null)
  // 没登录：内核已经在跳登录了，页面不渲染
  if (!user) return
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Shell layout="focus" brand={{ name: '分发到其他平台' }} nav={[]} account={{ name: user.name, avatar: user.avatar_url }}>
        <DistributePage search={location.search} />
      </Shell>
      <ReviewTool />
    </StrictMode>,
  )
}

void boot()
