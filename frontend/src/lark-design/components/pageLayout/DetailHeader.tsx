import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { Avatar } from '../avatar/Avatar'

export interface DetailHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title: ReactNode
  titleExtra?: ReactNode
  avatar?: string
  avatarFallback?: string
  icon?: ReactNode
  avatarSize?: number
  avatarShape?: 'circle' | 'square'
  status?: ReactNode
  statusPlacement?: 'sub' | 'title'
  meta?: ReactNode[]
  description?: ReactNode
  extra?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

export function DetailHeader({
  title,
  titleExtra,
  avatar,
  avatarFallback,
  icon,
  avatarSize = 56,
  avatarShape = 'circle',
  status,
  statusPlacement = 'sub',
  meta,
  description,
  extra,
  className,
  style,
  ref,
  ...rest
}: DetailHeaderProps) {
  const validMeta = (meta ?? []).filter((m) => m != null && m !== '')
  const fallbackText = avatarFallback ?? (typeof title === 'string' ? title.slice(0, 1) : undefined)
  const hasAvatar = icon != null || avatar != null || fallbackText != null

  return (
    <div ref={ref} {...rest} className={cx('lark-pl-detail-head', className)} style={style}>
      {hasAvatar && (
        <div className="lark-pl-detail-head__avatar">
          {icon != null ? (
            icon
          ) : (
            <Avatar size={avatarSize} shape={avatarShape} src={avatar}>
              {fallbackText}
            </Avatar>
          )}
        </div>
      )}
      <div className="lark-pl-detail-head__main">
        <div className="lark-pl-detail-head__title-row">
          <div className="lark-pl-detail-head__title">{title}</div>
          {status != null && statusPlacement === 'title' && <span className="lark-pl-detail-head__status">{status}</span>}
          {titleExtra != null && <div className="lark-pl-detail-head__title-extra">{titleExtra}</div>}
        </div>
        {((status != null && statusPlacement === 'sub') || validMeta.length > 0) && (
          <div className="lark-pl-detail-head__sub">
            {status != null && statusPlacement === 'sub' && <span className="lark-pl-detail-head__status">{status}</span>}
            {validMeta.map((item, idx) => (
              <span key={idx} className="lark-pl-detail-head__meta-group">
                {((status != null && statusPlacement === 'sub') || idx > 0) && <span className="lark-pl-detail-head__vsep" aria-hidden="true" />}
                <span className="lark-pl-detail-head__meta-item">{item}</span>
              </span>
            ))}
          </div>
        )}
        {description != null && <div className="lark-pl-detail-head__desc">{description}</div>}
      </div>
      {extra != null && <div className="lark-pl-detail-head__extra">{extra}</div>}
    </div>
  )
}

export interface PropertyItem {
  key: string
  label: ReactNode
  value: ReactNode
  span?: number
}

export interface PropertyListProps extends HTMLAttributes<HTMLDListElement> {
  items: PropertyItem[]
  columns?: 1 | 2 | 3
  layout?: 'vertical' | 'horizontal'
  variant?: 'plain' | 'subtle'
  labelWidth?: number
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDListElement>
}

export function PropertyList({
  items,
  columns = 2,
  layout = 'horizontal',
  variant = 'plain',
  labelWidth = 108,
  className,
  style,
  ref,
  ...rest
}: PropertyListProps) {
  return (
    <dl
      ref={ref}
      {...rest}
      className={cx('lark-pl-props', `lark-pl-props--cols-${columns}`, `lark-pl-props--${layout}`, `lark-pl-props--${variant}`, className)}
      style={style}
    >
      {items.map((it) => {
        const span = it.span && it.span > 1 ? Math.min(it.span, columns) : 1
        return (
          <div
            key={it.key}
            className={cx('lark-pl-props__item', span > 1 && `lark-pl-props__item--span-${span}`)}
          >
            <dt className="lark-pl-props__label" style={layout === 'horizontal' ? { width: `${labelWidth}px` } : undefined}>
              {it.label}
            </dt>
            <dd className="lark-pl-props__value">{it.value ?? '-'}</dd>
          </div>
        )
      })}
    </dl>
  )
}
