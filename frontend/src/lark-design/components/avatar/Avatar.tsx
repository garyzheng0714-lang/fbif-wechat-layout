import { useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'color'> {
  /** 图片地址。不给图片就显示文字或图标。 */
  src?: string
  alt?: string
  /** 边长，单位像素。默认 32。 */
  size?: number
  shape?: 'circle' | 'square'
  /** 没有图片时的底色。 */
  color?: 'neutral' | 'blue' | 'wathet' | 'turquoise' | 'green' | 'lime' | 'yellow' | 'orange' | 'red' | 'carmine' | 'violet' | 'purple' | 'indigo'
  variant?: 'filled' | 'outlined'
  icon?: ReactNode
}

export function Avatar({ src, alt = '', size = 32, shape = 'circle', color = 'blue', variant = 'filled', icon, className, style, children, ...rest }: AvatarProps) {
  const text = useRef<HTMLSpanElement>(null)
  const [scale, setScale] = useState(1)
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined)
  const imgSrc = src && src !== failedSrc ? src : undefined
  // 文字跟着头像大小放大，放不下时再缩到刚好放下（左右各留 4 像素）。
  // 字宽按排版算出来的取（boxSize，不受身上缩放的影响），不读 offsetWidth（有的浏览器报小）。
  // 图片坏了退回文字、拿掉图标时文字是新出来的，也要重算，不然停在 1 倍（2026-12-07 嘉宾墙 112 的头像里首字只有 14 像素）
  const showsText = !imgSrc && icon == null
  useLayoutEffect(() => {
    if (!text.current) return
    const base = size / 32
    const room = size - 8
    const width = boxSize(text.current).width * base
    setScale(width > room ? (base * room) / width : base)
  }, [size, children, showsText])

  return (
    <span
      {...rest}
      className={cx('lark-avatar', `lark-avatar-${variant}`, `lark-avatar-${shape}`, imgSrc ? 'lark-avatar-image' : `lark-avatar-${color}`, className)}
      style={{ width: size, height: size, ...style }}
    >
      {imgSrc ? (
        <img className="lark-avatar__image" src={imgSrc} alt={alt} onError={() => setFailedSrc(imgSrc)} />
      ) : icon != null ? (
        <span className="lark-avatar__icon">{iconNode(icon)}</span>
      ) : (
        <span ref={text} className="lark-avatar__text" style={{ transform: `translate(-50%, -50%) scale(${scale})` }}>
          {children}
        </span>
      )}
    </span>
  )
}
