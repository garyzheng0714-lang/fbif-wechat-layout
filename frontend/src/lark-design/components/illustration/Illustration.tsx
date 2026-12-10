import type { CSSProperties, ReactElement, ReactNode } from 'react'
import { cx } from '../../cx'

// 结构照飞书样式表的选择器推（量过的后台页面里没找到实例）：
// div.ud__illustration > div.ud__illustration-image（里面是图）+ div.ud__illustration-title + div.ud__illustration-description + div.ud__illustration-footer（按钮，反着排）。
// 飞书在图那一格放的是自己的插画，不照搬：六个场景是我们自己画的极简线稿，颜色全走设计变量，跟着主题换。
// 图默认 120 见方（推测：飞书没写在样式表里，按页面里空状态插画常见大小定的），imageSize 可改。

export type IllustrationScene = 'empty' | 'noPermission' | 'notFound' | 'error' | 'searchEmpty' | 'success'

export interface IllustrationProps {
  /** 用哪张内置插画，默认 empty（空空的盒子）。 */
  scene?: IllustrationScene
  /** 换成自己的图：给地址就放一张 img，给元素就原样放；给 null 不要图。 */
  image?: string | ReactNode | null
  /** 图的边长，默认 120。 */
  imageSize?: number
  title?: ReactNode
  description?: ReactNode
  /** 放按钮。飞书这一排是反着排的：先写的在右边。 */
  footer?: ReactNode
  className?: string
  style?: CSSProperties
}

// 几种颜色都从设计变量取：浅底、线、主色、各状态色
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

// 每张图底下都有一块浅色的地面椭圆，主体放在上面
const ground = <ellipse cx="60" cy="100" rx="42" ry="7" style={fill(C.ground)} />

const SCENES: Record<IllustrationScene, ReactElement> = {
  // 空：一个打开的盒子
  empty: (
    <>
      {ground}
      <path d="M26 52 60 40l34 12v34L60 98 26 86Z" style={fill(C.paper)} />
      <path d="M26 52 60 64l34-12M60 64v34M26 52v34l34 12 34-12V52L60 40Z" style={stroke(C.line)} />
      <path d="M26 52 16 66l34 12 10-14M94 52l10 14-34 12-10-14" style={{ ...stroke(C.line), fill: C.brandSoft }} />
      <path d="M52 26v6M66 22v8M78 30l-3 5" style={stroke(C.brand)} />
    </>
  ),
  // 没有权限：一把锁
  noPermission: (
    <>
      {ground}
      <path d="M44 52V40a16 16 0 0 1 32 0v12" style={stroke(C.line, 3)} />
      <rect x="34" y="52" width="52" height="40" rx="8" style={{ ...stroke(C.line), fill: C.brandSoft }} />
      <circle cx="60" cy="68" r="5" style={fill(C.brand)} />
      <path d="M60 72v8" style={stroke(C.brand, 3)} />
    </>
  ),
  // 找不到：一张纸上一个问号
  notFound: (
    <>
      {ground}
      <path d="M36 22h34l16 16v56H36Z" style={{ ...stroke(C.line), fill: C.paper }} />
      <path d="M70 22v16h16" style={stroke(C.line)} />
      <path d="M52 56a8 8 0 1 1 11 7.4c-2 .9-3 2.4-3 4.6v2" style={stroke(C.brand, 3)} />
      <circle cx="60" cy="78" r="2" style={fill(C.brand)} />
    </>
  ),
  // 出错：一个带感叹号的三角
  error: (
    <>
      {ground}
      <path d="M60 24 94 86H26Z" style={{ ...stroke(C.line), fill: C.dangerSoft }} />
      <path d="M60 46v20" style={stroke(C.danger, 3.5)} />
      <circle cx="60" cy="75" r="2.5" style={fill(C.danger)} />
    </>
  ),
  // 搜不到：一个放大镜
  searchEmpty: (
    <>
      {ground}
      <circle cx="54" cy="54" r="24" style={{ ...stroke(C.line), fill: C.brandSoft }} />
      <path d="m72 72 18 18" style={stroke(C.line, 5)} />
      <path d="M46 54h16" style={stroke(C.brand, 3)} />
      <path d="M28 30h6M31 27v6M84 36h4M86 34v4" style={stroke(C.soft, 2)} />
    </>
  ),
  // 成功：一个圈里打勾，旁边几点彩屑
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

/** 插画：一张图加上标题、说明、按钮，用在空页面、没权限、找不到、出错、成功这些整页提示上。 */
export function Illustration({ scene = 'empty', image, imageSize = 120, title, description, footer, className, style }: IllustrationProps) {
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
    <div className={cx('lark-illustration', className)} style={style}>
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
