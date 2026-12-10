import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useRef, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { topLayerPanel } from '../../layers'
import { useJoinedRef } from '../../refs'
import { useMediaQuery, useReducedMotion } from '../../useMediaQuery'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Tabs, type TabItem } from '../tabs/Tabs'
import { Tooltip } from '../tooltip/Tooltip'
import { DetailHeader, type DetailHeaderProps } from './DetailHeader'

export interface RecordDrawerNavigation {
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  prevLabel?: string
  nextLabel?: string
  keyboard?: boolean
}

export interface RecordDrawerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  open: boolean
  onClose: () => void
  title?: ReactNode
  kind?: 'person' | 'record'
  header?: DetailHeaderProps
  tabs?: TabItem[]
  activeTab?: string
  defaultActiveTab?: string
  onTabChange?: (key: string) => void
  navigation?: RecordDrawerNavigation
  nonBlockingWide?: boolean
  width?: number | string
  footerMeta?: ReactNode
  footerActions?: ReactNode
  children?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

const NARROW = '(max-width: 959.98px)'

function resolveDrawerDistance(width: number | string): number {
  if (typeof width === 'number') return Math.max(1, Math.round(width))
  const trimmed = width.trim()
  const pxMatch = trimmed.match(/^(\d+(?:\.\d+)?)(?:px)?$/i)
  if (pxMatch) return Math.max(1, Math.round(parseFloat(pxMatch[1])))
  const vwMatch = trimmed.match(/^(\d+(?:\.\d+)?)(?:vw|dvw|svw|lvw|%)$/i)
  if (vwMatch && typeof window !== 'undefined' && window.innerWidth > 0) {
    return Math.max(1, Math.round((window.innerWidth * parseFloat(vwMatch[1])) / 100))
  }
  return 640
}

export function RecordDrawer({
  open,
  onClose,
  title,
  kind = 'record',
  header,
  tabs,
  activeTab,
  defaultActiveTab,
  onTabChange,
  navigation,
  nonBlockingWide = true,
  width = 640,
  footerMeta,
  footerActions,
  children,
  className,
  style,
  ref,
  ...rest
}: RecordDrawerProps) {
  const narrow = useMediaQuery(NARROW)
  const still = useReducedMotion()
  const body = useRef<HTMLDivElement | null>(null)
  const setBody = useJoinedRef(body, ref)
  const useMask = narrow || !nonBlockingWide

  useEffect(() => {
    if (!open || !navigation || navigation.keyboard === false) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if (!topLayerPanel()?.contains(body.current)) return
      const target = e.target
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input,textarea,select,[contenteditable="true"],[role="slider"],[role="tree"],[role="listbox"],[role="menu"],[role="radiogroup"]'))) return
      if (e.key === 'ArrowUp' && navigation.hasPrev) {
        e.preventDefault()
        navigation.onPrev()
      } else if (e.key === 'ArrowDown' && navigation.hasNext) {
        e.preventDefault()
        navigation.onNext()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, navigation])

  const pageFromButton = (direction: 'prev' | 'next') => {
    if (!open || !navigation || !topLayerPanel({ focusOnly: true })?.contains(body.current)) return
    if (direction === 'prev' && navigation.hasPrev) navigation.onPrev()
    if (direction === 'next' && navigation.hasNext) navigation.onNext()
  }

  const drawerDistance = resolveDrawerDistance(width)
  const drawerStyle = typeof width === 'string' ? { ...style, width: style?.width ?? width } : style
  const headOnTop = header != null && title == null
  const topTabs = headOnTop && tabs?.length ? tabs : null
  const hasFooter = footerMeta != null || footerActions != null
  const footer = hasFooter ? (
    <div className="lark-pl-rdrawer__footer">
      <div className="lark-pl-rdrawer__footer-meta">
        {footerMeta}
      </div>
      <div className="lark-pl-rdrawer__footer-actions">{footerActions}</div>
    </div>
  ) : undefined

  const pagerButton = (to: 'prev' | 'next', label: string, can: boolean, icon: ReactNode) => (
    <Tooltip title={label} placement="left" disabled={!can}>
      <button type="button" className="lark-pl-rdrawer__pager-btn" aria-label={label} disabled={!can} onClick={() => pageFromButton(to)}>
        {iconNode(icon)}
      </button>
    </Tooltip>
  )
  const pager = navigation ? (
    <div className="lark-pl-rdrawer__pager" role="group" aria-label="切换记录">
      {pagerButton('prev', navigation.prevLabel ?? '上一条', navigation.hasPrev, <ChevronUp />)}
      {pagerButton('next', navigation.nextLabel ?? '下一条', navigation.hasNext, <ChevronDown />)}
    </div>
  ) : null
  const headContent = headOnTop ? <DetailHeader {...header} /> : title

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        title={pager ? <div className="lark-pl-rdrawer__head">{pager}{headContent}</div> : headContent}
        extra={
          topTabs ? (
            <Tabs className="lark-pl-rdrawer__top-tabs" items={topTabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} />
          ) : undefined
        }
        size={drawerDistance}
        mask={useMask}
        footer={footer}
        className={cx('lark-pl-rdrawer', headOnTop && 'lark-pl-rdrawer--head-on-top', topTabs && 'lark-pl-rdrawer--tabs-on-top', still && 'lark-pl-still', className)}
        style={drawerStyle}
        data-drawer-kind={kind === 'person' ? 'person' : undefined}
      >
        {header && !headOnTop && (
          <div className="lark-pl-rdrawer__header">
            <DetailHeader {...header} />
          </div>
        )}
        {tabs?.length && !topTabs ? (
          <div className="lark-pl-rdrawer__tabs">
            <Tabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} />
          </div>
        ) : null}
        <div ref={setBody} {...rest} className="lark-pl-rdrawer__body">{children}</div>
      </Drawer>
    </>
  )
}
