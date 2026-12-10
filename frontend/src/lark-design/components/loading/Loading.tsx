import { LoaderCircle } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export interface LoadingProps {
  /** 正在加载，默认是。 */
  loading?: boolean
  size?: 'sm' | 'md' | 'lg'
  /** 转圈旁边的一行字。 */
  tip?: ReactNode
  /** 字在转圈下面还是右边。 */
  direction?: 'vertical' | 'horizontal'
  /** 包着内容时：加载中内容变淡、点不了，转圈压在正中间；不加载时只是原样套一层。不包内容就是单独一个转圈。 */
  children?: ReactNode
  /** 包着内容时落在最外层，单独转圈时落在转圈上。 */
  className?: string
  style?: CSSProperties
}

/** 加载中。飞书后台的表格、页签内容外面都套着它。 */
export function Loading({ loading = true, size = 'md', tip, direction = 'vertical', children, className, style }: LoadingProps) {
  const alone = children === undefined
  // 转圈这块在真实页面上没量到正在转的样子，结构按飞书样式表推的：外层排版、里面一个转的图标、下面一行字
  const spinner = loading && (
    <div className={cx('lark-loading', `lark-loading-size-${size}`, `lark-loading-direction-${direction}`, alone && className)} style={alone ? style : undefined}>
      <div className="lark-loading__spinner">{iconNode(<LoaderCircle />)}</div>
      {tip != null && <div className="lark-loading__tip">{tip}</div>}
    </div>
  )
  if (alone) return spinner || null
  return (
    <div className={cx('lark-loading-nested-loading', className)} style={style} aria-busy={loading || undefined}>
      {spinner}
      <div className={cx('lark-loading__container', loading && 'lark-loading__container-blur')}>{children}</div>
    </div>
  )
}
