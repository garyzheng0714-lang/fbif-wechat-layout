import { useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { boxSize } from '../../boxSize'
import { cx } from '../../cx'
import { iconNode } from '../icon/icon'

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'color'> {
  src?: string
  alt?: string
  size?: number
  shape?: 'circle' | 'square'
  color?: 'neutral' | 'blue' | 'wathet' | 'turquoise' | 'green' | 'lime' | 'yellow' | 'orange' | 'red' | 'carmine' | 'violet' | 'purple' | 'indigo'
  variant?: 'filled' | 'outlined'
  icon?: ReactNode
}

export function Avatar({ src, alt = '', size = 32, shape = 'circle', color = 'blue', variant = 'filled', icon, className, style, children, ...rest }: AvatarProps) {
  const text = useRef<HTMLSpanElement>(null)
  const [scale, setScale] = useState(1)
  const [failedSrc, setFailedSrc] = useState<string | undefined>(undefined)
  const imgSrc = src && src !== failedSrc ? src : undefined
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
