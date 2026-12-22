import { Button, Dropdown, Icons, Toast, Tooltip, openMsg } from 'lark-design'
import { overlayTrigger } from '../lib/overlay-trigger'
import type { EditorController, EditorState } from './controller'
import { FOODTALKS_ADMIN_URL } from './paste'
import type { SitePublishController } from './site-publish'

/** FoodTalks 编辑器复制正文成功后的顶部提示条：附有框外链按钮直达管理后台，单行紧凑。 */
export function showFoodTalksCopiedToast(message = '已复制正文', type: 'success' | 'warning' = 'success') {
  let close = () => {}
  close = openMsg(
    <Toast
      className="ed-copy-toast"
      type={type}
      closable
      onClose={e => {
        e.preventDefault()
        close()
      }}
      action={
        <Button size="sm" variant="outlined" icon={<Icons.ExternalLink />} iconPosition="end" href={FOODTALKS_ADMIN_URL} target="_blank">
          打开 FoodTalks 后台
        </Button>
      }
    >
      {message}
    </Toast>,
    { placement: 'top', duration: 6000, animation: 'toast--animation' },
  )
  return close
}

function ftCopyLabel(label: string): string {
  if (label === '复制全文') return '复制正文'
  if (label === '已复制') return '已复制正文'
  return label
}

// 顶栏的页面动作（红线 4）：
//   - 公众号平台：维持「复制全文」主按钮，复制成功后显示粘贴目标入口；
//   - FoodTalks（有发稿权限，自动转载与手动贴链接完全统一）：1 颗组合主按钮「发布到 FoodTalks | ⌄」（下拉只留「复制正文」）；
//   - FoodTalks（无发稿权限）：单颗干净蓝色主按钮「复制正文」（无下拉箭头、不在顶栏叠外链，复制成功后在顶部提示条提供「打开 FoodTalks 后台」）；
//   - FoodTalks 发布成功后：切为「下线」（8 小时内）+「查看官网文章」（外链直达）。
export function CopyActions({
  ctl,
  state,
  channel,
  publish,
}: {
  ctl: EditorController
  state: EditorState
  channel: 'mp' | 'ft'
  publish?: SitePublishController | null
}) {
  const chrome = state.chrome!
  const { tone, label } = chrome.copy
  const copied = tone === 'success' || tone === 'warning'
  const locked = chrome.view !== 'article' || state.rule.state !== 'resolved'

  // 1. 发布成功态（自动转载或人工直发）：下线（8 小时内）+ 查看官网文章
  if (channel === 'ft' && publish?.enabled && publish.publishedUrl) {
    return (
      <>
        {publish.canUnpublish && (
          <Button variant="outlined" onClick={publish.openUnpublishModal}>
            下线
          </Button>
        )}
        <Button variant="filled" color="primary" icon={<Icons.ExternalLink />} iconPosition="end" href={publish.publishedUrl} target="_blank">
          查看官网文章
        </Button>
      </>
    )
  }

  // 还没有正文内容（空态）时，右上角不出现发布和复制按钮，避免无意义灰按钮干扰视线。
  if (chrome.view !== 'article') return null

  // 2. FoodTalks 有发稿权限编辑（自动转载与手动贴链接完全一致）：
  //    优先显示「发布到 FoodTalks」，右侧下拉只提供「复制正文」
  if (channel === 'ft' && publish?.enabled) {
    const job = publish.reprint
    const awaiting = !!job && job.stage === 'awaiting_review'
    const copyDisabled = publish.isReprintMode ? !job || publish.reprintLoading : locked
    const publishDisabled = publish.isReprintMode
      ? !awaiting || publish.hasBlockRisk || publish.reprintLoading
      : locked || publish.hasBlockRisk
    const showBlockTip = publish.hasBlockRisk && (publish.isReprintMode ? awaiting : !locked)
    const allDisabled = publishDisabled && copyDisabled
    const publishBtn = (
      <Button
        variant="filled"
        color="primary"
        disabled={publishDisabled}
        loading={publish.precheckLoading}
        onClick={() => void publish.openPublishConfirm()}
      >
        发布到 FoodTalks
      </Button>
    )
    return (
      <>
        {!publish.isReprintMode && chrome.retry.visible && (
          <Button variant="outlined" icon={<Icons.Refresh />} loading={chrome.retry.busy} onClick={ctl.retryUpload}>
            重试上传
          </Button>
        )}
        <span className={`lark-dropdown-button ed-split-primary${allDisabled ? ' is-disabled' : ''}`}>
          {showBlockTip ? (
            <Tooltip title="存在阻断级风险，请先修改正文消除风险后再发布">
              <span className="ed-copy-more">{publishBtn}</span>
            </Tooltip>
          ) : (
            publishBtn
          )}
          <Dropdown
            menu={{
              items: [{ key: 'copy', label: '复制正文' }],
              onClick: () => void publish.copyCurrentRich(),
              style: { minWidth: 167 },
            }}
            placement="bottomRight"
            trigger="click"
          >
            {overlayTrigger(
              'ed-copy-more',
              '更多复制方式',
              <Button variant="filled" color="primary" shape="square" icon={<Icons.ChevronDown />} disabled={copyDisabled} aria-label="更多复制方式" />,
            )}
          </Dropdown>
        </span>
      </>
    )
  }

  // 3. 无发稿权限的 FoodTalks：单颗蓝色主按钮「复制正文」，不叠下拉与外链按钮；
  //    公众号平台：保持原样「复制全文」与复制后的后台跳转入口。
  const dangerCopy = tone === 'danger' || tone === 'warning'
  const displayLabel = channel === 'ft' ? ftCopyLabel(label) : label
  const copyButton = (
    <Button
      variant="filled"
      color={dangerCopy ? 'danger' : 'primary'}
      icon={copied ? <Icons.Check /> : <Icons.Copy />}
      loading={chrome.copying || tone === 'pending'}
      disabled={locked}
      onClick={ctl.copy}
    >
      {displayLabel}
    </Button>
  )
  return (
    <>
      {chrome.retry.visible && (
        <Button variant="outlined" icon={<Icons.Refresh />} loading={chrome.retry.busy} onClick={ctl.retryUpload}>
          重试上传
        </Button>
      )}
      {channel === 'mp' &&
        copied &&
        state.pasteTargets.map(target => (
          <Button key={target.url} variant="outlined" icon={<Icons.ExternalLink />} iconPosition="end" href={target.url} target="_blank">
            {target.label}
          </Button>
        ))}
      {copyButton}
    </>
  )
}
