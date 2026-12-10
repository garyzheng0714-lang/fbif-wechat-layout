import type { AnchorHTMLAttributes, ButtonHTMLAttributes, MouseEvent, ReactNode } from 'react'
import { iconNode } from '../icon/icon'
import { SpinIcon } from '../svg/SpinIcon'
import { Tooltip } from '../tooltip/Tooltip'

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'color'> {
  variant?: 'filled' | 'outlined' | 'text' | 'text-secondary' | 'link' | 'icon'
  color?: 'default' | 'primary' | 'danger'
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'
  shape?: 'circle' | 'round' | 'square'
  icon?: ReactNode
  iconPosition?: 'start' | 'end'
  loading?: boolean
  selected?: boolean
  block?: boolean
  autoWidth?: boolean
  href?: string
  target?: AnchorHTMLAttributes<HTMLAnchorElement>['target']
  tooltip?: ReactNode | false
}

export function Button({
  variant = 'outlined',
  color = 'default',
  size = 'md',
  shape,
  icon,
  iconPosition = 'start',
  loading = false,
  selected = false,
  block = false,
  autoWidth = false,
  href,
  target,
  tooltip,
  className,
  children,
  type = 'button',
  onClick,
  ...rest
}: ButtonProps) {
  const tone = `lark-button--${variant}-${color}`
  const classes = [
    'lark-button',
    `lark-button--${variant}`,
    tone,
    variant === 'icon' ? `lark-button--icon-size-${size}` : `lark-button--size-${size}`,
    shape && `lark-button--${shape}`,
    loading && 'lark-button--loading',
    loading && `${tone}-loading`,
    selected && 'lark-button--selected',
    selected && `${tone}-selected`,
    rest.disabled && 'lark-button--disabled',
    block && 'lark-button--block',
    autoWidth && 'lark-button--autowidth',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const lead = loading ? <SpinIcon className="lark-button__loading-icon" /> : icon != null ? iconNode(icon) : null
  const inline = (position: 'start' | 'end') => (
    <span className={`lark-button__icon-inline lark-button__icon-inline-${position}`}>{lead}</span>
  )
  const iconOnly = children == null || children === false
  const tip = tooltip ?? (iconOnly && lead != null ? rest['aria-label'] : undefined)
  const content = iconOnly ? (
    lead
  ) : (
    <>
      {lead && (loading || iconPosition === 'start') && inline('start')}
      {children}
      {lead && !loading && iconPosition === 'end' && inline('end')}
    </>
  )
  const shared = { className: classes, 'aria-busy': loading || undefined, onClick: loading || rest.disabled ? (event: MouseEvent) => event.preventDefault() : onClick }

  const { disabled, ...anchor } = rest
  const element =
    href != null ? (
      <a {...({ ...anchor, ...shared } as AnchorHTMLAttributes<HTMLAnchorElement>)} href={disabled || loading ? undefined : href} target={target} {...(disabled ? { disabled: true } : null)}>
        {content}
      </a>
    ) : (
      <button {...rest} {...shared} type={type}>
        {content}
      </button>
    )
  if (tip == null || tip === false || tip === '') return element
  return (
    <Tooltip title={tip} disabled={disabled}>
      {element}
    </Tooltip>
  )
}
