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

// 页面主动作：
//   - 桌面端挂在顶栏右侧（红线 4）；手机端沉到底部拇指单手操作栏（2026-12-22 用户拍板方案 3），下拉菜单向上展开。
//   - 公众号平台：维持「复制全文」主按钮，复制成功后显示粘贴目标入口；
//   - FoodTalks（有发稿权限）：手动贴链接显示组合主按钮「发布到 FoodTalks | ⌄」（下拉只留「复制正文」）；自动转载待审单在左侧配次按钮「不发」，已标不发/下线/关闭态只留次按钮「复制正文」；
//   - FoodTalks（无发稿权限）：单颗干净蓝色主按钮「复制正文」（无下拉箭头、不在顶栏叠外链，复制成功后在顶部提示条提供「打开 FoodTalks 后台」）；
//   - FoodTalks 发布成功后：切为「下线」（8 小时内）+「查看官网文章」（外链直达）。
export function CopyActions({
  ctl,
  state,
  channel,
  publish,
  mobile = false,
}: {
  ctl: EditorController
  state: EditorState
  channel: 'mp' | 'ft'
  publish?: SitePublishController | null
  mobile?: boolean
}) {
  const chrome = state.chrome!
  const { tone, label } = chrome.copy
  const copied = tone === 'success' || tone === 'warning'
  const locked = chrome.view !== 'article' || state.rule.state !== 'resolved'
  const btnSize = mobile ? 'lg' : 'md'

  // 1. 发布成功态（自动转载或人工直发）：下线（8 小时内）+ 查看官网文章
  if (channel === 'ft' && publish?.enabled && publish.publishedUrl) {
    return (
      <>
        {publish.canUnpublish && (
          <Button size={btnSize} variant="outlined" onClick={publish.openUnpublishModal}>
            下线
          </Button>
        )}
        <Button
          size={btnSize}
          variant="filled"
          color="primary"
          block={mobile}
          className={mobile ? 'ed-m-cta-btn' : undefined}
          icon={<Icons.ExternalLink />}
          iconPosition="end"
          href={publish.publishedUrl}
          target="_blank"
        >
          查看官网文章
        </Button>
      </>
    )
  }

  // 还没有正文内容（空态）时，不出现发布和复制按钮，避免无意义灰按钮干扰视线。
  if (chrome.view !== 'article') return null

  // 2. FoodTalks 有发稿权限编辑：
  //    手动贴链接显示组合主按钮「发布到 FoodTalks | ⌄」；自动转载待审单加次按钮「不发」（阻断风险下仍可点不发）；
  //    自动转载已不发/已下线/已关闭等非待审终态，收起发布按钮，只留次按钮「复制正文」。
  if (channel === 'ft' && publish?.enabled) {
    const job = publish.reprint
    const awaiting = !!job && job.stage === 'awaiting_review'
    if (publish.isReprintMode && job && !awaiting) {
      return (
        <Button
          size={btnSize}
          variant="outlined"
          block={mobile}
          className={mobile ? 'ed-m-cta-btn' : undefined}
          icon={<Icons.Copy />}
          onClick={() => void publish.copyCurrentRich()}
        >
          复制正文
        </Button>
      )
    }
    const showReject = publish.isReprintMode && awaiting && job.can_reject
    const copyDisabled = publish.isReprintMode ? !job || publish.reprintLoading : locked
    const publishDisabled = publish.isReprintMode
      ? !awaiting || publish.hasBlockRisk || publish.reprintLoading
      : locked || publish.hasBlockRisk
    const showBlockTip = publish.hasBlockRisk && (publish.isReprintMode ? awaiting : !locked)
    const allDisabled = publishDisabled && copyDisabled
    const publishLabel = publish.publishing ? '查看发布进度' : mobile && showReject ? '发布文章' : '发布到 FoodTalks'
    const publishBtn = (
      <Button
        size={btnSize}
        variant="filled"
        color="primary"
        className={mobile ? 'ed-m-split-main' : undefined}
        disabled={publishDisabled}
        loading={publish.precheckLoading}
        onClick={() => void publish.openPublishConfirm()}
      >
        {publishLabel}
      </Button>
    )
    return (
      <>
        {!mobile && !publish.isReprintMode && chrome.retry.visible && (
          <Button variant="outlined" icon={<Icons.Refresh />} loading={chrome.retry.busy} onClick={ctl.retryUpload}>
            重试上传
          </Button>
        )}
        {showReject && (
          <Button size={btnSize} variant="outlined" disabled={publish.reprintLoading} onClick={publish.openRejectModal}>
            不发
          </Button>
        )}
        <span className={`lark-dropdown-button ed-split-primary${mobile ? ' ed-split-primary--mobile' : ''}${allDisabled ? ' is-disabled' : ''}`}>
          {showBlockTip ? (
            <Tooltip title="存在阻断级风险，请先修改正文消除风险后再发布">
              <span className={mobile ? 'ed-copy-more ed-copy-more--grow' : 'ed-copy-more'}>{publishBtn}</span>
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
            placement={mobile ? 'topRight' : 'bottomRight'}
            trigger="click"
          >
            {overlayTrigger(
              'ed-copy-more',
              '更多复制方式',
              <Button
                size={btnSize}
                variant="filled"
                color="primary"
                shape="square"
                icon={mobile ? <Icons.ChevronUp /> : <Icons.ChevronDown />}
                disabled={copyDisabled}
                aria-label="更多复制方式"
              />,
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
      size={btnSize}
      variant="filled"
      color={dangerCopy ? 'danger' : 'primary'}
      block={mobile}
      className={mobile ? 'ed-m-cta-btn' : undefined}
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
      {!mobile && chrome.retry.visible && (
        <Button variant="outlined" icon={<Icons.Refresh />} loading={chrome.retry.busy} onClick={ctl.retryUpload}>
          重试上传
        </Button>
      )}
      {channel === 'mp' &&
        copied &&
        state.pasteTargets.map(target => (
          <Button
            key={target.url}
            size={btnSize}
            variant="outlined"
            className={mobile ? 'ed-m-target-btn' : undefined}
            icon={<Icons.ExternalLink />}
            iconPosition="end"
            href={target.url}
            target="_blank"
          >
            {target.label}
          </Button>
        ))}
      {copyButton}
    </>
  )
}
