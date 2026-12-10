import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export interface PageSectionProps {
  /** 小节标题，左侧默认带飞书标志性的 3px × 14px 主色蓝竖条。 */
  title: ReactNode
  /** 标题下方简短说明。 */
  description?: ReactNode
  /** 标题行右侧动作区（如「编辑」「添加规则」「保存」）。 */
  extra?: ReactNode
  /** 标题前可选图标（配置在 headerTone 语义顶带卡时替代竖条，参考飞书应用审核规则页）。 */
  icon?: ReactNode
  /** 标题前是否显示主色竖条，默认 true（传入 icon 或非 default 顶带时自动让位）。 */
  accent?: boolean
  /** 容器外观：plain 直接铺开，card 白底细框圆角卡，subtle 浅灰柔底区块。 */
  variant?: 'plain' | 'card' | 'subtle'
  /** 卡片头部语义底色带（参考 28-应用管理-自建应用发版审核规则.png 的绿/橙/蓝顶带卡）。 */
  headerTone?: 'default' | 'success' | 'warning' | 'info'
  /** 编辑高亮态（蓝框突出当前正在编辑的设置卡，参考 .auc__ou-fine-setting-module.focus-module）。 */
  editing?: boolean
  children?: ReactNode
  id?: string
  className?: string
  style?: CSSProperties
}

/** 飞书标准分区与设置卡容器：对照 .auc__common-title 与 .auc__ou-fine-setting-module 量化规格实现。 */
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
}: PageSectionProps) {
  const hasToneBand = variant === 'card' && headerTone !== 'default'
  const showBar = accent && icon == null && !hasToneBand

  return (
    <section
      id={id}
      className={cx(
        'lark-pl-section',
        `lark-pl-section--${variant}`,
        hasToneBand && `lark-pl-section--tone-${headerTone}`,
        editing && 'lark-pl-section--editing',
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
