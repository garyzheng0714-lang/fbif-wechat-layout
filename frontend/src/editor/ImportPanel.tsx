import { useMemo } from 'react'
import { Avatar, Button, Icons, Loading, Notice, Progress, Radio, RadioGroup, Select, UploadFileList, type SelectOption } from 'lark-design'
import { AccountAvatarButton, useAccountMenu } from '../app/App'
import { BottomPanel } from './BottomPanel'
import { CheckCard } from './CheckCard'
import { Composer } from './Composer'
import { ReprintImportSummary, SiteImportSummary, SitePanels } from './SitePanel'
import type { EditorController, EditorState } from './controller'
import type { SitePublishController } from './site-publish'

type Props = {
  ctl: EditorController
  state: EditorState
  channel: 'mp' | 'ft'
  publish?: SitePublishController | null
  onOpenFeedback?: () => void
  showFooter?: boolean
}

/** 编辑器底部个人账号与反馈栏：桌面端固定在左栏底角，手机窄屏沉到整页最底部，不横切在屏幕正中。 */
export function EditorAsideFooter({ onOpenFeedback }: { onOpenFeedback?: () => void }) {
  const accountMenu = useAccountMenu()
  if (!accountMenu && !onOpenFeedback) return null
  return (
    <div className="ed-aside-foot">
      <AccountAvatarButton />
      {onOpenFeedback && (
        <Button
          size="md"
          variant="icon"
          className="ed-feedback-btn"
          icon={<Icons.MessageText />}
          aria-label="反馈"
          tooltip="反馈"
          onClick={onOpenFeedback}
        />
      )}
    </div>
  )
}

// 左栏：账号和载体、导入框（FoodTalks 导入后收成一行）、导入进度和提示、底部区域、AI 校对（FoodTalks 换成文章顶部信息、底部拖尾）、底部反馈入口。
export function ImportPanel({ ctl, state, channel, publish, onOpenFeedback, showFooter = true }: Props) {
  const chrome = state.chrome!
  const progress = chrome.progress
  const site = channel === 'ft' ? state.site : null
  const mp = ctl.mp()
  const reprintMode = channel === 'ft' && !!publish?.enabled && publish.isReprintMode
  const collapsed = !!site?.collapsed && !!site.imported
  // 图片没传上去：红色提示，重试键在顶栏（红线 4）。这时再报错（比如复制被挡）说的是同一件事，
  // 合成一条：刚才的报错当标题，传图失败和重试去处写在下面（真用检查 2026-12-10：两个红框叠着）。
  const uploadFailed = chrome.retry.visible && chrome.status ? chrome.status : ''
  // 报错里多半已经叫人重试上传，第二行只补几张、按钮在哪，不再说一遍
  const failure = chrome.error
    ? { title: chrome.error, detail: uploadFailed && `${uploadFailed}，重试上传在右上角` }
    : uploadFailed ? { title: uploadFailed, detail: '点右上角重试上传再传一次' } : null
  return (
    <div className="ed-aside">
      <div className="ed-aside-body">
        {state.fatal && <Notice type="error" title={state.fatal} />}
        {state.update && (
          <Notice type="info" title="排版工具有新版本" action={<Button size="sm" variant="outlined" onClick={state.update}>刷新</Button>} />
        )}
        {publish?.noPermissionForJob && (
          <Notice type="warning" title="当前账号没有官网审改权限，请联系管理员开通后再打开自动转载单" />
        )}
        <AccountRow ctl={ctl} state={state} channel={channel} />
        {reprintMode ? (
          <>
            {publish.reprintLoading && <Loading size="sm" direction="horizontal" tip="正在载入自动转载定稿" className="ed-url-busy" />}
            {publish.reprintError && <Notice type="error" title={publish.reprintError} />}
            {publish.reprint && <ReprintImportSummary job={publish.reprint} />}
            {publish.reprintStatusNote && <Notice type="info" title={publish.reprintStatusNote} />}
          </>
        ) : collapsed ? (
          <SiteImportSummary ctl={ctl} imported={site!.imported!} />
        ) : (
          <Composer ctl={ctl} state={state} />
        )}
        {state.feishu.selection && (
          <UploadFileList
            files={[{ uid: 'feishu', name: state.feishu.selection.title, subtitle: state.feishu.selection.status, icon: <Icons.FileText /> }]}
            operations={[{ key: 'cancel', icon: <Icons.Close />, label: '取消导入', onClick: () => ctl.feishuCancel() }]}
          />
        )}
        {chrome.file && !collapsed && !reprintMode && (
          <UploadFileList
            files={[{ uid: 'file', name: chrome.file.name, subtitle: fileSize(chrome.file.size) }]}
            operations={[{ key: 'remove', icon: <Icons.Close />, label: '移除', onClick: () => ctl.removeFile() }]}
          />
        )}
        {/* 链接在抓原文时总量未知：只转圈说在做什么（红线 2：进度在导入卡里，不拿百分比充数） */}
        {state.urlBusy && !progress.visible && <Loading size="sm" direction="horizontal" tip="正在提取原文" className="ed-url-busy" />}
        {progress.visible && (
          <div className="ed-progress">
            <span className="ed-progress-text">{progress.text}</span>
            {/* 还不知道总量时只说在做哪一步，不拿 0% 充数（红线 2） */}
            {progress.known !== false && (
              <Progress percent={progress.percent} status={progress.complete ? 'success' : 'normal'} label="导入进度" />
            )}
          </div>
        )}
        {failure && <Notice type="error" title={failure.title}>{failure.detail || null}</Notice>}
        {state.rule.message && (
          <Notice
            type={state.rule.state === 'failed' ? 'error' : 'warning'}
            title={state.rule.message}
            action={<Button size="sm" variant="outlined" onClick={ctl.retryRules}>重试</Button>}
          />
        )}
        {state.restore && (
          <Notice
            type="warning"
            title={`检测到旧草稿，但它使用了不同的${state.restore.mismatches.join('、')}，未自动恢复。`}
            closable
            onClose={ctl.dismissRestore}
            action={
              <span className="ed-notice-actions">
                <Button size="sm" variant="outlined" onClick={() => ctl.restorePending(false)}>恢复原稿</Button>
                <Button size="sm" variant="outlined" onClick={() => ctl.restorePending(true)}>按当前规则重排</Button>
              </span>
            }
          />
        )}
        {site && chrome.layoutNotice && <Notice type="warning" title="请核对排版">{chrome.layoutNotice}</Notice>}
        {chrome.status && !uploadFailed && <div className="ed-status">{chrome.status}</div>}
        {mp && state.mp?.bottom && <BottomPanel mp={mp} view={state.mp.bottom} />}
        {mp && state.mp?.check && <CheckCard actions={mp.check} check={state.mp.check} />}
        {site && <SitePanels ctl={ctl} state={state} view={site} publish={publish} />}
      </div>
      {showFooter && <EditorAsideFooter onOpenFeedback={onOpenFeedback} />}
    </div>
  )
}

// 第一行：单层账号菜单（红线 2），公众号编辑器右边是「文章 | 贴图」载体开关（红线 48）。
function AccountRow({ ctl, state }: Props) {
  const mp = ctl.mp()
  const wechatIcon = useMemo(() => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><path fill="#08A128" d="${ctl.wechatIconPath()}"/></svg>`
    return `data:image/svg+xml,${encodeURIComponent(svg)}`
  }, [ctl])
  const options: SelectOption[] = state.accounts.flatMap(group =>
    group.items.map(item => ({
      value: item.id,
      text: item.name,
      label: (
        <span className="ed-account">
          <Avatar size={20} src={group.channel === 'mp' ? wechatIcon : item.avatarUrl} alt="" />
          <span className="ed-account-name">{item.name}</span>
        </span>
      ),
    })),
  )
  return (
    <div className="ed-account-row">
      <Select
        className="ed-account-select"
        value={state.account ? state.account.parentAccountId || state.account.id : undefined}
        options={options}
        disabled={state.switching}
        onChange={id => ctl.switchAccount(id)}
      />
      {mp && state.mp?.carrier && (
        <RadioGroup type="button" value={state.mp.carrier} onChange={value => void mp.selectCarrier(value)}>
          {state.mp.carrierOptions.map(option => (
            <Radio key={option.value} value={option.value}>
              {option.label}
            </Radio>
          ))}
        </RadioGroup>
      )}
    </div>
  )
}

function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
