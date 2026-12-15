import { Empty, openToast } from 'lark-design'
import '../theme'
import './app.css'
import { bootPage } from '../lib/boot'
import { preloadKernel } from '../lib/kernel'
import { parseRoute } from '../lib/route'
import { App } from './App'
import { adminSectionsFor } from './nav'
import { UserContext } from './user'

const route = parseRoute(location.pathname)

bootPage({
  name: 'app',
  // 和登录同时开始：这一页开机要用的内核模块和预览样式一次全取上，左栏不用等它们一层层排队（2026-12-10 线上开机转圈）
  start: () => void preloadKernel(route),
  render: user => (
    <UserContext value={user}>
      <App />
    </UserContext>
  ),
  rendered: (user, auth) => {
    // 另一页也顺手取上：管理员从头像菜单进后台、后台点回到排版，都不用再等
    if (route.page === 'admin') void preloadKernel({ page: 'editor', channel: 'mp' })
    else if (adminSectionsFor(user).length) void preloadKernel({ page: 'admin', section: '' })
    const grant = auth.takeFeishuGrantResult()
    if (grant) openToast(grant, { type: 'warning', duration: 6000 })
  },
  // 登录状态都没取到（服务没起来、网断了）：给一句话，不留白屏。
  failed: error => <Empty className="app-boot-failed" title="排版工具没打开" description={(error as Error)?.message || '请检查网络后刷新页面'} />,
})
