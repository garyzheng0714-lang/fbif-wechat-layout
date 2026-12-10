import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { useReducedMotion } from '../../useMediaQuery'

export interface HubGridProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode
  extra?: ReactNode
  columns?: 2 | 3 | 4
  children?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLElement>
}

export function HubGrid({ title, extra, columns = 2, children, className, style, ref, ...rest }: HubGridProps) {
  return (
    <section ref={ref} {...rest} className={cx('lark-pl-hub', className)} style={style}>
      {(title != null || extra != null) && (
        <div className="lark-pl-hub__head">
          {title != null && <h3 className="lark-pl-hub__title">{title}</h3>}
          {extra != null && <div className="lark-pl-hub__extra">{extra}</div>}
        </div>
      )}
      <div className={cx('lark-pl-hub__grid', `lark-pl-hub__grid--cols-${columns}`)}>{children}</div>
    </section>
  )
}

export interface HubCardProps extends Omit<HTMLAttributes<HTMLElement>, 'title' | 'onClick'> {
  title: ReactNode
  description?: ReactNode
  visual?: ReactNode
  visualPlacement?: 'right' | 'top'
  footer?: ReactNode
  variant?: 'default' | 'dashed'
  onClick?: (event: MouseEvent<HTMLElement>) => void
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLElement>
}

export function HubCard({
  title,
  description,
  visual,
  visualPlacement = 'right',
  footer,
  variant = 'default',
  onClick,
  className,
  style,
  ref,
  ...rest
}: HubCardProps) {
  const clickable = !!onClick
  const still = useReducedMotion()
  const body = (
    <>
      <div className={cx('lark-pl-hub-card__body', `lark-pl-hub-card__body--${visualPlacement}`)}>
        {visual != null && visualPlacement === 'top' && <div className="lark-pl-hub-card__visual">{visual}</div>}
        <div className="lark-pl-hub-card__text">
          <div className="lark-pl-hub-card__title">{title}</div>
          {description != null && <div className="lark-pl-hub-card__desc">{description}</div>}
        </div>
        {visual != null && visualPlacement === 'right' && <div className="lark-pl-hub-card__visual">{visual}</div>}
      </div>
      {footer != null && <div className="lark-pl-hub-card__footer">{footer}</div>}
    </>
  )
  const cls = cx('lark-pl-hub-card', `lark-pl-hub-card--${variant}`, clickable && 'lark-pl-hub-card--clickable', still && 'lark-pl-still', className)
  if (clickable) {
    return (
      <button ref={ref as Ref<HTMLButtonElement>} type="button" {...rest} className={cls} style={style} onClick={onClick}>
        {body}
      </button>
    )
  }
  return (
    <div ref={ref as Ref<HTMLDivElement>} {...rest} className={cls} style={style}>
      {body}
    </div>
  )
}
