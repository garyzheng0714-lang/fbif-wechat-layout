import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Avatar, Button, Empty, Input, Loading, Notice, Select, Space, Tag, Textarea, openConfirm, openToast } from 'lark-design'
import { RotateCcw, RotateCw, Save } from 'lucide-react'
import { errorText, type ErrorTexts } from '../lib/api'
import { sitePath } from '../lib/kernel'
import { setLeaveGuard } from '../lib/route'
import type { RulePack } from './kernel'

/** 后台接口出错时的说法：登录失效、没权限（forbidden 说清缺哪种权限）。 */
export const adminErrors = (forbidden = '当前账号没有权限'): ErrorTexts => ({ status: { 401: '登录状态已失效，请重新登录', 403: forbidden } })

export const ADMIN_ERRORS = adminErrors()

/** 规则、素材库、账号分配、审核卡设置这些配置页。 */
export const CONFIG_ERRORS = adminErrors('当前账号没有配置权限')

/** 跑一个保存类操作：成功弹一句，失败说原因。 */
export async function attempt(action: () => Promise<unknown>, success: string, errors: ErrorTexts = CONFIG_ERRORS) {
  try {
    await action()
    openToast(success, { type: 'success' })
  } catch (e) {
    openToast(errorText(e, errors), { type: 'error' })
  }
}

/** 页头右边的保存条：几处没保存、撤销改动（给了 onDiscard 才有）、保存键。 */
export function SaveBar({
  dirty,
  busy,
  disabled,
  label,
  onSave,
  onDiscard,
}: {
  dirty: number
  busy: boolean
  disabled: boolean
  label: string
  onSave: () => void
  onDiscard?: () => void
}) {
  return (
    <Space size={8} align="center">
      {dirty > 0 && <Tag color="warning">{dirty} 处没保存</Tag>}
      {dirty > 0 && onDiscard && (
        <Button icon={<RotateCcw />} disabled={busy} onClick={onDiscard}>
          撤销改动
        </Button>
      )}
      <Button variant="filled" color="primary" icon={<Save />} loading={busy} disabled={disabled} onClick={onSave}>
        {label}
      </Button>
    </Space>
  )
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
  const draft = useDraftText(value == null ? '' : String(value))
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
      value={draft.text}
      min={min}
      max={max}
      step={step}
      onFocus={draft.onFocus}
      onBlur={draft.onBlur}
      onChange={next => {
        draft.setText(next)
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

/** 账号完整展示名：带版式（如常规资讯、什么是系列）时拼成「FoodTalks（什么是系列）」，避免含糊重名。 */
export function packDisplayLabel(pack: RulePack, packs?: Record<string, RulePack>): string {
  if (!pack.variantLabel) return pack.accountName
  const rootName = pack.parentAccountId ? packs?.[pack.parentAccountId]?.accountName || pack.accountName : pack.accountName
  return `${rootName}（${pack.variantLabel}）`
}

/** 选账号：只列顶层账号（头像加名字）；当前若在子版式（如 ft-series）上，下拉稳定显示所属根账号。 */
export function AccountSelect({ packs, value, onChange }: { packs: RulePack[]; value: string; onChange: (id: string) => void }) {
  const topLevel = packs.filter(pack => !pack.parentAccountId)
  const current = packs.find(pack => pack.id === value)
  const selectedValue = current?.parentAccountId || value
  return (
    <Select
      className="admin-account-select"
      value={selectedValue}
      onChange={onChange}
      options={topLevel.map(pack => ({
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
