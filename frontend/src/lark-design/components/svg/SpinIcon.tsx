import type { SVGProps } from 'react'

/** 转圈的加载图标，大小跟随字号，颜色跟随文字色。飞书的 svg 身上都带 ud__svg 这个标记类。 */
export function SpinIcon({ className, ...rest }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      className={['lark-svg', 'lark-svg-spin-loading', className].filter(Boolean).join(' ')}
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
