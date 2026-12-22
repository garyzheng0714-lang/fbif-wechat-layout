import { Suspense, createContext, lazy, use, useState, type ReactNode } from 'react'
import { Avatar, Button, Dropdown, Loading, Shell, type MenuProps } from 'lark-design'
import { EditorPage } from '../editor/EditorPage'
import { authSession } from '../lib/auth'
import { overlayTrigger } from '../lib/overlay-trigger'
import { navigate, openSection, useRoute } from '../lib/route'
import { AgentConnect } from './AgentConnect'
import { adminSectionsFor } from './nav'
import { useUser } from './user'

// 规则后台按需加载：普通编辑打开编辑器时不提前下载后台页面和样式，切去后台时才加载。
const AdminPage = lazy(() => import('../admin/AdminPage').then(mod => ({ default: mod.AdminPage })))

// 顶栏右边放页面动作的那一格：编辑页有正文时把发布/复制按钮挂进来（红线 4），空态和后台页不挂。
const ActionSlot = createContext<HTMLElement | null>(null)
export const useActionSlot = () => use(ActionSlot)

export interface AccountMenuData {
  name: string
  avatar?: string
  menu: MenuProps
}

const AccountMenuContext = createContext<AccountMenuData | null>(null)
export const useAccountMenu = () => use(AccountMenuContext)

/** 编辑器左栏底角的用户头像菜单：向上展开「规则后台 / 接入智能体 / 授权飞书云文档 / 退出登录」。 */
export function AccountAvatarButton() {
  const account = useAccountMenu()
  if (!account) return null
  return (
    <Dropdown menu={account.menu} trigger="click" placement="topLeft">
      {overlayTrigger(
        'ed-account-trigger',
        account.name,
        <Button
          variant="icon"
          shape="circle"
          className="ed-account-avatar-btn"
          aria-label={account.name}
          icon={
            <Avatar size={28} shape="circle" src={account.avatar}>
              {account.name.slice(0, 1)}
            </Avatar>
          }
        />,
      )}
    </Dropdown>
  )
}

/**
 * 整页外壳：没有侧边栏，编辑页顶栏右上角只放发布/复制动作按钮（空态留白），头像菜单收在编辑页左栏左下角；
 * 后台页没有编辑左栏，顶栏保留头像菜单用于退出或接入智能体。
 */
function AppShell({ isAdmin, children }: { isAdmin: boolean; children: ReactNode }) {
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
  const account: AccountMenuData = {
    name: user.name,
    avatar: user.avatar_url,
    menu: { items: menuItems, onClick: key => void onMenu(key) },
  }

  return (
    <>
      <Shell
        layout="topnav"
        brand={{ logo: <img src="fbif-logo.png" alt="" width={20} height={20} />, name: 'FBIF 排版工具' }}
        nav={[]}
        headerExtra={<span ref={setSlot} className="app-actions" />}
        account={isAdmin ? account : undefined}
      >
        <AccountMenuContext value={account}>
          <ActionSlot value={slot}>{children}</ActionSlot>
        </AccountMenuContext>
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
    <AppShell isAdmin={route.page === 'admin'}>
      {editorChannel && <EditorPage key={editorChannel} channel={editorChannel} active={route.page === 'editor'} />}
      {section && (
        <Suspense
          fallback={
            <div style={{ display: 'flex', justifyContent: 'center', padding: '64px 0' }}>
              <Loading />
            </div>
          }
        >
          <AdminPage section={section.key} />
        </Suspense>
      )}
    </AppShell>
  )
}
