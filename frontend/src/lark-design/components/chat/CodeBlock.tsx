import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { ScrollArea } from '../scrollArea/ScrollArea'
import { Tooltip } from '../tooltip/Tooltip'

// 代码块：回复里的一段代码，上面一行写语言（或标题）和复制按钮，下面代码横竖都能滚。
// 骨架照老组件库 Fluid Functionalism 的 CodeBlock（ui/code-block.tsx）。老组件库能按语言上色，这里不上色，原样等宽显示。
// 数字都在 参考/老组件库实测/对话界面-关键尺寸.json 的“代码块”里。

/** 复制成功或失败的提示留多久（毫秒），照老组件库。 */
export const COPIED_MS = 2000

export interface CodeBlockProps {
  code: string
  /** 语言，显示在上面一行。 */
  language?: string
  /** 上面一行的字，不给就写语言。 */
  title?: ReactNode
  /** 前面带行号。 */
  lineNumbers?: boolean
  /** 长行折到下一行，不横着滚（这时不带行号，折了行号对不上）。 */
  wrap?: boolean
  /** 代码区最高多少，再长在里面滚。 */
  maxHeight?: number
  className?: string
  style?: CSSProperties
}

type CopyState = 'idle' | 'copied' | 'failed'

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // 没有剪贴板权限（比如不是 https）时退回老办法
    const box = document.createElement('textarea')
    box.value = text
    box.setAttribute('readonly', '')
    box.style.position = 'fixed'
    box.style.opacity = '0'
    document.body.appendChild(box)
    box.select()
    try {
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      box.remove()
    }
  }
}

export function CodeBlock({ code, language, title, lineNumbers = false, wrap = false, maxHeight, className, style }: CodeBlockProps) {
  const [state, setState] = useState<CopyState>('idle')
  const timer = useRef(0)
  const request = useRef(0)
  useEffect(() => () => {
    request.current++
    clearTimeout(timer.current)
  }, [])
  const copy = async () => {
    const current = ++request.current
    const ok = await copyText(code)
    if (current !== request.current) return
    setState(ok ? 'copied' : 'failed')
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setState('idle'), COPIED_MS)
  }
  const heading = title ?? language
  const numbered = lineNumbers && !wrap
  const lines = numbered ? code.split('\n') : []
  const tip = state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : '复制'
  return (
    <div className={cx('lark-chat-code', wrap && 'lark-chat-code--wrap', className)} style={style}>
      <div className="lark-chat-code__header">
        <span className="lark-chat-code__title">{heading}</span>
        <Tooltip title={tip}>
          <Button
            variant="icon"
            size="sm"
            className="lark-chat-code__copy"
            icon={state === 'copied' ? <Check /> : <Copy />}
            aria-label="复制代码"
            onClick={copy}
          />
        </Tooltip>
        <span className="lark-chat-sr-only" role="status" aria-live="polite">
          {state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : ''}
        </span>
      </div>
      <ScrollArea direction="both" className="lark-chat-code__body" style={maxHeight != null ? { maxHeight } : undefined}>
        <pre className="lark-chat-code__pre">
          {numbered && (
            <span className="lark-chat-code__gutter" aria-hidden="true" style={{ width: `${String(lines.length).length}ch` }}>
              {lines.map((_, i) => i + 1).join('\n')}
            </span>
          )}
          <code className="lark-chat-code__code" data-language={language}>
            {code}
          </code>
        </pre>
      </ScrollArea>
    </div>
  )
}
