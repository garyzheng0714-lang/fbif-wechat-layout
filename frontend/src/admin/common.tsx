import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Avatar, Button, Empty, Input, Loading, Notice, Select, Textarea, openConfirm } from 'lark-design'
import { RotateCw } from 'lucide-react'
import { ApiError } from '../lib/api'
import { sitePath } from '../lib/kernel'
import { setLeaveGuard } from '../lib/route'
import type { RulePack } from './kernel'

/** 接口出错时给人看的一句话。 */
export function errorText(error: unknown, forbidden = '当前账号没有权限'): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录状态已失效，请重新登录'
    if (error.status === 403) return forbidden
    return error.message
  }
  if (error instanceof TypeError) return '连不上服务，稍后再试'
  return (error as Error)?.message || '没成功'
}

/** 有没存的改动时问一句再走；回 true 才继续。 */
export function confirmDiscard(dirty: number): Promise<boolean> {
  if (!dirty) return Promise.resolve(true)
  return openConfirm({
    type: 'warning',
    title: `有 ${dirty} 处改动没保存`,
    content: '现在离开，这些改动就没了。',
    okText: '不保存',
    cancelText: '留下',
    // 警告样式默认只有一个键，这里要能选留下
    showCancel: true,
  }).result
}

/** 有没存的改动时：关页面、刷新浏览器会提示，站内换页先问。 */
export function useLeaveGuard(dirty: number) {
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    const release = setLeaveGuard(proceed => {
      void confirmDiscard(dirty).then(ok => ok && proceed())
      return false
    })
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      release()
    }
  }, [dirty])
}

/**
 * 数字框：只填数字。打字时只把范围内的数交出去（预览跟着变），离开输入框时回到最后一次有效值。
 * allowEmpty：清空也算有效（交出空字符串）。
 */
export function NumberField({
  value,
  onChange,
  min,
  max,
  step,
  label,
  allowEmpty = false,
  placeholder,
}: {
  value: string | number | undefined
  onChange: (value: string) => void
  min?: number
  max?: number
  step?: number
  label: string
  allowEmpty?: boolean
  placeholder?: string
}) {
  const shown = value == null ? '' : String(value)
  const [text, setText] = useState(shown)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setText(shown)
  }, [shown])
  const accept = (next: string) => {
    if (next.trim() === '') return allowEmpty
    const n = Number(next)
    return Number.isFinite(n) && (min == null || n >= min) && (max == null || n <= max)
  }
  return (
    <Input
      className="admin-number"
      type="number"
      inputMode="decimal"
      aria-label={label}
      placeholder={placeholder}
      value={text}
      min={min}
      max={max}
      step={step}
      onFocus={() => {
        focused.current = true
      }}
      onBlur={() => {
        focused.current = false
        setText(shown)
      }}
      onChange={next => {
        setText(next)
        if (accept(next)) onChange(next.trim())
      }}
    />
  )
}

/** 整页读数据：转圈、出错（带重新读取）、正文。 */
export function PageState({ loading, error, onRetry, children }: { loading: boolean; error: string; onRetry?: () => void; children?: ReactNode }) {
  if (error) {
    return (
      <Notice
        type="error"
        title={error}
        action={
          onRetry && (
            <Button size="sm" icon={<RotateCw />} onClick={onRetry}>
              重新读取
            </Button>
          )
        }
      />
    )
  }
  if (loading) {
    return (
      <div className="admin-loading">
        <Loading />
      </div>
    )
  }
  return <>{children}</>
}

export function EmptyState({ description }: { description: ReactNode }) {
  return (
    <div className="admin-empty">
      <Empty description={description} />
    </div>
  )
}

/** 地址里的 ?account=：规则页、素材库页记住正在看哪个账号，刷新不丢。 */
export function readAccountParam(fallback: string, valid: (id: string) => boolean): string {
  const id = new URLSearchParams(location.search).get('account') || ''
  return id && valid(id) ? id : fallback
}

export function writeAccountParam(id: string) {
  const url = new URL(location.href)
  url.searchParams.set('account', id)
  history.replaceState(history.state, '', url)
}

/** 头像：有图用图，没图显示名字第一个字。 */
export function NameAvatar({ src, name, size }: { src?: string; name?: string; size: number }) {
  return (
    <Avatar size={size} src={src || undefined} alt="">
      {Array.from((name || '').trim())[0] || '?'}
    </Avatar>
  )
}

export function PackAvatar({ pack, size }: { pack: RulePack; size: number }) {
  return <NameAvatar size={size} src={pack.avatarUrl ? sitePath(pack.avatarUrl) : ''} name={pack.accountName} />
}

/** 选账号：头像加名字。 */
export function AccountSelect({ packs, value, onChange }: { packs: RulePack[]; value: string; onChange: (id: string) => void }) {
  return (
    <Select
      className="admin-account-select"
      value={value}
      onChange={onChange}
      options={packs.map(pack => ({
        value: pack.id,
        text: pack.accountName,
        label: (
          <span className="admin-account-option">
            <PackAvatar size={20} pack={pack} />
            <span>{pack.accountName}</span>
          </span>
        ),
      }))}
    />
  )
}

/** 打字时框里留原样（不被归一吃掉空格、逗号），每次改动照样交出去；离开输入框再对齐到交出去后的值。 */
function useDraftText(value: string) {
  const [text, setText] = useState(value)
  const focused = useRef(false)
  useEffect(() => {
    if (!focused.current) setText(value)
  }, [value])
  return {
    text,
    setText,
    onFocus: () => {
      focused.current = true
    },
    onBlur: () => {
      focused.current = false
      setText(value)
    },
  }
}

export function TextField({ value, onChange, label, placeholder }: { value: string; onChange: (value: string) => void; label: string; placeholder?: string }) {
  const draft = useDraftText(value)
  return (
    <Input
      aria-label={label}
      placeholder={placeholder}
      value={draft.text}
      onFocus={draft.onFocus}
      onBlur={draft.onBlur}
      onChange={next => {
        draft.setText(next)
        onChange(next)
      }}
    />
  )
}

export function TextAreaField({
  value,
  onChange,
  label,
  placeholder,
  rows = 4,
  code = false,
  onBlur,
}: {
  value: string
  onChange: (value: string) => void
  label: string
  placeholder?: string
  rows?: number
  code?: boolean
  /** 离开输入框时（先校验再交的场合用）。 */
  onBlur?: () => void
}) {
  const draft = useDraftText(value)
  const ref = useRef<HTMLTextAreaElement>(null)
  const [scrolls, setScrolls] = useState(false)
  // 只有内容真超出框高才挡住滚轮外传：滚不动的框也挡的话，指着它整页就滚不动了
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setScrolls(el.scrollHeight > el.clientHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [draft.text])
  return (
    <Textarea
      ref={ref}
      className={[code && 'admin-code', scrolls && 'admin-scrolls'].filter(Boolean).join(' ') || undefined}
      aria-label={label}
      placeholder={placeholder}
      rows={rows}
      spellCheck={!code}
      value={draft.text}
      onFocus={draft.onFocus}
      onBlur={() => {
        draft.onBlur()
        onBlur?.()
      }}
      onChange={next => {
        draft.setText(next)
        onChange(next)
      }}
    />
  )
}
