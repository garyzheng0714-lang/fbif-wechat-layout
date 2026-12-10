import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'

export interface HubGridProps {
  /** 分组小标题（可选，如「日志审计」「预置报表」）。 */
  title?: ReactNode
  /** 标题行右侧扩展动作。 */
  extra?: ReactNode
  /** 桌面列数，默认 2（支持 2 / 3 / 4，窄屏自动降列）。 */
  columns?: 2 | 3 | 4
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

/** 概览门户 / 入口卡片墙：直接铺在灰底或白底画布上，覆盖安全合规、审计中心、报表中心、邀请方式与工作台分组卡。 */
export function HubGrid({ title, extra, columns = 2, children, className, style }: HubGridProps) {
  return (
    <section className={cx('lark-pl-hub', className)} style={style}>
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

export interface HubCardProps {
  title: ReactNode
  description?: ReactNode
  /** 右侧或顶部图标/小插画槽。 */
  visual?: ReactNode
  /** 视觉槽摆放位置：right（安全/审计入口卡，默认）或 top（邀请/认证对比卡）。 */
  visualPlacement?: 'right' | 'top'
  /** 卡片底部状态栏或动作条（自动用细分隔线托底）。 */
  footer?: ReactNode
  /** 外观：default 白底实框卡；dashed 新建虚线入口卡（如「+ 新建报表」）。 */
  variant?: 'default' | 'dashed'
  onClick?: () => void
  className?: string
  style?: CSSProperties
}

/** 门户功能入口卡。 */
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
}: HubCardProps) {
  const clickable = !!onClick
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
  const cls = cx('lark-pl-hub-card', `lark-pl-hub-card--${variant}`, clickable && 'lark-pl-hub-card--clickable', className)
  if (clickable) {
    return (
      <button type="button" className={cls} style={style} onClick={onClick}>
        {body}
      </button>
    )
  }
  return (
    <div className={cls} style={style}>
      {body}
    </div>
  )
}
