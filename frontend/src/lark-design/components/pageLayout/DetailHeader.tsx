import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { Avatar } from '../avatar/Avatar'

export interface DetailHeaderProps {
  /** 主标题（姓名、部门名、应用名、订单号）。 */
  title: ReactNode
  /** 标题紧跟行内小操作（如小复制图标钮）。 */
  titleExtra?: ReactNode
  /** 头像图片地址或自定义视觉节点（如方形应用图标）。 */
  avatar?: string
  /** 头像回退字（没传 avatar 时取首字）。 */
  avatarFallback?: string
  /** 自定义左侧图标节点（优先级高于 avatar）。 */
  icon?: ReactNode
  /** 头像大小，默认 56（人物详情抽屉头推荐 56–64）。 */
  avatarSize?: number
  /** 头像形状，人物用 circle，应用/组织用 square。 */
  avatarShape?: 'circle' | 'square'
  /** 唯一状态标签（规范只放一个状态 Tag，不叠多个胶囊）。 */
  status?: ReactNode
  /** 状态标签位置：sub 放次行首位（飞书人事人物详情）；title 紧跟标题右侧同行（飞书管理后台部门/应用详情）。默认 sub。 */
  statusPlacement?: 'sub' | 'title'
  /** 次行副信息列表，项之间自动用 1px × 12px 细竖线分隔（如岗位、部门、人员类型、入职日期）。 */
  meta?: ReactNode[]
  /** 描述文案（可选，应用详情等场景）。 */
  description?: ReactNode
  /** 右侧动作区。 */
  extra?: ReactNode
  className?: string
  style?: CSSProperties
}

/** 飞书标准对象详情头（人物 / 部门 / 应用 / 订单通用）：遵循范式 B，左侧大头像或图标 + 右侧姓名 + 唯一状态标签 + 细竖线分隔副信息。 */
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
}: DetailHeaderProps) {
  const validMeta = (meta ?? []).filter((m) => m != null && m !== '')
  const fallbackText = avatarFallback ?? (typeof title === 'string' ? title.slice(0, 1) : undefined)
  const hasAvatar = icon != null || avatar != null || fallbackText != null

  return (
    <div className={cx('lark-pl-detail-head', className)} style={style}>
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
  /** 占几列（如长简介传 span: 2 占满整行）。 */
  span?: number
}

export interface PropertyListProps {
  items: PropertyItem[]
  /** 桌面端列数，默认 2（支持 1 / 2 / 3）。 */
  columns?: 1 | 2 | 3
  /** 标签位置：vertical 标签在值上方（订单/行为日志）；horizontal 左灰标签右正文值（飞书人事详情）。 */
  layout?: 'vertical' | 'horizontal'
  /** 外观：plain 直接铺白底；subtle 浅灰柔底圆角块（订单摘要）。 */
  variant?: 'plain' | 'subtle'
  /** horizontal 模式下的固定标签宽，默认 108（照飞书人事实测）。 */
  labelWidth?: number
  className?: string
  style?: CSSProperties
}

/** 对象键值属性表：支持 1/2/3 列与水平/垂直标签排布，长字段可跨满整行。 */
export function PropertyList({
  items,
  columns = 2,
  layout = 'horizontal',
  variant = 'plain',
  labelWidth = 108,
  className,
  style,
}: PropertyListProps) {
  return (
    <dl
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
