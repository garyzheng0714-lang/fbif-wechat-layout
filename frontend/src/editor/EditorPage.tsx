import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Empty, Loading, SplitView, openToast } from 'lark-design'
import { useActionSlot } from '../app/App'
import { useUser } from '../app/user'
import { createStore, useStore } from '../lib/store'
import { CopyActions, showFoodTalksCopiedToast } from './CopyActions'
import { EditorFeedbackModal } from './EditorFeedbackModal'
import { EditorAsideFooter, ImportPanel } from './ImportPanel'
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

// 手机窄屏与 SplitView 堆叠断点保持一致（767.98px），用于把底部账号栏沉到整页底端。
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
  const copyAt = state.chrome?.copy?.at ?? 0
  const copyTone = state.chrome?.copy?.tone
  const copyLabel = state.chrome?.copy?.label ?? ''
  const lastCopyAtRef = useRef(copyAt)
  useEffect(() => {
    if (channel !== 'ft' || !active) {
      lastCopyAtRef.current = copyAt
      return
    }
    if (copyAt > 0 && copyAt !== lastCopyAtRef.current) {
      lastCopyAtRef.current = copyAt
      if (copyTone === 'success') showFoodTalksCopiedToast('已复制正文', 'success')
      else if (copyTone === 'warning') showFoodTalksCopiedToast(copyLabel || '已复制正文', 'warning')
    }
  }, [channel, active, copyAt, copyTone, copyLabel])

  const hasArticle = state.chrome?.view === 'article'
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
  return (
    <div className="ed-page" hidden={!active}>
      {active && ready && slot && createPortal(<CopyActions ctl={ctl} state={state} channel={channel} publish={publish} />, slot)}
      <SplitView
        className={hasArticle ? 'ed-split' : 'ed-split ed-split--empty'}
        asideWidth={360}
        aside={
          ready ? (
            <ImportPanel
              ctl={ctl}
              state={state}
              channel={channel}
              publish={publish}
              onOpenFeedback={() => setFeedbackOpen(true)}
              showFooter={!isMobile}
            />
          ) : (
            <AsideStatus state={state} />
          )
        }
      >
        <Preview state={state} channel={channel} contentRef={contentRef} scrollRef={scrollRef} ctl={ctl} />
      </SplitView>
      {ready && isMobile && <EditorAsideFooter onOpenFeedback={() => setFeedbackOpen(true)} />}
      {active && channel === 'ft' && publish.enabled && (
        <>
          <SiteBodyEditor enabled={publish.canInlineEdit} contentRef={contentRef} scrollRef={scrollRef} onRecordEdit={publish.recordInlineEdit} />
          {state.site && <SitePublishModals publish={publish} meta={state.site.meta} strategy={state.site.strategy} />}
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
