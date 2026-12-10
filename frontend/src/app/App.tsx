import { createContext, use, useState, type ReactNode } from 'react'
import { Shell } from 'lark-design'
import { AdminPage } from '../admin/AdminPage'
import { EditorPage } from '../editor/EditorPage'
import { authSession } from '../lib/auth'
import { navigate, openSection, useRoute } from '../lib/route'
import { AgentConnect } from './AgentConnect'
import { adminSectionsFor } from './nav'
import { useUser } from './user'

// 顶栏右边放页面动作的那一格：编辑页把复制这些按钮挂进来（红线 4），后台页不挂。
const ActionSlot = createContext<HTMLElement | null>(null)
export const useActionSlot = () => use(ActionSlot)

/**
 * 整页外壳：没有侧边栏（2026-12-10 用户：「不需要有侧边栏」），顶栏只放标志、页面动作和右上角头像菜单；
 * 不放导航，规则后台从头像菜单进，后台页头左上角回到排版（同日用户：「规则后台放在头像展开的菜单里」）。
 */
function AppShell({ children }: { children: ReactNode }) {
  const user = useUser()
  const [agentOpen, setAgentOpen] = useState(false)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const admin = adminSectionsFor(user)

  const menuItems = [
    ...(admin.length ? [{ key: 'admin', label: '规则后台' }] : []),
    ...(user.capabilities.agent ? [{ key: 'agent', label: '接入智能体' }] : []),
    ...(user.feishu === 'required' ? [{ key: 'feishu', label: '授权飞书云文档' }] : []),
    { key: 'logout', label: '退出登录' },
  ]
  const onMenu = async (key: string) => {
    const auth = await authSession()
    if (key === 'admin') openSection(`admin/${admin[0].key}`)
    else if (key === 'agent') setAgentOpen(true)
    else if (key === 'feishu') location.assign(auth.feishuGrantURL())
    // 退完去登录页（登录中心连不上也去），登回来回到这一页
    else if (key === 'logout') await auth.logoutSession()
  }

  return (
    <>
      <Shell
        layout="topnav"
        brand={{ logo: <img src="fbif-logo.png" alt="" width={20} height={20} />, name: 'FBIF 排版工具' }}
        nav={[]}
        headerExtra={<span ref={setSlot} className="app-actions" />}
        account={{ name: user.name, avatar: user.avatar_url, menu: { items: menuItems, onClick: key => void onMenu(key) } }}
      >
        <ActionSlot value={slot}>{children}</ActionSlot>
      </Shell>
      <AgentConnect open={agentOpen} onClose={() => setAgentOpen(false)} />
    </>
  )
}

export function App() {
  const user = useUser()
  const route = useRoute()
  // 编辑页打开过就一直挂着，去后台只藏起来：回来稿子和本篇改动都在，后台改的规则自己套上（真用检查 2026-12-10）
  const [editorChannel, setEditorChannel] = useState(route.page === 'editor' ? route.channel : null)
  if (route.page === 'editor' && route.channel !== editorChannel) setEditorChannel(route.channel)
  const sections = adminSectionsFor(user)
  const section = route.page === 'admin' ? sections.find(s => s.key === route.section) : undefined
  if (route.page === 'admin' && !section) {
    // 没权限或地址不对：有后台权限去第一页，没有回编辑器
    queueMicrotask(() => navigate(sections.length ? `admin/${sections[0].key}` : 'mp', { replace: true }))
  }
  return (
    <AppShell>
      {editorChannel && <EditorPage key={editorChannel} channel={editorChannel} active={route.page === 'editor'} />}
      {section && <AdminPage section={section.key} />}
    </AppShell>
  )
}
