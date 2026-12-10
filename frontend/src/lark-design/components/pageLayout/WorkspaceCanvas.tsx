import { ChevronsLeft, ChevronsRight, Minus, Plus, RotateCcw } from 'lucide-react'
import { Children, useId, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useMediaQuery } from '../../useMediaQuery'
import { PaneTabs } from '../tabs/PaneTabs'
import { iconNode } from '../icon/icon'

export interface WorkspaceCanvasProps {
  /** 左侧物料/控件/大纲面板（可选）。 */
  palette?: ReactNode
  paletteTitle?: ReactNode
  paletteWidth?: number
  paletteOpen?: boolean
  defaultPaletteOpen?: boolean
  onPaletteOpenChange?: (open: boolean) => void
  /** 右侧属性检查器 / AI 副驾驶面板（可选）。 */
  inspector?: ReactNode
  inspectorTitle?: ReactNode
  inspectorWidth?: number
  inspectorOpen?: boolean
  defaultInspectorOpen?: boolean
  onInspectorOpenChange?: (open: boolean) => void
  /** 画布顶部辅助工具栏（如设备切换、模式切换、面包屑路径）。 */
  toolbar?: ReactNode
  /** 缩放比例（如 100），传入 onZoomChange 即显示画布浮动缩放条。 */
  zoom?: number
  onZoomChange?: (zoom: number) => void
  /** 窄屏切换栏中画布页签的文案，默认「画布」。 */
  stageTitle?: ReactNode
  /** 中央画布主体内容。 */
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

type MobilePane = 'palette' | 'stage' | 'inspector'
const COMPACT = '(max-width: 959.98px)'

/** 三栏可视化画布工作台：宽屏三栏并排折叠，窄屏（<= 959.98px）自动切为顶部三段切换栏单面板展示，零碰撞。 */
export function WorkspaceCanvas({
  palette,
  paletteTitle,
  paletteWidth = 264,
  paletteOpen,
  defaultPaletteOpen = true,
  onPaletteOpenChange,
  inspector,
  inspectorTitle,
  inspectorWidth = 320,
  inspectorOpen,
  defaultInspectorOpen = true,
  onInspectorOpenChange,
  toolbar,
  zoom,
  onZoomChange,
  stageTitle = '画布',
  children,
  className,
  style,
}: WorkspaceCanvasProps) {
  const [leftOpen, setLeftOpen] = useControlled(paletteOpen, defaultPaletteOpen, onPaletteOpenChange)
  const [rightOpen, setRightOpen] = useControlled(inspectorOpen, defaultInspectorOpen, onInspectorOpenChange)
  const compact = useMediaQuery(COMPACT)
  const [activePane, setActivePane] = useState<MobilePane>('stage')

  const currentZoom = zoom ?? 100
  const clampZoom = (v: number) => Math.max(50, Math.min(200, v))

  const id = useId()
  const hasPalette = Children.toArray(palette).length > 0
  const hasInspector = Children.toArray(inspector).length > 0
  const tabs: { key: MobilePane; label: ReactNode }[] = []
  if (hasPalette) tabs.push({ key: 'palette', label: paletteTitle ?? '物料' })
  tabs.push({ key: 'stage', label: stageTitle })
  if (hasInspector) tabs.push({ key: 'inspector', label: inspectorTitle ?? '属性' })

  if ((activePane === 'palette' && !hasPalette) || (activePane === 'inspector' && !hasInspector)) {
    setActivePane('stage')
  }
  const hasTabs = compact && tabs.length > 1
  const panelProps = (key: MobilePane) => hasTabs ? {
    role: 'tabpanel',
    id: `${id}-${key}`,
    'aria-labelledby': `${id}-tab-${key}`,
    hidden: activePane !== key,
  } : {}

  const sidePane = (key: 'palette' | 'inspector') => {
    const left = key === 'palette'
    const open = left ? leftOpen : rightOpen
    const width = left ? paletteWidth : inspectorWidth
    const title = left ? paletteTitle : inspectorTitle
    return (
      <aside
        {...panelProps(key)}
        onFocusCapture={() => setActivePane(key)}
        className={compact ? 'lark-pl-canvas__mobile-pane' : cx(
          'lark-pl-canvas__pane', left ? 'lark-pl-canvas__pane--left' : 'lark-pl-canvas__pane--right', !open && 'lark-pl-canvas__pane--closed',
        )}
        style={!compact && open ? { width } : undefined}
        inert={!compact && !open}
      >
        <div className={compact ? undefined : 'lark-pl-canvas__pane-inner'} style={compact ? undefined : { width }}>
          {!compact && title != null && (
            <div className="lark-pl-canvas__pane-head">
              <span className="lark-pl-canvas__pane-title">{title}</span>
              <button type="button" className="lark-pl-canvas__pane-btn" aria-label={left ? '收起左侧面板' : '收起右侧面板'}
                onClick={() => (left ? setLeftOpen : setRightOpen)(false)}>
                {iconNode(left ? <ChevronsLeft /> : <ChevronsRight />)}
              </button>
            </div>
          )}
          <div className={compact ? undefined : 'lark-pl-canvas__pane-body'}>{left ? palette : inspector}</div>
        </div>
      </aside>
    )
  }

  return (
    <div className={cx('lark-pl-canvas', compact && 'lark-pl-canvas--compact', className)} style={style}>
      {hasTabs && (
        <PaneTabs id={id} label="画布面板切换" items={tabs} active={activePane} onChange={setActivePane}
          className="lark-pl-canvas__mobile-tabs" tabClassName="lark-pl-canvas__mobile-tab" />
      )}
      {hasPalette && sidePane('palette')}
      <div {...panelProps('stage')} onFocusCapture={() => setActivePane('stage')} className="lark-pl-canvas__stage-wrap">
        {(toolbar != null || (!compact && hasPalette && !leftOpen) || (!compact && hasInspector && !rightOpen)) && (
          <div className="lark-pl-canvas__toolbar">
            <div className="lark-pl-canvas__toolbar-left">
              {!compact && hasPalette && !leftOpen && (
                <button type="button" className="lark-pl-canvas__pane-btn" aria-label="展开左侧面板" onClick={() => setLeftOpen(true)}>
                  {iconNode(<ChevronsRight />)}
                </button>
              )}
              {toolbar}
            </div>
            {!compact && hasInspector && !rightOpen && (
              <button type="button" className="lark-pl-canvas__pane-btn" aria-label="展开右侧面板" onClick={() => setRightOpen(true)}>
                {iconNode(<ChevronsLeft />)}
              </button>
            )}
          </div>
        )}
        <div className="lark-pl-canvas__stage">
          <div className="lark-pl-canvas__viewport" style={zoom != null ? { transform: `scale(${currentZoom / 100})`, transformOrigin: 'top center' } : undefined}>
            {children}
          </div>
          {onZoomChange && (
            <div className="lark-pl-canvas__zoom" role="group" aria-label="画布缩放">
              <button
                type="button"
                className="lark-pl-canvas__zoom-btn"
                aria-label="缩小"
                disabled={currentZoom <= 50}
                onClick={() => onZoomChange(clampZoom(currentZoom - 10))}
              >
                {iconNode(<Minus />)}
              </button>
              <span className="lark-pl-canvas__zoom-val">{currentZoom}%</span>
              <button
                type="button"
                className="lark-pl-canvas__zoom-btn"
                aria-label="放大"
                disabled={currentZoom >= 200}
                onClick={() => onZoomChange(clampZoom(currentZoom + 10))}
              >
                {iconNode(<Plus />)}
              </button>
              <button
                type="button"
                className="lark-pl-canvas__zoom-btn"
                aria-label="重置缩放"
                disabled={currentZoom === 100}
                onClick={() => onZoomChange(100)}
              >
                {iconNode(<RotateCcw />)}
              </button>
            </div>
          )}
        </div>
      </div>
      {hasInspector && sidePane('inspector')}
    </div>
  )
}
