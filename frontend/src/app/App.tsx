import { Suspense, createContext, lazy, use, useState, type ReactNode } from 'react'
import { Avatar, Button, Loading, Menu, Popover, Shell, Tag, type MenuProps } from 'lark-design'
import { EditorPage } from '../editor/EditorPage'
import { authSession } from '../lib/auth'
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
  email?: string
  role?: string
  menu: MenuProps
}

const AccountMenuContext = createContext<AccountMenuData | null>(null)
export const useAccountMenu = () => use(AccountMenuContext)

/** 编辑器账号入口：桌面端固定在左栏底角铺开整行并向上弹菜单；手机端放在顶栏右侧展示头像与姓名并向下弹菜单。 */
export function AccountAvatarButton({ compact = false, onFeedback }: { compact?: boolean; onFeedback?: () => void }) {
  const account = useAccountMenu()
  const [open, setOpen] = useState(false)
  if (!account) return null
  const initial = account.name.slice(0, 1)
  const subtitle = account.role || account.email
  const rawItems = account.menu.items ?? []
  const logoutIndex = rawItems.findIndex(item => item.key === 'logout')
  const menuItems = onFeedback
    ? logoutIndex >= 0
      ? [...rawItems.slice(0, logoutIndex), { key: '__feedback__', label: '问题与建议反馈' }, ...rawItems.slice(logoutIndex)]
      : [...rawItems, { key: '__feedback__', label: '问题与建议反馈' }]
    : rawItems
  const handleMenuClick: NonNullable<MenuProps['onClick']> = (key, event) => {
    setOpen(false)
    if (key === '__feedback__') {
      onFeedback?.()
      return
    }
    account.menu.onClick?.(key, event)
  }
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement={compact ? 'bottomRight' : 'topLeft'}
      mode="pure"
      content={
        <div className={compact ? 'ed-account-popover ed-account-popover--compact' : 'ed-account-popover'}>
          <div className="ed-account-popover-head">
            <Avatar size={32} shape="circle" src={account.avatar}>
              {initial}
            </Avatar>
            <div className="ed-account-popover-meta">
              <div className="ed-account-popover-title">
                <span className="ed-account-popover-name">{account.name}</span>
                {account.role && (
                  <Tag size="sm" color="blue">
                    {account.role}
                  </Tag>
                )}
              </div>
              {account.email && <div className="ed-account-popover-email">{account.email}</div>}
            </div>
          </div>
          <Menu
            {...account.menu}
            items={menuItems}
            className="ed-account-popover-menu"
            onClick={handleMenuClick}
          />
        </div>
      }
    >
      <Button
        variant="text"
        className={
          compact
            ? open
              ? 'ed-account-avatar-btn ed-account-avatar-btn--compact is-open'
              : 'ed-account-avatar-btn ed-account-avatar-btn--compact'
            : open
              ? 'ed-account-avatar-btn is-open'
              : 'ed-account-avatar-btn'
        }
        aria-label={account.name}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {compact ? (
          <span className="ed-account-compact">
            <Avatar size={24} shape="circle" src={account.avatar}>
              {initial}
            </Avatar>
            <span className="ed-account-compact-name">{account.name}</span>
          </span>
        ) : (
          <span className="ed-account-row-content">
            <Avatar size={28} shape="circle" src={account.avatar}>
              {initial}
            </Avatar>
            <span className="ed-account-row-meta">
              <span className="ed-account-row-name">{account.name}</span>
              {subtitle && <span className="ed-account-row-sub">{subtitle}</span>}
            </span>
          </span>
        )}
      </Button>
    </Popover>
  )
}

/**
 * 整页外壳：没有侧边栏，编辑页顶栏右上角只放发布/复制动作按钮（空态留白），账号入口收在编辑页左栏左下角；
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
  const roleLabel = user.role === 'super_admin' ? '超级管理员' : user.role === 'admin' ? '管理员' : undefined
  const account: AccountMenuData = {
    name: user.name,
    avatar: user.avatar_url,
    email: user.email,
    role: roleLabel,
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
