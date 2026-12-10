import { ShellPage, type ShellPageProps } from 'lark-design'
import { adminSectionsFor } from '../app/nav'
import { useUser } from '../app/user'
import { openSection, useRoute } from '../lib/route'

type Props = Omit<ShellPageProps, 'title' | 'back' | 'tabs' | 'activeTab' | 'defaultActiveTab' | 'onTabChange'>

/**
 * 后台各页的页头：左上角回到排版、标题规则后台、下面一排页签切各页，都只在这一处；页面只给自己的动作和内容。
 * 顶栏不放导航，后台从头像菜单进（2026-12-10 用户：「规则后台放在头像展开的菜单里」）。
 */
export function AdminShellPage(props: Props) {
  const user = useUser()
  const route = useRoute()
  return (
    <ShellPage
      {...props}
      back={{ label: '回到排版', onClick: () => openSection('editor') }}
      title="规则后台"
      tabs={adminSectionsFor(user).map(s => ({ key: s.key, label: s.label }))}
      activeTab={route.page === 'admin' ? route.section : undefined}
      onTabChange={key => openSection(`admin/${key}`)}
    />
  )
}
