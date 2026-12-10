import { ChevronDown, ChevronUp } from 'lucide-react'
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { topLayerPanel } from '../../layers'
import { useMediaQuery } from '../../useMediaQuery'
import { Drawer } from '../drawer/Drawer'
import { iconNode } from '../icon/icon'
import { Portal } from '../portal/Portal'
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
  /** 开启键盘上下方向键翻条（输入框聚焦时自动忽略），默认 true。 */
  keyboard?: boolean
}

export interface RecordDrawerProps {
  open: boolean
  onClose: () => void
  /** 抽屉顶标题。省略时对象详情头（header）直接放进抽屉顶栏、和关闭叉同一排，页签钉在它下面不随正文滚（飞书人事人物详情范式 B）；传了标题则对象头和页签放在正文顶上。 */
  title?: ReactNode
  /** 抽屉类型：person 标明人物详情（满足巡检 data-drawer-kind="person" 规范）。 */
  kind?: 'person' | 'record'
  /** 对象详情头（左头像 + 姓名 + 唯一状态标签 + 细竖线副信息）。 */
  header?: DetailHeaderProps
  /** 抽屉内页签（如「基础信息 / 部门群 / 自定义信息」或「成员 / 权限」）。 */
  tabs?: TabItem[]
  activeTab?: string
  defaultActiveTab?: string
  onTabChange?: (key: string) => void
  /** 上一条 / 下一条切换浮条（悬在抽屉左边缘线外侧）。 */
  navigation?: RecordDrawerNavigation
  /** 宽屏（>= 960px）是否自动无遮罩，方便左侧表格继续点击切行，默认 true。 */
  nonBlockingWide?: boolean
  /** 抽屉宽度，默认 640。 */
  width?: number | string
  /** 底栏左侧元信息（如最后更新时间、操作人）。 */
  footerMeta?: ReactNode
  /** 底栏右侧收口动作按钮组。 */
  footerActions?: ReactNode
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

const NARROW = '(max-width: 959.98px)'

/** 飞书人事 / 行为日志 / 记录详情标准右侧抽屉：集成对象头、抽屉内页签、左侧外挂翻条浮条、宽屏无遮罩与收口底栏。 */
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
}: RecordDrawerProps) {
  const narrow = useMediaQuery(NARROW)
  const body = useRef<HTMLDivElement>(null)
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
    // 提示气泡可与翻页按钮共存，但打开确认框或第二层抽屉后，底层按钮不能再改记录。
    if (!open || !navigation || !topLayerPanel({ focusOnly: true })?.contains(body.current)) return
    if (direction === 'prev' && navigation.hasPrev) navigation.onPrev()
    if (direction === 'next' && navigation.hasNext) navigation.onNext()
  }

  const drawerWidth = typeof width === 'number' ? width : 640
  // 没给标题时，对象头就是抽屉头：和关闭叉同一排，页签挂在抽屉头底边、钉住不滚，不留一条只有关闭叉的空白栏
  const headOnTop = header != null && title == null
  const topTabs = headOnTop && tabs?.length ? tabs : null
  const hasFooter = footerMeta != null || footerActions != null || (narrow && navigation != null)
  const footer = hasFooter ? (
    <div className="lark-pl-rdrawer__footer">
      <div className="lark-pl-rdrawer__footer-meta">
        {narrow && navigation && (
          <div className="lark-pl-rdrawer__inline-pager" role="group" aria-label="切换记录">
            <button
              type="button"
              className="lark-pl-rdrawer__inline-pager-btn"
              aria-label={navigation.prevLabel ?? '上一条'}
              disabled={!navigation.hasPrev}
              onClick={() => pageFromButton('prev')}
            >
              {iconNode(<ChevronUp />)}
            </button>
            <button
              type="button"
              className="lark-pl-rdrawer__inline-pager-btn"
              aria-label={navigation.nextLabel ?? '下一条'}
              disabled={!navigation.hasNext}
              onClick={() => pageFromButton('next')}
            >
              {iconNode(<ChevronDown />)}
            </button>
          </div>
        )}
        {footerMeta}
      </div>
      <div className="lark-pl-rdrawer__footer-actions">{footerActions}</div>
    </div>
  ) : undefined

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        title={headOnTop ? <DetailHeader {...header} /> : title}
        extra={
          topTabs ? (
            <Tabs className="lark-pl-rdrawer__top-tabs" size={narrow ? 'md' : 'lg'} items={topTabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} />
          ) : undefined
        }
        size={drawerWidth}
        mask={useMask}
        footer={footer}
        className={cx('lark-pl-rdrawer', headOnTop && 'lark-pl-rdrawer--head-on-top', topTabs && 'lark-pl-rdrawer--tabs-on-top', className)}
        style={typeof width === 'string' ? { ...style, width } : style}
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
        <div ref={body} className="lark-pl-rdrawer__body">{children}</div>
      </Drawer>
      {open && navigation && !narrow && (
        <Portal>
          <div
            className="lark-pl-rdrawer__pager"
            style={{ right: `calc(${typeof width === 'number' ? `${drawerWidth}px` : width} + 12px)` }}
            role="group"
            aria-label="切换记录"
          >
            <Tooltip title={navigation.prevLabel ?? '上一条'} placement="left">
              <button
                type="button"
                className="lark-pl-rdrawer__pager-btn"
                aria-label={navigation.prevLabel ?? '上一条'}
                disabled={!navigation.hasPrev}
                onClick={() => pageFromButton('prev')}
              >
                {iconNode(<ChevronUp />)}
              </button>
            </Tooltip>
            <span className="lark-pl-rdrawer__pager-sep" aria-hidden="true" />
            <Tooltip title={navigation.nextLabel ?? '下一条'} placement="left">
              <button
                type="button"
                className="lark-pl-rdrawer__pager-btn"
                aria-label={navigation.nextLabel ?? '下一条'}
                disabled={!navigation.hasNext}
                onClick={() => pageFromButton('next')}
              >
                {iconNode(<ChevronDown />)}
              </button>
            </Tooltip>
          </div>
        </Portal>
      )}
    </>
  )
}
