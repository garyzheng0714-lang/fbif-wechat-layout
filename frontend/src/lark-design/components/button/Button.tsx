import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react'
import { iconNode } from '../icon/icon'
import { SpinIcon } from '../svg/SpinIcon'

export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'color'> {
  /** 样子：实心、描边、文字、次级文字、链接、纯图标。默认描边。 */
  variant?: 'filled' | 'outlined' | 'text' | 'text-secondary' | 'link' | 'icon'
  /** 颜色：默认、主色、危险。 */
  color?: 'default' | 'primary' | 'danger'
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'
  /** 外形：圆形、胶囊、正方形。不写是普通圆角矩形。 */
  shape?: 'circle' | 'round' | 'square'
  /**
   * 图标。有文字时按 iconPosition 排在文字前或后，带飞书的图标间距；没文字时就是纯图标按钮。
   * 想让图标贴着文字、间距自己定，就不用它，用 iconNode 把图标直接写进 children。
   */
  icon?: ReactNode
  iconPosition?: 'start' | 'end'
  loading?: boolean
  /** 选中态，只有文字、次级文字、链接、纯图标有。 */
  selected?: boolean
  /** 撑满父容器宽度。 */
  block?: boolean
  /** 去掉最小宽度，宽度跟着内容走。 */
  autoWidth?: boolean
  /** 给了地址就是一个链接（a 标签），样子不变。 */
  href?: string
  target?: AnchorHTMLAttributes<HTMLAnchorElement>['target']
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
    // 飞书选中、禁用时还另挂一个不带颜色的类（样式表里没有它的规则，只是标记）
    selected && 'lark-button--selected',
    selected && `${tone}-selected`,
    rest.disabled && 'lark-button--disabled',
    block && 'lark-button--block',
    autoWidth && 'lark-button--autowidth',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  // 加载中时转圈顶替图标
  const lead = loading ? <SpinIcon className="lark-button__loading-icon" /> : icon != null ? iconNode(icon) : null
  const inline = (position: 'start' | 'end') => (
    <span className={`lark-button__icon-inline lark-button__icon-inline-${position}`}>{lead}</span>
  )
  // 飞书的结构：有文字时图标套一层 icon-inline 管间距；没文字时图标直接放在按钮里。文字直接放在按钮里，不另套一层。
  const content =
    children == null || children === false ? (
      lead
    ) : (
      <>
        {lead && (loading || iconPosition === 'start') && inline('start')}
        {children}
        {lead && !loading && iconPosition === 'end' && inline('end')}
      </>
    )
  const shared = { className: classes, 'aria-busy': loading || undefined, onClick: loading ? undefined : onClick }

  if (href != null) {
    // 链接按钮禁用时去掉地址点不走，禁用的样子靠 disabled 属性（飞书的禁用样式都是按这个属性写的）
    const { disabled, ...anchor } = rest
    return (
      <a {...({ ...anchor, ...shared } as AnchorHTMLAttributes<HTMLAnchorElement>)} href={disabled ? undefined : href} target={target} {...(disabled ? { disabled: true } : null)}>
        {content}
      </a>
    )
  }
  return (
    <button {...rest} {...shared} type={type}>
      {content}
    </button>
  )
}
