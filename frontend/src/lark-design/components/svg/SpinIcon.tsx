import type { SVGProps } from 'react'
import { cx } from '../../cx'

export function SpinIcon({ className, ...rest }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      className={cx('lark-svg', 'lark-svg-spin-loading', className)}
      viewBox="0 0 80 80"
      width="1em"
      height="1em"
      fill="none"
      aria-hidden="true"
      {...rest}
    >
      <circle cx="40" cy="40" r="35" stroke="currentColor" strokeWidth="8" />
    </svg>
  )
}
