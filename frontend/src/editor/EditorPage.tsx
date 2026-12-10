import { useEffect, useRef, useState } from 'react'
import { Empty, Loading, ShellPage, SplitView, openToast } from 'lark-design'
import { useUser } from '../app/user'
import { createStore, useStore } from '../lib/store'
import { CopyActions } from './CopyActions'
import { createEditorController, initialEditorState, type EditorController, type EditorState } from './controller'
import { ImportPanel } from './ImportPanel'
import { Preview } from './Preview'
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

export function EditorPage({ channel }: { channel: 'mp' | 'ft' }) {
  const user = useUser()
  const contentRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [ctl, setCtl] = useState<EditorController | null>(null)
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

  const hasArticle = state.chrome?.view === 'article'
  useEffect(() => {
    if (!ctl) return
    // 页面别处粘贴（焦点不在输入框里）也排版（红线 32）。
    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || typingIn(event.target) || !event.clipboardData) return
      if (ctl.pasteAnywhere(event.clipboardData)) event.preventDefault()
    }
    // 预览出来了，Cmd/Ctrl+Enter 复制全文。
    const onKey = (event: KeyboardEvent) => {
      if (!hasArticle || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || typingIn(event.target)) return
      event.preventDefault()
      ctl.copy()
    }
    document.addEventListener('paste', onPaste)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('paste', onPaste)
      document.removeEventListener('keydown', onKey)
    }
  }, [ctl, hasArticle])

  const ready = !!ctl && !!state.chrome
  return (
    <ShellPage extra={ready && <CopyActions ctl={ctl} state={state} channel={channel} />}>
      <SplitView
        className="ed-split"
        asideWidth={360}
        collapsible
        aside={ready ? <ImportPanel ctl={ctl} state={state} channel={channel} /> : <AsideStatus state={state} />}
      >
        <Preview state={state} channel={channel} contentRef={contentRef} scrollRef={scrollRef} ctl={ctl} />
      </SplitView>
    </ShellPage>
  )
}

function AsideStatus({ state }: { state: EditorState }) {
  if (state.phase === 'failed') return <Empty title="编辑器没打开" description={state.bootError} />
  return <Loading className="ed-aside-loading" />
}
