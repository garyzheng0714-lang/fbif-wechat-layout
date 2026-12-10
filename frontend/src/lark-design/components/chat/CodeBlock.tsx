import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { Button } from '../button/Button'
import { ScrollArea } from '../scrollArea/ScrollArea'

export const COPIED_MS = 2000

export interface CodeBlockProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  code: string
  language?: string
  title?: ReactNode
  lineNumbers?: boolean
  wrap?: boolean
  maxHeight?: number
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

type CopyState = 'idle' | 'copied' | 'failed'

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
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

export function CodeBlock({
  code,
  language,
  title,
  lineNumbers = false,
  wrap = false,
  maxHeight,
  className,
  style,
  ref,
  ...rest
}: CodeBlockProps) {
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
    <div ref={ref} {...rest} className={cx('lark-chat-code', wrap && 'lark-chat-code--wrap', className)} style={style}>
      <div className="lark-chat-code__header">
        <span className="lark-chat-code__title">{heading}</span>
        <Button
          variant="icon"
          size="sm"
          className="lark-chat-code__copy"
          icon={state === 'copied' ? <Check /> : <Copy />}
          aria-label="复制代码"
          tooltip={tip}
          onClick={copy}
        />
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
