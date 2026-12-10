import { Check } from 'lucide-react'
import { cloneElement, isValidElement, memo, useMemo, type ReactElement } from 'react'
import { useVirtual, spacerStyle } from '../../useVirtual'
import type { HTMLAttributes, MouseEvent, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

// 飞书的列表只在日历弹出层里量到过外框；列表项、分隔线、说明文字、空状态、滚动区在量过的页面上都没出现过，
// 结构是照飞书样式表的选择器推的（谁是谁的直接子元素、谁在弹性布局里），量到真实实例后照着改。

export interface ListProps extends HTMLAttributes<HTMLDivElement> {
  /** 几列并排（级联选择那种）：外框横着排、各列之间一条竖线。 */
  cascaded?: boolean
}

/** 弹出列表的外框：白底、细边、圆角、投影，里面竖着排。飞书的日历弹出层就装在它里面。 */
export function List({ cascaded, className, ...rest }: ListProps) {
  const cls = cx('lark-list__box', cascaded && 'lark-list__box-cascaded', className)
  return !cascaded && Array.isArray(rest.children) ? <ListWindow {...rest} className={cls} /> : <div {...rest} className={cls} />
}

export interface ListItemProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  /** 这一项的文字。 */
  title: ReactNode
  /** 文字下面一行灰色的补充说明。 */
  description?: ReactNode
  /** 文字前面的图标，顶着第一行放。 */
  icon?: ReactNode
  /** 写了（true 或 false）右边就留出对勾的位置，true 时文字、图标、对勾变蓝。 */
  selected?: boolean
  /** 像鼠标移上去那样的灰底，键盘走到这项时用。 */
  active?: boolean
  /** 变淡、不能点，点了不触发 onClick。 */
  disabled?: boolean
}

/** 列表里的一项：图标、文字、说明，选中时右边一个蓝色对勾。 */
export const ListItem = memo(function ListItem({ title, description, icon, selected, active, disabled, className, onClick, ...rest }: ListItemProps) {
  return (
    <div
      {...rest}
      className={cx(
        'lark-list__item',
        'lark-list__itemLike',
        active && !disabled && 'lark-list__item-active',
        selected && 'lark-list__item-selected',
        disabled && 'lark-list__item-disabled',
        className,
      )}
      onClick={(e: MouseEvent<HTMLDivElement>) => {
        if (!disabled) onClick?.(e)
      }}
    >
      {icon != null && <div className="lark-list__item__title__before">{iconNode(icon)}</div>}
      <div className="lark-list__item__content">
        <div className="lark-list__item__title">{title}</div>
        {description != null && <div className="lark-list__item__description">{description}</div>}
      </div>
      {selected !== undefined && iconNode(<Check />, 'lark-list__item__checkmark')}
    </div>
  )
})

export interface ListDividerProps extends HTMLAttributes<HTMLDivElement> {
  /** 顶满两头，默认两头各缩进 11px。 */
  fluid?: boolean
  /** 上下留 2px 空：两边都留、只留上面、只留下面。默认不留。 */
  margin?: 'both' | 'start' | 'end'
}

/** 列表里分开两组项的一条细线。 */
export function ListDivider({ fluid, margin, className, ...rest }: ListDividerProps) {
  return (
    <div
      {...rest}
      className={cx('lark-list__divider', fluid && 'lark-list__divider--fluid', margin && `lark-list__divider--margin-${margin}`, className)}
    />
  )
}

/** 列表里一组项上面的灰色小标题，和列表项一样的内边距。 */
export function ListCaption({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('lark-list__caption', 'lark-list__itemLike', className)} />
}

/** 列表里没有东西时的那行灰字，和列表项一样的内边距。 */
export function ListEmpty({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('lark-list__empty', 'lark-list__itemLike', className)} />
}

/** 列表里能滚的那一段：固定 240 高，鼠标移上去才出滚动条。 */
export function ListScrollView({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const cls = cx('lark-list__scrollView', className)
  return Array.isArray(rest.children) ? <ListWindow {...rest} className={cls} height={240} /> : <div {...rest} className={cls} />
}

// 只有一项对应一个元素时才能按高度定位；自由嵌套的控件和片段保留原来的组合方式。
function ListWindow({ children, height, ...rest }: HTMLAttributes<HTMLDivElement> & { height?: number }) {
  const rows = useMemo(
    () =>
      Array.isArray(children) && children.length >= 40 &&
      children.every((child) => isValidElement(child) && (child.type === ListItem || child.type === ListDivider || child.type === ListEmpty || child.type === ListCaption))
        ? (children as ReactElement<{ 'data-lark-index'?: number }>[])
        : [],
    [children],
  )
  const win = useVirtual(rows.length, 32, { height, margins: true })
  if (!win.enabled) return <div {...rest}>{children}</div>
  return (
    <div {...rest} ref={win.ref} style={{ overflowAnchor: 'none', ...rest.style }}>
      {win.mapRows(
        (i) => cloneElement(rows[i], { 'data-lark-index': i }),
        (height, i) => (
          <div key={`space:${i}`} aria-hidden="true" style={spacerStyle(height)} />
        ),
      )}
    </div>
  )
}
