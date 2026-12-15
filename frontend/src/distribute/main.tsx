import { Shell } from 'lark-design'
import '../theme'
import { bootPage } from '../lib/boot'
import { DistributePage } from './DistributePage'

// 外发改稿页：审核卡上的链接在飞书侧边栏打开，单独一页，不进编辑器侧栏。
bootPage({
  name: 'distribute',
  render: user => (
    <Shell layout="focus" brand={{ name: '分发到其他平台' }} nav={[]} account={{ name: user.name, avatar: user.avatar_url }}>
      <DistributePage search={location.search} />
    </Shell>
  ),
})
