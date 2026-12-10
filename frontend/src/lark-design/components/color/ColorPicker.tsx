import { Check, ChevronLeft, ChevronRight, Palette } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactElement, type ReactNode } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { usePointerDrag } from '../../usePointerDrag'
import { useControlled } from '../../useControlled'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { usePopup, type PopupControl } from '../popup/usePopup'
import { FEISHU_SWATCHES, hexToHsv, hexToRgb, HUE_GRADIENT, hueColor, hsvToHex, lightness, normalizeHex, paintOf, resolveColor, rgbToHex, type HSV } from './color'

// 结构是照飞书样式表的选择器推的，量过的后台页面里没找到实例：
// 简约态 div.ud__color-picker > div.__swatches（上 24、左右 24、下 16 的留白）> 一行行 div.__swatches-row > div.__swatches-cell-wrapper > div.__swatches-row-cell（选中的打勾），
//   底下一条 div.__more（左右缩进 14、上面一条分隔线，“自定义颜色”，点了换成完整态）。
//   样式表里另有一个只留 12 留白的 ud__color-picker-simple，和 __swatches 的 24 留白、__more 的 14 缩进对不上，推不出它装什么，不用。
// 完整态 div.ud__color-picker.ud__color-picker-sketch > div.__saturation（饱和度、明度画板，白、黑两层渐变加一个圆圈）
//   + div.__hue（当前色块 + 色相条和它的小指针）+ div.__panel（HEX、R、G、B 四个小输入框）。
// 飞书“更多颜色”左边是一张自己的彩色小图，不照搬，换成 Lucide 的调色盘图标。

export interface ColorPickerProps extends Pick<PopupControl, 'open' | 'defaultOpen' | 'onOpenChange' | 'placement' | 'disabled' | 'container'> {
  /** 选中的颜色，#rrggbb；空字是没选。不写就自己管。 */
  value?: string
  defaultValue?: string
  /** 选了、拖了、输了一个颜色时调用，给小写的 #rrggbb。 */
  onChange?: (hex: string) => void
  /** simple 简约态（默认）：飞书推荐色板，底下能点开自定义；sketch 完整态：画板、色相条、HEX 和 RGB 输入。 */
  mode?: 'simple' | 'sketch'
  /** 色板：一行一组，每格写色值或设计变量（--lark-B500）。默认飞书推荐色板；false 不要色板。 */
  swatches?: string[][] | false
  /** 简约态底下带“自定义颜色”，默认带。 */
  allowCustom?: boolean
  /** 直接摆在页面上，不用点开。 */
  inline?: boolean
  /** 点开它的元素；不给就是一个带色块的按钮。要能接 ref 和点击。 */
  children?: ReactElement
  /** 落在面板（ud__color-picker）上。 */
  className?: string
  style?: CSSProperties
}

const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n))

/** 在一个元素上按住拖：按下、移动时按指针在元素里的位置（0 到 1）调 onMove。 */
function useDrag(enabled: boolean, onMove: (x: number, y: number) => void) {
  const trackPointer = usePointerDrag(enabled)
  const latest = useRef(onMove)
  latest.current = onMove
  return (e: PointerEvent<HTMLElement>) => {
    if (!enabled || e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.focus({ preventScroll: true })
    const at = (ev: { clientX: number; clientY: number }) => {
      const rect = el.getBoundingClientRect()
      const { width, height } = boxSize(el)
      latest.current(clamp(width ? (ev.clientX - rect.left) / width : 0), clamp(height ? (ev.clientY - rect.top) / height : 0))
    }
    at(e)
    trackPointer(e.pointerId, at)
  }
}

/**
 * 取色器：简约态点色板里的一格选上；完整态在画板上拖饱和度和明度、拖色相条换颜色、直接输 HEX 或 RGB。
 * 默认是一个带色块的按钮，点开弹出面板；inline 直接摆在页面上。画板和色相条都能用方向键调（按住 Shift 一次走 10 格）。
 */
export function ColorPicker({
  value: valueProp,
  defaultValue = '',
  onChange,
  mode = 'simple',
  swatches = FEISHU_SWATCHES,
  allowCustom = true,
  inline = false,
  children,
  className,
  style,
  placement = 'bottomLeft',
  disabled = false,
  ...control
}: ColorPickerProps) {
  const [raw, setRaw] = useControlled(valueProp, defaultValue)
  const value = normalizeHex(raw) ?? ''
  // 记着 HSV：颜色到了纯黑、纯白、灰时色相算不出来，拖画板时色相不能跟着丢
  const [draftHsv, setHsv] = useState<HSV>(() => value ? hexToHsv(value) : { h: 0, s: 0, v: 0 })
  const hsv = value && hsvToHex(draftHsv) === value ? draftHsv : value ? hexToHsv(value) : { h: 0, s: 0, v: 0 }
  const [view, setView] = useState<'simple' | 'sketch'>(mode)
  const [lastMode, setLastMode] = useState(mode)
  if (lastMode !== mode) {
    setLastMode(mode)
    setView(mode)
  }

  const emit = (hex: string) => {
    if (disabled || hex === value) return
    setRaw(hex)
    onChange?.(hex)
  }
  const setFromHsv = (next: HSV) => {
    setHsv(next)
    emit(hsvToHex(next))
  }

  // 色板里每格真正的色值：挂上页面后读设计变量
  const rows = useMemo(() => (swatches === false ? [] : swatches), [swatches])
  const [resolved, setResolved] = useState<Map<string, string>>(new Map())
  useLayoutEffect(() => {
    const map = new Map<string, string>()
    for (const c of rows.flat()) {
      const hex = resolveColor(c)
      if (hex) map.set(c, hex)
    }
    setResolved(map)
  }, [rows])

  const popup = usePopup({
    ...control,
    disabled: disabled || inline,
    trigger: 'click',
    placement,
    prefix: 'lark-select__dropdown',
    motion: 'ud-slide-up',
    gap: 4,
    openClass: false,
    unmountOnExit: 'after-exit',
  })
  // 每次打开回到设定的样子
  const [wasOpen, setWasOpen] = useState(popup.open)
  if (popup.open !== wasOpen) {
    setWasOpen(popup.open)
    if (popup.open) setView(mode)
  }

  const pickSwatch = (c: string) => {
    if (disabled) return
    const hex = resolved.get(c) ?? resolveColor(c)
    if (!hex) return
    setHsv(hexToHsv(hex))
    emit(hex)
    if (!inline) popup.setOpen(false)
  }

  const swatchRows = rows.map((row, ri) => (
    <div key={ri} className="lark-color-picker-swatches-row" role="radiogroup">
      {row.map((c) => {
        const hex = resolved.get(c)
        const active = !!hex && hex === value
        const light = hex ? lightness(hex) : 1
        return (
          <div
            key={c}
            className={cx('lark-color-picker-swatches-cell-wrapper', active && 'lark-color-picker-swatches-cell-active')}
            role="radio"
            aria-checked={active}
            aria-label={hex ?? c}
            tabIndex={disabled ? -1 : 0}
            onClick={() => pickSwatch(c)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                pickSwatch(c)
              }
            }}
          >
            <div
              className={cx(
                'lark-color-picker-swatches-row-cell',
                light > 0.92 && 'lark-color-picker-swatches-row-cell-highlight',
                light > 0.6 && 'lark-color-picker-swatches-row-cell-icon-deepen',
              )}
              style={{ background: paintOf(c) }}
            >
              {active && iconNode(<Check />)}
            </div>
          </div>
        )
      })}
    </div>
  ))

  const editable = !disabled && (inline || popup.open) && (view === 'sketch' || !rows.length)
  const drag = {
    saturation: useDrag(editable, (x, y) => setFromHsv({ h: hsv.h, s: x, v: 1 - y })),
    hue: useDrag(editable, (x) => setFromHsv({ ...hsv, h: x * 360 })),
  }
  const arrows = (e: KeyboardEvent, apply: (dx: number, dy: number) => void) => {
    if (disabled) return
    const step = e.shiftKey ? 10 : 1
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key]
    if (!d) return
    e.preventDefault()
    apply(d[0], d[1])
  }

  const [hexText, setHexText] = useState<string | null>(null)
  const rgb = value ? hexToRgb(value) : { r: 0, g: 0, b: 0 }
  const shownHex = hsvToHex(hsv)
  const field = (title: string, input: ReactNode, hex = false) => (
    <div key={title} className={cx('lark-color-picker-input', hex && 'lark-color-picker-input-hex')}>
      <div className="lark-color-picker-input-title">{title}</div>
      <div className="lark-color-picker-input-outer">{input}</div>
    </div>
  )
  const commitHex = (text: string) => {
    const hex = normalizeHex(text)
    setHexText(null)
    if (hex) {
      setHsv(hexToHsv(hex))
      emit(hex)
    }
  }

  const sketch = (
    <>
      <div
        className="lark-color-picker-saturation"
        style={{ background: hueColor(hsv.h) }}
        role="slider"
        aria-label="饱和度和明度"
        aria-valuetext={`饱和度 ${Math.round(hsv.s * 100)}%，明度 ${Math.round(hsv.v * 100)}%`}
        tabIndex={disabled ? -1 : 0}
        onPointerDown={drag.saturation}
        onKeyDown={(e) => arrows(e, (dx, dy) => setFromHsv({ h: hsv.h, s: clamp(hsv.s + dx / 100), v: clamp(hsv.v + dy / 100) }))}
      >
        <div className="lark-color-picker-saturation-white" />
        <div className="lark-color-picker-saturation-black" />
        <div className="lark-color-picker-saturation-border" />
        <div
          className={cx('lark-color-picker-saturation-circle', lightness(shownHex) > 0.85 && 'lark-color-picker-saturation-circle-deepen')}
          style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: shownHex }}
        />
      </div>
      <div className="lark-color-picker-hue">
        <div className={cx('lark-color-picker-hue-display', lightness(shownHex) > 0.92 && 'lark-color-picker-hue-display-highlight')} style={{ background: shownHex }} />
        <div
          className="lark-color-picker-hue-slider"
          style={{ background: HUE_GRADIENT }}
          role="slider"
          aria-label="色相"
          aria-valuemin={0}
          aria-valuemax={360}
          aria-valuenow={Math.round(hsv.h)}
          tabIndex={disabled ? -1 : 0}
          onPointerDown={drag.hue}
          onKeyDown={(e) => arrows(e, (dx, dy) => setFromHsv({ ...hsv, h: clamp(hsv.h + dx + dy, 0, 360) }))}
        >
          <div className="lark-color-picker-hue-pointer" style={{ left: `${(hsv.h / 360) * 100}%` }} />
        </div>
      </div>
      <div className="lark-color-picker-panel">
        {field(
          'HEX',
          <input
            disabled={disabled}
            className="lark-color-picker-input-inner"
            aria-label="HEX"
            value={hexText ?? (value ? value.slice(1).toUpperCase() : '')}
            maxLength={7}
            onChange={(e) => {
              setHexText(e.target.value)
              // 打满六位就当场换上
              if (/^#?[0-9a-f]{6}$/i.test(e.target.value.trim())) {
                const hex = normalizeHex(e.target.value)!
                setHsv(hexToHsv(hex))
                emit(hex)
              }
            }}
            onBlur={(e) => commitHex(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitHex(e.currentTarget.value)
            }}
          />,
          true,
        )}
        {(['r', 'g', 'b'] as const).map((k) =>
          field(
            k.toUpperCase(),
            <input
              disabled={disabled}
              className="lark-color-picker-input-inner"
              aria-label={k.toUpperCase()}
              inputMode="numeric"
              value={value ? rgb[k] : ''}
              onChange={(e) => {
                const n = Number(e.target.value)
                if (e.target.value === '' || !Number.isInteger(n)) return
                const hex = rgbToHex({ ...rgb, [k]: clamp(n, 0, 255) })
                setHsv(hexToHsv(hex))
                emit(hex)
              }}
            />,
          ),
        )}
      </div>
    </>
  )

  const more = (to: 'simple' | 'sketch') => (
    <div
      className="lark-color-picker-more"
      role="button"
      tabIndex={disabled ? -1 : 0}
      onClick={() => setView(to)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          setView(to)
        }
      }}
    >
      <div className="lark-color-picker-more-left">
        {iconNode(to === 'sketch' ? <Palette /> : <ChevronLeft />, undefined, { style: { fontSize: 15, marginLeft: 0 } })}
        <span>{to === 'sketch' ? '自定义颜色' : '推荐颜色'}</span>
      </div>
      {to === 'sketch' && iconNode(<ChevronRight />)}
    </div>
  )

  const showSimple = view === 'simple' && rows.length > 0
  const panel = (
    <div inert={disabled} aria-disabled={disabled || undefined} className={cx('lark-color-picker', !showSimple && 'lark-color-picker-sketch', className)} style={style}>
      {showSimple ? (
        <>
          <div className="lark-color-picker-swatches">{swatchRows}</div>
          {allowCustom && more('sketch')}
        </>
      ) : (
        <>
          {sketch}
          {mode === 'simple' && rows.length > 0 && more('simple')}
        </>
      )}
    </div>
  )

  if (inline) return panel

  const trigger = children ?? (
    <Button
      disabled={disabled}
      icon={
        <span
          style={{
            display: 'inline-block',
            width: 14,
            height: 14,
            borderRadius: 3,
            background: value || 'transparent',
            boxShadow: 'inset 0 0 0 1px var(--lark-line-border-card)',
          }}
        />
      }
    >
      {value ? value.toUpperCase() : '选择颜色'}
    </Button>
  )
  return popup.render(trigger, panel)
}
