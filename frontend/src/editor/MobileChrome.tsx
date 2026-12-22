import { useMemo } from 'react'
import { Badge, Button, Drawer, Icons, Loading, Notice, UploadFileList } from 'lark-design'
import { AccountAvatarButton } from '../app/App'
import { BottomPanel } from './BottomPanel'
import { CheckCard, type CheckCardActions } from './CheckCard'
import { Composer } from './Composer'
import { CopyActions } from './CopyActions'
import { AccountRow, ImportStatusNotices, fileSize } from './ImportPanel'
import { ReprintImportSummary, SitePanels } from './SitePanel'
import type { EditorController, EditorState } from './controller'
import type { SitePublishController } from './site-publish'

export type MobileDrawerKind = 'check' | 'panel' | null

/** 手机端专属精简顶栏（52px）：空态显示品牌 + 头像姓名；有稿态切为「← 换一篇」/「查看原文」+ 居中当前账号 + 头像姓名。 */
export function MobileHeader({
  state,
  publish,
  hasArticle,
  reprintMode,
  onSwitchArticle,
  onOpenFeedback,
}: {
  state: EditorState
  publish?: SitePublishController | null
  hasArticle: boolean
  reprintMode: boolean
  onSwitchArticle: () => void
  onOpenFeedback: () => void
}) {
  const accountName = state.account?.accountName || ''
  const inArticle = hasArticle || reprintMode

  return (
    <header className="ed-m-header">
      <div className="ed-m-header-left">
        {!inArticle ? (
          <div className="ed-m-brand">
            <img src="fbif-logo.png" alt="" width={20} height={20} />
            <span className="ed-m-brand-name">FBIF 排版工具</span>
          </div>
        ) : reprintMode ? (
          publish?.reprint?.source_url ? (
            <Button
              size="sm"
              variant="outlined"
              icon={<Icons.ExternalLink />}
              iconPosition="end"
              href={publish.reprint.source_url}
              target="_blank"
            >
              查看原文
            </Button>
          ) : (
            <span className="ed-m-header-tag">自动转载</span>
          )
        ) : (
          <Button size="sm" variant="text" className="ed-m-back-btn" icon={<Icons.ChevronLeft />} onClick={onSwitchArticle}>
            换一篇
          </Button>
        )}
      </div>
      {inArticle && accountName && <div className="ed-m-header-title">{accountName}</div>}
      <div className="ed-m-header-right">
        <AccountAvatarButton compact onFeedback={onOpenFeedback} />
      </div>
    </header>
  )
}

/** 手机端空态：上方留白居中一句轻引导，下方把账号切换和导入框沉到拇指区（2026-12-22 方案 3）。 */
export function MobileEmptyDock({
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
  const isSticker = channel === 'mp' && state.mp?.carrier === 'sticker'
  return (
    <div className="ed-m-empty-dock">
      <div className="ed-m-hero">
        <span className="ed-m-hero-icon" aria-hidden="true">
          <Icons.FileText />
        </span>
        <div className="ed-m-hero-title">今天要排哪一篇？</div>
        <div className="ed-m-hero-desc">
          {isSticker ? '粘贴贴图文案，排好后一键复制' : '粘贴链接、正文或上传 Word，排好后全屏审阅'}
        </div>
      </div>
      <div className="ed-m-dock-bottom">
        <ImportStatusNotices ctl={ctl} state={state} channel={channel} publish={publish} inlineRetry />
        <AccountRow ctl={ctl} state={state} />
        <Composer ctl={ctl} state={state} />
      </div>
    </div>
  )
}

/** 手机端有稿态顶部紧贴提示条：仅在出错、载入中、上传失败或待核对排版时出现，平时零占位。 */
export function MobileArticleBanners({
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
  const site = channel === 'ft' ? state.site : null
  const reprintMode = channel === 'ft' && !!publish?.enabled && publish.isReprintMode
  const uploadFailed = chrome.retry.visible && chrome.status ? chrome.status : ''
  const failure = chrome.error
    ? { title: chrome.error, detail: uploadFailed }
    : uploadFailed
      ? { title: uploadFailed, detail: '' }
      : null

  const showBlockBanner =
    channel === 'ft' &&
    !!publish?.enabled &&
    publish.hasBlockRisk &&
    (!reprintMode || publish.reprint?.stage === 'awaiting_review')

  const hasAny =
    !!state.fatal ||
    !!state.update ||
    !!publish?.noPermissionForJob ||
    (reprintMode && (publish.reprintLoading || !!publish.reprintError || !!publish.reprintStatusNote)) ||
    showBlockBanner ||
    (state.urlBusy && !chrome.progress.visible) ||
    chrome.progress.visible ||
    !!failure ||
    !!state.rule.message ||
    !!state.restore ||
    (!!site && !!chrome.layoutNotice)

  if (!hasAny) return null

  return (
    <div className="ed-m-banners">
      {state.fatal && <Notice type="error" title={state.fatal} />}
      {state.update && (
        <Notice type="info" action={<Button size="sm" variant="outlined" onClick={state.update}>刷新</Button>}>
          排版工具有新版本
        </Notice>
      )}
      {publish?.noPermissionForJob && (
        <Notice type="warning" title="当前账号没有官网审改权限，请联系管理员开通后再打开自动转载单" />
      )}
      {reprintMode && publish.reprintLoading && <Loading size="sm" direction="horizontal" tip="正在载入自动转载定稿" className="ed-url-busy" />}
      {reprintMode && publish.reprintError && <Notice type="error" title={publish.reprintError} />}
      {reprintMode && publish.reprintStatusNote && <Notice type="info" title={publish.reprintStatusNote} />}
      {showBlockBanner && (
        <Notice type="error" title="存在阻断级风险，暂不可发布">
          {publish?.reprint?.risk_headline || '请点左下角 AI 校对核对风险，或点下方不发'}
        </Notice>
      )}
      {state.urlBusy && !chrome.progress.visible && <Loading size="sm" direction="horizontal" tip="正在提取原文" className="ed-url-busy" />}
      {chrome.progress.visible && (
        <div className="ed-progress">
          <span className="ed-progress-text">{chrome.progress.text}</span>
        </div>
      )}
      {failure && (
        <Notice
          type="error"
          title={failure.detail ? failure.title : undefined}
          action={
            chrome.retry.visible ? (
              <Button size="sm" variant="outlined" icon={<Icons.Refresh />} loading={chrome.retry.busy} onClick={ctl.retryUpload}>
                重试上传
              </Button>
            ) : undefined
          }
        >
          {failure.detail || failure.title}
        </Notice>
      )}
      {state.rule.message && (
        <Notice
          type={state.rule.state === 'failed' ? 'error' : 'warning'}
          action={<Button size="sm" variant="outlined" onClick={ctl.retryRules}>重试</Button>}
        >
          {state.rule.message}
        </Notice>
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
    </div>
  )
}

/** 手机端有稿态底部拇指操作栏：左侧方钮唤出「AI 校对」与「信息与设置」半屏抽屉，右侧主按钮单手直达发布或复制。 */
export function MobileThumbBar({
  ctl,
  state,
  channel,
  publish,
  activeDrawer,
  onToggleDrawer,
}: {
  ctl: EditorController
  state: EditorState
  channel: 'mp' | 'ft'
  publish?: SitePublishController | null
  activeDrawer: MobileDrawerKind
  onToggleDrawer: (kind: Exclude<MobileDrawerKind, null>) => void
}) {
  const mp = ctl.mp()
  const ftCheck = channel === 'ft' && publish?.enabled && publish.checkState && publish.checkActions ? publish.checkState : null
  const mpCheck = channel === 'mp' && mp && state.mp?.check ? state.mp.check : null
  const activeCheck = ftCheck ?? mpCheck

  const checkWorking = !!activeCheck && (activeCheck.status === 'checking' || activeCheck.status === 'verifying')
  const checkFailed = !!activeCheck && activeCheck.status === 'failed'
  const checkFindings = activeCheck ? activeCheck.openCount + activeCheck.issues.length : 0
  const checkBlock = channel === 'ft' && !!publish?.hasBlockRisk

  const showCheckBtn =
    !!activeCheck &&
    (channel === 'mp' ||
      checkWorking ||
      checkFailed ||
      activeCheck.fixes.length > 0 ||
      activeCheck.issues.length > 0 ||
      activeCheck.notes.length > 0 ||
      checkBlock)

  const showPanelBtn =
    state.accounts.length > 0 ||
    (channel === 'ft' && !!state.site) ||
    (channel === 'mp' && (!!state.mp?.bottom || !!state.chrome?.file))

  const panelAlert = channel === 'ft' && !!state.site?.footer?.enabled && state.site.footer.missingAssets.length > 0

  const checkBtn = (
    <Button
      size="lg"
      variant="outlined"
      shape="square"
      className={activeDrawer === 'check' ? 'ed-m-thumb-icon is-active' : 'ed-m-thumb-icon'}
      icon={<Icons.CircleCheck />}
      aria-label="AI 校对"
      aria-expanded={activeDrawer === 'check'}
      onClick={() => onToggleDrawer('check')}
    />
  )

  const panelBtn = (
    <Button
      size="lg"
      variant="outlined"
      shape="square"
      className={activeDrawer === 'panel' ? 'ed-m-thumb-icon is-active' : 'ed-m-thumb-icon'}
      icon={<Icons.Sliders />}
      aria-label="信息与设置"
      aria-expanded={activeDrawer === 'panel'}
      onClick={() => onToggleDrawer('panel')}
    />
  )

  return (
    <div className="ed-m-thumb-bar" role="region" aria-label="快捷操作栏">
      {(showCheckBtn || showPanelBtn) && (
        <div className="ed-m-thumb-tools">
          {showCheckBtn &&
            (checkFindings > 0 ? (
              <Badge type="text" color="red" bordered content={checkFindings}>
                {checkBtn}
              </Badge>
            ) : checkFailed || checkBlock ? (
              <Badge type="dot" color="red" bordered>
                {checkBtn}
              </Badge>
            ) : checkWorking ? (
              <Badge type="dot" color="blue" bordered>
                {checkBtn}
              </Badge>
            ) : (
              checkBtn
            ))}
          {showPanelBtn &&
            (panelAlert ? (
              <Badge type="dot" color="orange" bordered>
                {panelBtn}
              </Badge>
            ) : (
              panelBtn
            ))}
        </div>
      )}
      <div className="ed-m-thumb-cta">
        <CopyActions ctl={ctl} state={state} channel={channel} publish={publish} mobile />
      </div>
    </div>
  )
}

/** 手机端底部滑出抽屉：承接「AI 校对」和「文章信息与设置」，点选错字定位时自动收起抽屉以便直接看正文高亮。 */
export function MobileDrawers({
  openDrawer,
  onClose,
  ctl,
  state,
  channel,
  publish,
  onOpenFeedback,
}: {
  openDrawer: MobileDrawerKind
  onClose: () => void
  ctl: EditorController
  state: EditorState
  channel: 'mp' | 'ft'
  publish?: SitePublishController | null
  onOpenFeedback: () => void
}) {
  const mp = ctl.mp()
  const reprintMode = channel === 'ft' && !!publish?.enabled && publish.isReprintMode
  const rawCheckState = channel === 'ft' ? publish?.checkState ?? null : state.mp?.check ?? null
  const rawCheckActions = channel === 'ft' ? publish?.checkActions ?? null : mp?.check ?? null

  const checkActions = useMemo<CheckCardActions | null>(() => {
    if (!rawCheckActions) return null
    return {
      ...rawCheckActions,
      show: (kind, index) => {
        onClose()
        rawCheckActions.show(kind, index)
      },
    }
  }, [rawCheckActions, onClose])

  const drawerFooter = (
    <div className="ed-m-drawer-foot">
      <Button
        variant="outlined"
        icon={<Icons.MessageText />}
        onClick={() => {
          onClose()
          onOpenFeedback()
        }}
      >
        问题与建议反馈
      </Button>
      <Button variant="filled" color="primary" onClick={onClose}>
        完成
      </Button>
    </div>
  )

  return (
    <>
      <Drawer
        open={openDrawer === 'check'}
        onClose={onClose}
        placement="bottom"
        mask
        closable
        size={480}
        className="ed-m-drawer"
        style={{ height: 'auto', maxHeight: '78dvh' }}
        title="AI 校对"
      >
        <div className="ed-m-drawer-stack ed-m-drawer-stack--check">
          {rawCheckState && checkActions && (
            <CheckCard
              actions={checkActions}
              check={rawCheckState}
              blockNotice={channel === 'ft' && publish?.hasBlockRisk ? '存在阻断级风险项，请先修改正文消除风险后再发布' : ''}
              hideTitle
            />
          )}
        </div>
      </Drawer>

      <Drawer
        open={openDrawer === 'panel'}
        onClose={onClose}
        placement="bottom"
        mask
        closable
        size={560}
        className="ed-m-drawer"
        style={{ height: 'auto', maxHeight: '80dvh' }}
        title={channel === 'ft' ? '文章信息与设置' : '排版设置'}
        footer={drawerFooter}
      >
        <div className="ed-m-drawer-stack">
          <AccountRow ctl={ctl} state={state} />
          {reprintMode && publish?.reprint && <ReprintImportSummary job={publish.reprint} />}
          {!reprintMode && state.chrome?.file && (
            <UploadFileList
              files={[{ uid: 'file', name: state.chrome.file.name, subtitle: fileSize(state.chrome.file.size) }]}
              operations={[
                {
                  key: 'remove',
                  icon: <Icons.Close />,
                  label: '移除',
                  onClick: () => {
                    onClose()
                    ctl.removeFile()
                  },
                },
              ]}
            />
          )}
          {channel === 'ft' && state.site && <SitePanels ctl={ctl} state={state} view={state.site} publish={publish} hideCheck />}
          {channel === 'mp' && mp && state.mp?.bottom && <BottomPanel mp={mp} view={state.mp.bottom} />}
        </div>
      </Drawer>
    </>
  )
}
