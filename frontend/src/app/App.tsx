import { useState } from 'react'
import { Shell, openToast } from 'lark-design'
import { AdminPage } from '../admin/AdminPage'
import { EditorPage } from '../editor/EditorPage'
import { authSession } from '../lib/auth'
import { navigate, openSection, useRoute } from '../lib/route'
import { AgentConnect } from './AgentConnect'
import { adminSectionsFor, navFor } from './nav'
import { useUser } from './user'

// 侧边栏收起展开记在本机，编辑页、后台各记各的：编辑页默认收起，把地方让给预览。
const COLLAPSE_KEY = { editor: 'layout_shell_collapsed_editor', admin: 'layout_shell_collapsed_admin' } as const

function readCollapsed(page: 'editor' | 'admin') {
  try {
    const value = localStorage.getItem(COLLAPSE_KEY[page])
    return value === null ? page === 'editor' : value === '1'
  } catch {
    return page === 'editor'
  }
}

function writeCollapsed(page: 'editor' | 'admin', collapsed: boolean) {
  try {
    localStorage.setItem(COLLAPSE_KEY[page], collapsed ? '1' : '0')
  } catch {
    // 记不下来就下次按默认
  }
}

export function App() {
  const user = useUser()
  const route = useRoute()
  const [collapsed, setCollapsed] = useState(() => ({ editor: readCollapsed('editor'), admin: readCollapsed('admin') }))
  const [agentOpen, setAgentOpen] = useState(false)
  const sections = adminSectionsFor(user)
  const section = route.page === 'admin' ? sections.find(s => s.key === route.section) : undefined
  if (route.page === 'admin' && !section) {
    // 没权限或地址不对：有后台权限去第一页，没有回编辑器
    queueMicrotask(() => navigate(sections.length ? `admin/${sections[0].key}` : 'mp', { replace: true }))
  }
  const page = route.page
  const selectedKey = page === 'admin' && section ? `admin/${section.key}` : 'editor'

  const menuItems = [
    ...(user.capabilities.agent ? [{ key: 'agent', label: '接入智能体' }] : []),
    ...(user.feishu === 'required' ? [{ key: 'feishu', label: '授权飞书云文档' }] : []),
    { key: 'logout', label: '退出登录' },
  ]
  const onMenu = async (key: string) => {
    const auth = await authSession()
    if (key === 'agent') setAgentOpen(true)
    else if (key === 'feishu') location.assign(auth.feishuGrantURL())
    else if (key === 'logout') {
      try {
        await auth.logoutSession()
      } catch (error) {
        openToast((error as Error).message || '退出没成功，请再试一次', { type: 'error' })
      }
    }
  }

  return (
    <>
      <Shell
        layout="fluid-floating"
        brand={{ logo: <img src="fbif-logo.png" alt="" width={20} height={20} />, name: 'FBIF 排版' }}
        nav={navFor(user)}
        selectedKey={selectedKey}
        onSelect={openSection}
        collapsed={collapsed[page]}
        onCollapsedChange={next => {
          writeCollapsed(page, next)
          setCollapsed(prev => ({ ...prev, [page]: next }))
        }}
        account={{ name: user.name, avatar: user.avatar_url, menu: { items: menuItems, onClick: key => void onMenu(key) } }}
      >
        {page === 'admin' ? section && <AdminPage section={section.key} /> : <EditorPage key={route.channel} channel={route.channel} />}
      </Shell>
      <AgentConnect open={agentOpen} onClose={() => setAgentOpen(false)} />
    </>
  )
}
