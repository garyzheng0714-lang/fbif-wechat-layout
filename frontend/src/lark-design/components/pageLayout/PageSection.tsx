import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { useReducedMotion } from '../../useMediaQuery'
import { iconNode } from '../icon/icon'

export interface PageSectionProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title: ReactNode
  description?: ReactNode
  extra?: ReactNode
  icon?: ReactNode
  accent?: boolean
  variant?: 'plain' | 'card' | 'subtle'
  headerTone?: 'default' | 'success' | 'warning' | 'info'
  editing?: boolean
  children?: ReactNode
  id?: string
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLElement>
}

export function PageSection({
  title,
  description,
  extra,
  icon,
  accent = true,
  variant = 'plain',
  headerTone = 'default',
  editing = false,
  children,
  id,
  className,
  style,
  ref,
  ...rest
}: PageSectionProps) {
  const hasToneBand = variant === 'card' && headerTone !== 'default'
  const showBar = accent && icon == null && !hasToneBand
  const still = useReducedMotion()

  return (
    <section
      ref={ref}
      id={id}
      {...rest}
      className={cx(
        'lark-pl-section',
        `lark-pl-section--${variant}`,
        hasToneBand && `lark-pl-section--tone-${headerTone}`,
        editing && 'lark-pl-section--editing',
        still && 'lark-pl-still',
        className,
      )}
      style={style}
    >
      <div className="lark-pl-section__head">
        <div className="lark-pl-section__head-main">
          {icon != null && <span className="lark-pl-section__icon">{iconNode(icon)}</span>}
          <div className="lark-pl-section__head-text">
            <div className="lark-pl-section__title-row">
              {showBar && <span className="lark-pl-section__bar" aria-hidden="true" />}
              <h2 className="lark-pl-section__title">{title}</h2>
            </div>
            {description != null && <div className="lark-pl-section__desc">{description}</div>}
          </div>
        </div>
        {extra != null && <div className="lark-pl-section__extra">{extra}</div>}
      </div>
      {children != null && <div className="lark-pl-section__body">{children}</div>}
    </section>
  )
}
