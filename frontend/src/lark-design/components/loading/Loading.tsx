import { LoaderCircle } from 'lucide-react'
import type { CSSProperties, HTMLAttributes, ReactNode, Ref } from 'react'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export interface LoadingProps extends HTMLAttributes<HTMLDivElement> {
  loading?: boolean
  size?: 'sm' | 'md' | 'lg'
  tip?: ReactNode
  direction?: 'vertical' | 'horizontal'
  children?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

export function Loading({ loading = true, size = 'md', tip, direction = 'vertical', children, className, style, ref, ...rest }: LoadingProps) {
  const alone = children === undefined
  const spinner = loading && (
    <div
      ref={alone ? ref : undefined}
      {...(alone ? rest : undefined)}
      className={cx('lark-loading', `lark-loading-size-${size}`, `lark-loading-direction-${direction}`, alone && className)}
      style={alone ? style : undefined}
    >
      <div className="lark-loading__spinner">{iconNode(<LoaderCircle />)}</div>
      {tip != null && <div className="lark-loading__tip">{tip}</div>}
    </div>
  )
  if (alone) return spinner || null
  return (
    <div ref={ref} aria-busy={loading || undefined} {...rest} className={cx('lark-loading-nested-loading', className)} style={style}>
      {spinner}
      <div className={cx('lark-loading__container', loading && 'lark-loading__container-blur')}>{children}</div>
    </div>
  )
}
