import { ChevronDown, CircleX } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactElement, type ReactNode, type Ref } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'
import { Overflow } from '../overflow/Overflow'
import { Tag } from '../tag/Tag'

// 树形下拉选择、级联选择的框：和下拉选择（Select）同一套飞书类名（ud__select__selector 那一族），外层多挂自己的组件类名。
// 单选时框里一行选中的字，多选时是一排标签、后面跟着能打字的输入框；有值时鼠标移上去右边的箭头换成清空的叉。
// 当作触发元素交给 usePopup：它往这里挂的 ref、按下事件转到最外层的 div 上。

export interface SelectorItem {
  key: string
  label: ReactNode
  /** 标签上的叉能不能点。 */
  disabled?: boolean
}

export interface SelectorOptions {
  /** 最外层自己的组件类名，比如 lark-treeSelect。 */
  root: string
  size: 'sm' | 'md' | 'lg'
  border: 'normal' | 'noborder' | 'underlined'
  disabled: boolean
  error: boolean
  focused: boolean
  open: boolean
  multiple: boolean
  /** 能在框里打字。 */
  searchable: boolean
  placeholder?: ReactNode
  /** 选中的项：单选给一项。 */
  items: SelectorItem[]
  search: string
  onSearch: (text: string) => void
  inputRef: Ref<HTMLInputElement>
  inputId?: string
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void
  onFocus: () => void
  onBlur: (e: FocusEvent<HTMLInputElement>) => void
  /** 去掉一个标签（多选）。 */
  onRemove: (key: string) => void
  /** 有值时能清空。 */
  allowClear: boolean
  onClear: () => void
  /** 在框里按下鼠标（不含清空的叉、标签）。 */
  onMouseDown: (e: MouseEvent<HTMLDivElement>) => void
  /** 下拉列表的 id（键盘读屏用）。 */
  listId?: string
  activeId?: string
  className?: string
  style?: CSSProperties
  /** usePopup 挂的：最外层的元素和在它上面按下鼠标。 */
  ref?: Ref<HTMLDivElement>
  onPointerDown?: (e: PointerEvent<HTMLDivElement>) => void
}

const stop = (e: MouseEvent) => {
  e.preventDefault()
  e.stopPropagation()
}

/** 多选时输入框跟着打的字变宽：旁边藏着一个一样字号的量字用的 span，量出来再留 2 像素放光标（和下拉选择一样）。 */
function useTypedWidth(enabled: boolean, text: string) {
  const measure = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(6)
  useLayoutEffect(() => {
    if (!enabled || !measure.current) return
    setWidth(Math.ceil(boxSize(measure.current).width) + 2)
  }, [enabled, text])
  return { measure, width }
}

export function SelectorBox(o: SelectorOptions): ReactElement {
  const { measure, width } = useTypedWidth(o.multiple, o.search)
  const [hover, setHover] = useState(false)
  const hasValue = o.items.length > 0
  const showClear = o.allowClear && hasValue && !o.disabled && hover

  const input = (
    <input
      id={o.inputId}
      ref={o.inputRef}
      className={cx('lark-native-input', 'lark-select__selector__search__input', o.searchable && o.focused && 'lark-select__selector__search__input-inputting')}
      type="search"
      role="combobox"
      aria-expanded={o.open}
      aria-controls={o.open ? o.listId : undefined}
      aria-activedescendant={o.open ? o.activeId : undefined}
      readOnly={!o.searchable}
      disabled={o.disabled}
      autoComplete="off"
      value={o.search}
      onChange={(e) => o.onSearch(e.target.value)}
      onKeyDown={(event) => {
        if (!event.nativeEvent.isComposing && event.keyCode !== 229) o.onKeyDown(event)
      }}
      onFocus={o.onFocus}
      onBlur={o.onBlur}
    />
  )

  const content = o.multiple ? (
    <>
      {!hasValue && !o.search && <div className="lark-select__selector__placeholder lark-textOverflow">{o.placeholder}</div>}
      <Overflow
        className="lark-select__selector__search"
        items={o.items}
        itemKey={(item) => item.key}
        renderItem={(item) => (
          <div>
            <Tag
              variant="select"
              className="lark-select__selector__tag"
              closable={!o.disabled && !item.disabled}
              disabled={o.disabled || item.disabled}
              onMouseDown={stop}
              onClose={(e) => {
                e.stopPropagation()
                o.onRemove(item.key)
              }}
            >
              {item.label}
            </Tag>
          </div>
        )}
        suffixClassName="lark-select__selector__search__suffix"
        suffixStyle={{ maxWidth: '100%' }}
        suffix={
          <span className="lark-select__selector__search__input_container" style={{ width }}>
            {input}
            <span ref={measure} className="lark-select__selector__search__measure" aria-hidden="true">
              {o.search || ' '}
            </span>
          </span>
        }
      />
    </>
  ) : (
    <>
      {hasValue && !o.search ? (
        <div className={cx('lark-select__selector__selectItem', 'lark-textOverflow', o.searchable && o.focused && 'lark-select__selector__selectItem-inputting')}>{o.items[0].label}</div>
      ) : (
        !hasValue && !o.search && <div className="lark-select__selector__placeholder lark-textOverflow">{o.placeholder}</div>
      )}
      <div className="lark-select__selector__search">{input}</div>
    </>
  )

  return (
    <div ref={o.ref} className={cx(o.root, 'lark-select', o.focused && 'lark-select--focus', o.className)} style={o.style} onPointerDown={o.onPointerDown}>
      <div
        className={cx(
          'lark-select__selector',
          `lark-select__selector-border-${o.border}`,
          `lark-select__selector-${o.size}`,
          hasValue && 'lark-select__selector-not-empty',
          !o.searchable && 'lark-select__selector-readOnly',
          o.multiple && 'lark-select__selector-multiple',
          o.focused && 'lark-select__selector-focus',
          o.open && 'lark-select__selector-open',
          o.disabled && 'lark-select__selector-disabled',
          o.error && 'lark-select__selector-error',
        )}
        style={o.multiple ? { maxHeight: 188 } : undefined}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        onMouseDown={o.disabled ? undefined : o.onMouseDown}
      >
        <div className="lark-select__selector__content">{content}</div>
        {showClear ? (
          // 飞书的叉默认透明（样式表里 opacity: 0），鼠标移上框时写在元素上显出来
          <div
            className="lark-select__selector__clear"
            style={{ opacity: 1 }}
            role="button"
            aria-label="清空"
            onMouseDown={stop}
            onClick={(e) => {
              e.stopPropagation()
              o.onClear()
            }}
          >
            {iconNode(<CircleX />)}
          </div>
        ) : (
          <div className="lark-select__selector__arrow">{iconNode(<ChevronDown />)}</div>
        )}
      </div>
    </div>
  )
}
