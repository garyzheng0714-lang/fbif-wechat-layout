import { Check } from 'lucide-react'
import { isValidElement, memo, useMemo, type ReactElement, type Ref } from 'react'
import { VirtualRows } from './VirtualRows'
import type { HTMLAttributes, MouseEvent, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export interface ListProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>
  cascaded?: boolean
}

export function List({ cascaded, className, ...rest }: ListProps) {
  const cls = cx('lark-list__box', cascaded && 'lark-list__box-cascaded', className)
  return !cascaded && Array.isArray(rest.children) ? <ListWindow {...rest} className={cls} /> : <div {...rest} className={cls} />
}

export interface ListItemProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  selected?: boolean
  active?: boolean
  disabled?: boolean
}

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
  fluid?: boolean
  margin?: 'both' | 'start' | 'end'
}

export function ListDivider({ fluid, margin, className, ...rest }: ListDividerProps) {
  return (
    <div
      {...rest}
      className={cx('lark-list__divider', fluid && 'lark-list__divider--fluid', margin && `lark-list__divider--margin-${margin}`, className)}
    />
  )
}

export function ListCaption({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('lark-list__caption', 'lark-list__itemLike', className)} />
}

export function ListEmpty({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('lark-list__empty', 'lark-list__itemLike', className)} />
}

export function ListScrollView({ className, ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  const cls = cx('lark-list__scrollView', className)
  return Array.isArray(rest.children) ? <ListWindow {...rest} className={cls} height={240} /> : <div {...rest} className={cls} />
}

function ListWindow({ children, height, ref, ...rest }: ListProps & { height?: number }) {
  const rows = useMemo(
    () =>
      Array.isArray(children) &&
      children.every((child) => isValidElement(child) && (child.type === ListItem || child.type === ListDivider || child.type === ListEmpty || child.type === ListCaption))
        ? (children as ReactElement<{ 'data-lark-index'?: number }>[])
        : [],
    [children],
  )
  return (
    <VirtualRows {...rest} ref={ref} items={rows} viewport={height} empty={children}>
      {row => row}
    </VirtualRows>
  )
}
