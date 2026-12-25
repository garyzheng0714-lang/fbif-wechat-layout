import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Empty, Loading, openToast } from 'lark-design'
import { useActionSlot } from '../app/App'
import { useUser } from '../app/user'
import { createStore, useStore } from '../lib/store'
import { CopyActions, showFoodTalksCopiedToast } from './CopyActions'
import { EditorFeedbackModal } from './EditorFeedbackModal'
import { ImportPanel } from './ImportPanel'
import {
  MobileArticleBanners,
  MobileDrawers,
  MobileEmptyDock,
  MobileHeader,
  MobileThumbBar,
  type MobileDrawerKind,
} from './MobileChrome'
import { Preview } from './Preview'
import { SiteBodyEditor } from './SiteBodyEditor'
import { SitePublishModals } from './SitePublishModals'
import { createEditorController, initialEditorState, type EditorController, type EditorState } from './controller'
import { useSitePublish } from './site-publish'
import './editor.css'

// 内核还没取到时页面照这份空状态画（只有预览区的两个节点，内核起来要用）。
const idle = createStore<EditorState>(initialEditorState())
const whole = (state: EditorState) => state

const toast = (message: string, type: 'error' | 'warning' | 'success' = 'error') => openToast(message, { type })

// 焦点在可输入的地方时，粘贴和快捷键归它自己。
function typingIn(target: EventTarget | null) {
  const el = target as HTMLElement | null
  return !!el?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}

// 手机窄屏断点（767.98px）：桌面端保持左栏 360px + 右栏预览；手机端采用拇指单手底栏 + 底部抽屉架构（2026-12-22 用户拍板方案 3）。
function useIsMobile() {
  const [mobile, setMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 767.98px)').matches
      : false,
  )
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(max-width: 767.98px)')
    const onChange = () => setMobile(mq.matches)
    onChange()
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return mobile
}

/** active=false：人在后台，编辑页不拆只藏起来，复制按钮也不挂到顶栏。 */
export function EditorPage({ channel, active }: { channel: 'mp' | 'ft'; active: boolean }) {
  const user = useUser()
  const slot = useActionSlot()
  const isMobile = useIsMobile()
  const contentRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [ctl, setCtl] = useState<EditorController | null>(null)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [mobileDrawer, setMobileDrawer] = useState<MobileDrawerKind>(null)
  const state = useStore(ctl?.store ?? idle, whole)

  useEffect(() => {
    const controller = createEditorController({ channel, user, toast })
    setCtl(controller)
    void controller.start({ contentArea: contentRef.current!, previewScroll: scrollRef.current! })
    return () => {
      controller.dispose()
      setCtl(null)
    }
  }, [channel, user])

  const publish = useSitePublish({ channel, user, ctl, state, contentRef, scrollRef, toast })

  // FoodTalks 编辑器走引擎原生复制成功时（手动模式未原地改字 / 无发稿权限单键复制），弹出带后台入口的顶部提示条。
  // 严格要求 copyAt 单调递增才弹窗，防止拦截闪屏 1.6 秒还原旧时间戳时误弹假「已复制正文」。
  const copyAt = state.chrome?.copy?.at ?? 0
  const copyTone = state.chrome?.copy?.tone
  const copyLabel = state.chrome?.copy?.label ?? ''
  const lastCopyAtRef = useRef(copyAt)
  useEffect(() => {
    if (channel !== 'ft' || !active) {
      if (copyAt > lastCopyAtRef.current) lastCopyAtRef.current = copyAt
      return
    }
    if (copyAt > lastCopyAtRef.current) {
      lastCopyAtRef.current = copyAt
      if (copyTone === 'success') showFoodTalksCopiedToast('已复制正文', 'success')
      else if (copyTone === 'warning') showFoodTalksCopiedToast(copyLabel || '已复制正文', 'warning')
    }
  }, [channel, active, copyAt, copyTone, copyLabel])

  const hasArticle = state.chrome?.view === 'article'
  const reprintMode = channel === 'ft' && !!publish.enabled && publish.isReprintMode
  const mobileInArticle = hasArticle || reprintMode

  // 切回桌面端、退出有稿态或切去后台时，自动收起手机端底部抽屉。
  useEffect(() => {
    if (!isMobile || !mobileInArticle || !active) setMobileDrawer(null)
  }, [isMobile, mobileInArticle, active])

  const closeMobileDrawer = useCallback(() => setMobileDrawer(null), [])
  const toggleMobileDrawer = useCallback((kind: Exclude<MobileDrawerKind, null>) => {
    setMobileDrawer(prev => (prev === kind ? null : kind))
  }, [])
  const switchMobileArticle = useCallback(() => {
    if (!ctl) return
    setMobileDrawer(null)
    ctl.removeFile()
    ctl.input('')
  }, [ctl])

  useEffect(() => {
    if (!ctl || !active) return
    // 页面别处粘贴（焦点不在输入框里）也排版（红线 32）；自动转载审改模式下不抢粘贴。
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || typingIn(event.target) || !event.clipboardData || publish.isReprintMode) return
      if (ctl.pasteAnywhere(event.clipboardData)) event.preventDefault()
    }
    // 预览出来了，Cmd/Ctrl+Enter 复制全文。
    const onKey = (event: KeyboardEvent) => {
      if (!hasArticle || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || typingIn(event.target)) return
      event.preventDefault()
      if (channel === 'ft' && publish.enabled) void publish.copyCurrentRich()
      else ctl.copy()
    }
    document.addEventListener('paste', onPaste)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('paste', onPaste)
      document.removeEventListener('keydown', onKey)
    }
  }, [ctl, hasArticle, active, channel, publish])

  const ready = !!ctl && !!state.chrome
  const pageClass = isMobile
    ? mobileInArticle
      ? 'ed-page ed-page--mobile ed-page--m-article'
      : 'ed-page ed-page--mobile ed-page--m-empty'
    : 'ed-page'

  return (
    <div className={pageClass} hidden={!active}>
      {active && ready && !isMobile && slot && createPortal(<CopyActions ctl={ctl} state={state} channel={channel} publish={publish} />, slot)}
      {isMobile && (
        <MobileHeader
          state={state}
          publish={publish}
          hasArticle={hasArticle}
          reprintMode={reprintMode}
          onSwitchArticle={switchMobileArticle}
          onOpenFeedback={() => setFeedbackOpen(true)}
        />
      )}
      {ready && isMobile && mobileInArticle && (
        <MobileArticleBanners ctl={ctl} state={state} channel={channel} publish={publish} />
      )}
      <div className="ed-layout">
        <aside className="ed-layout-aside" hidden={isMobile && mobileInArticle}>
          {ready ? (
            isMobile ? (
              !mobileInArticle && <MobileEmptyDock ctl={ctl} state={state} channel={channel} publish={publish} />
            ) : (
              <ImportPanel
                ctl={ctl}
                state={state}
                channel={channel}
                publish={publish}
                onOpenFeedback={() => setFeedbackOpen(true)}
                showFooter
              />
            )
          ) : (
            <AsideStatus state={state} />
          )}
        </aside>
        <div className="ed-layout-main" hidden={isMobile && !mobileInArticle}>
          <Preview state={state} channel={channel} contentRef={contentRef} scrollRef={scrollRef} ctl={ctl} />
        </div>
      </div>
      {ready && isMobile && mobileInArticle && (
        <>
          <MobileThumbBar
            ctl={ctl}
            state={state}
            channel={channel}
            publish={publish}
            activeDrawer={mobileDrawer}
            onToggleDrawer={toggleMobileDrawer}
          />
          <MobileDrawers
            openDrawer={mobileDrawer}
            onClose={closeMobileDrawer}
            ctl={ctl}
            state={state}
            channel={channel}
            publish={publish}
            onOpenFeedback={() => setFeedbackOpen(true)}
          />
        </>
      )}
      {active && channel === 'ft' && publish.enabled && (
        <>
          <SiteBodyEditor enabled={publish.canInlineEdit} contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={publish.recordInlineEdit} />
          {state.site && <SitePublishModals publish={publish} meta={state.site.meta} strategy={state.site.strategy} mobile={isMobile} />}
        </>
      )}
      {active && ready && feedbackOpen && (
        <EditorFeedbackModal
          open
          onClose={() => setFeedbackOpen(false)}
          channel={channel}
          user={user}
          ctl={ctl}
          state={state}
          publish={publish}
          contentRef={contentRef}
          toast={toast}
        />
      )}
    </div>
  )
}

// 内核开机已经预取，平常左栏和顶栏几乎一起出来；网特别慢、过了这么久还没好才转圈，免得一闪而过（2026-12-10 用户：「这打开还要加载这些啊」）
const SLOW_BOOT_MS = 600

function AsideStatus({ state }: { state: EditorState }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_BOOT_MS)
    return () => clearTimeout(timer)
  }, [])
  if (state.phase === 'failed') return <Empty title="编辑器没打开" description={state.bootError} />
  return slow ? (
    <div className="ed-aside-status">
      <Loading />
    </div>
  ) : null
}
