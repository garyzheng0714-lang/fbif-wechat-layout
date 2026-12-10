import { ChevronsLeft, ChevronsRight, Minus, Plus, RotateCcw } from 'lucide-react'
import { Children, useId, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { useMediaQuery, useReducedMotion } from '../../useMediaQuery'
import { iconNode } from '../icon/icon'
import { PaneTabs, panePanelProps } from '../tabs/PaneTabs'
import { Tooltip } from '../tooltip/Tooltip'

export interface WorkspaceCanvasProps extends HTMLAttributes<HTMLDivElement> {
  palette?: ReactNode
  paletteTitle?: ReactNode
  paletteWidth?: number
  paletteOpen?: boolean
  defaultPaletteOpen?: boolean
  onPaletteOpenChange?: (open: boolean) => void
  inspector?: ReactNode
  inspectorTitle?: ReactNode
  inspectorWidth?: number
  inspectorOpen?: boolean
  defaultInspectorOpen?: boolean
  onInspectorOpenChange?: (open: boolean) => void
  toolbar?: ReactNode
  zoom?: number
  onZoomChange?: (zoom: number) => void
  stageTitle?: ReactNode
  children?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

type MobilePane = 'palette' | 'stage' | 'inspector'
const COMPACT = '(max-width: 959.98px)'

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
  ref,
  ...rest
}: WorkspaceCanvasProps) {
  const [leftOpen, setLeftOpen] = useControlled(paletteOpen, defaultPaletteOpen, onPaletteOpenChange)
  const [rightOpen, setRightOpen] = useControlled(inspectorOpen, defaultInspectorOpen, onInspectorOpenChange)
  const compact = useMediaQuery(COMPACT)
  const still = useReducedMotion()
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
  const panelProps = (key: MobilePane) => panePanelProps(id, key, activePane, hasTabs)
  const iconButton = (className: string, label: string, icon: ReactNode, onClick: () => void, disabled?: boolean) => (
    <Tooltip title={label} disabled={disabled}>
      <button type="button" className={className} aria-label={label} disabled={disabled} onClick={onClick}>
        {iconNode(icon)}
      </button>
    </Tooltip>
  )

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
              {iconButton('lark-pl-canvas__pane-btn', left ? '收起左侧面板' : '收起右侧面板', left ? <ChevronsLeft /> : <ChevronsRight />, () => (left ? setLeftOpen : setRightOpen)(false))}
            </div>
          )}
          <div className={compact ? undefined : 'lark-pl-canvas__pane-body'}>{left ? palette : inspector}</div>
        </div>
      </aside>
    )
  }

  return (
    <div ref={ref} {...rest} className={cx('lark-pl-canvas', compact && 'lark-pl-canvas--compact', still && 'lark-pl-still', className)} style={style}>
      {hasTabs && (
        <PaneTabs id={id} label="画布面板切换" items={tabs} active={activePane} onChange={setActivePane}
          className="lark-pl-canvas__mobile-tabs" tabClassName="lark-pl-canvas__mobile-tab" />
      )}
      {hasPalette && sidePane('palette')}
      <div {...panelProps('stage')} onFocusCapture={() => setActivePane('stage')} className="lark-pl-canvas__stage-wrap">
        {(toolbar != null || (!compact && hasPalette && !leftOpen) || (!compact && hasInspector && !rightOpen)) && (
          <div className="lark-pl-canvas__toolbar">
            <div className="lark-pl-canvas__toolbar-left">
              {!compact && hasPalette && !leftOpen && iconButton('lark-pl-canvas__pane-btn', '展开左侧面板', <ChevronsRight />, () => setLeftOpen(true))}
              {toolbar}
            </div>
            {!compact && hasInspector && !rightOpen && iconButton('lark-pl-canvas__pane-btn', '展开右侧面板', <ChevronsLeft />, () => setRightOpen(true))}
          </div>
        )}
        <div className="lark-pl-canvas__stage">
          <div className="lark-pl-canvas__viewport" style={zoom != null ? { transform: `scale(${currentZoom / 100})`, transformOrigin: 'top center' } : undefined}>
            {children}
          </div>
          {onZoomChange && (
            <div className="lark-pl-canvas__zoom" role="group" aria-label="画布缩放">
              {iconButton('lark-pl-canvas__zoom-btn', '缩小', <Minus />, () => onZoomChange(clampZoom(currentZoom - 10)), currentZoom <= 50)}
              <span className="lark-pl-canvas__zoom-val">{currentZoom}%</span>
              {iconButton('lark-pl-canvas__zoom-btn', '放大', <Plus />, () => onZoomChange(clampZoom(currentZoom + 10)), currentZoom >= 200)}
              {iconButton('lark-pl-canvas__zoom-btn', '重置缩放', <RotateCcw />, () => onZoomChange(100), currentZoom === 100)}
            </div>
          )}
        </div>
      </div>
      {hasInspector && sidePane('inspector')}
    </div>
  )
}
