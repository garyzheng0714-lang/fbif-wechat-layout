import type { CSSProperties, HTMLAttributes, ReactElement, ReactNode, Ref } from 'react'
import { cx } from '../../cx'

export type IllustrationScene = 'empty' | 'noPermission' | 'notFound' | 'error' | 'searchEmpty' | 'success'

export interface IllustrationProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  scene?: IllustrationScene
  image?: string | ReactNode | null
  imageSize?: number
  title?: ReactNode
  description?: ReactNode
  footer?: ReactNode
  className?: string
  style?: CSSProperties
  ref?: Ref<HTMLDivElement>
}

const C = {
  ground: 'var(--lark-N200)',
  paper: 'var(--lark-bg-body)',
  line: 'var(--lark-N400)',
  soft: 'var(--lark-N300)',
  brand: 'var(--lark-primary-pri-500)',
  brandSoft: 'var(--lark-primary-pri-100)',
  danger: 'var(--lark-function-danger-500)',
  dangerSoft: 'var(--lark-function-danger-100)',
  warning: 'var(--lark-function-warning-500)',
  warningSoft: 'var(--lark-function-warning-100)',
  success: 'var(--lark-function-success-500)',
  successSoft: 'var(--lark-function-success-100)',
}
const stroke = (color: string, width = 2.5): CSSProperties => ({ fill: 'none', stroke: color, strokeWidth: width, strokeLinecap: 'round', strokeLinejoin: 'round' })
const fill = (color: string): CSSProperties => ({ fill: color })

const ground = <ellipse cx="60" cy="100" rx="42" ry="7" style={fill(C.ground)} />

const SCENES: Record<IllustrationScene, ReactElement> = {
  empty: (
    <>
      {ground}
      <path d="M26 52 60 40l34 12v34L60 98 26 86Z" style={fill(C.paper)} />
      <path d="M26 52 60 64l34-12M60 64v34M26 52v34l34 12 34-12V52L60 40Z" style={stroke(C.line)} />
      <path d="M26 52 16 66l34 12 10-14M94 52l10 14-34 12-10-14" style={{ ...stroke(C.line), fill: C.brandSoft }} />
      <path d="M52 26v6M66 22v8M78 30l-3 5" style={stroke(C.brand)} />
    </>
  ),
  noPermission: (
    <>
      {ground}
      <path d="M44 52V40a16 16 0 0 1 32 0v12" style={stroke(C.line, 3)} />
      <rect x="34" y="52" width="52" height="40" rx="8" style={{ ...stroke(C.line), fill: C.brandSoft }} />
      <circle cx="60" cy="68" r="5" style={fill(C.brand)} />
      <path d="M60 72v8" style={stroke(C.brand, 3)} />
    </>
  ),
  notFound: (
    <>
      {ground}
      <path d="M36 22h34l16 16v56H36Z" style={{ ...stroke(C.line), fill: C.paper }} />
      <path d="M70 22v16h16" style={stroke(C.line)} />
      <path d="M52 56a8 8 0 1 1 11 7.4c-2 .9-3 2.4-3 4.6v2" style={stroke(C.brand, 3)} />
      <circle cx="60" cy="78" r="2" style={fill(C.brand)} />
    </>
  ),
  error: (
    <>
      {ground}
      <path d="M60 24 94 86H26Z" style={{ ...stroke(C.line), fill: C.dangerSoft }} />
      <path d="M60 46v20" style={stroke(C.danger, 3.5)} />
      <circle cx="60" cy="75" r="2.5" style={fill(C.danger)} />
    </>
  ),
  searchEmpty: (
    <>
      {ground}
      <circle cx="54" cy="54" r="24" style={{ ...stroke(C.line), fill: C.brandSoft }} />
      <path d="m72 72 18 18" style={stroke(C.line, 5)} />
      <path d="M46 54h16" style={stroke(C.brand, 3)} />
      <path d="M28 30h6M31 27v6M84 36h4M86 34v4" style={stroke(C.soft, 2)} />
    </>
  ),
  success: (
    <>
      {ground}
      <circle cx="60" cy="56" r="28" style={{ ...stroke(C.success), fill: C.successSoft }} />
      <path d="m47 56 9 9 18-18" style={stroke(C.success, 4)} />
      <path d="M24 32l4 4M98 28l-4 5M100 62h6M18 62h6" style={stroke(C.brand, 2.5)} />
      <circle cx="90" cy="88" r="2" style={fill(C.warning)} />
      <circle cx="30" cy="86" r="2" style={fill(C.warningSoft)} />
    </>
  ),
}

export function Illustration({
  scene = 'empty',
  image,
  imageSize = 120,
  title,
  description,
  footer,
  className,
  style,
  ref,
  ...rest
}: IllustrationProps) {
  const picture =
    image === undefined ? (
      <svg width={imageSize} height={imageSize} viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        {SCENES[scene]}
      </svg>
    ) : typeof image === 'string' ? (
      <img src={image} alt="" style={{ width: imageSize, height: imageSize, objectFit: 'contain' }} />
    ) : (
      image
    )
  return (
    <div ref={ref} {...rest} className={cx('lark-illustration', className)} style={style}>
      {picture != null && (
        <div className="lark-illustration-image" data-scene={image === undefined ? scene : undefined}>
          {picture}
        </div>
      )}
      {title != null && <div className="lark-illustration-title">{title}</div>}
      {description != null && <div className="lark-illustration-description">{description}</div>}
      {footer != null && <div className="lark-illustration-footer">{footer}</div>}
    </div>
  )
}
