import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface PortalProps {
  children?: ReactNode
  /** 挂到哪个元素末尾，默认 body。 */
  container?: HTMLElement
  /** 不挂出去，就在原地渲染（外面包着同样的 div.lark-portal）。 */
  inline?: boolean
}

/**
 * 内部用：enabled 为 true 时在 container（默认 body）末尾放一个 div（带上 className），返回它；卸载或 enabled 变 false 时拿掉。
 * 先把这一层放进页面再渲染里面的内容，里面的组件一挂上就量得到尺寸。弹层（Portal）和贴着元素弹出的那几个组件共用。
 * 挂上页面之后才有（服务端、浏览器第一次渲染都是 null），所以第一次渲染两边一样。
 */
export function useMountPoint(enabled: boolean, container?: HTMLElement, className?: string): HTMLElement | null {
  const [holder, setHolder] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!enabled) return
    const el = document.createElement('div')
    if (className) el.className = className
    ;(container ?? document.body).appendChild(el)
    setHolder(el)
    return () => {
      el.remove()
      setHolder(null)
    }
  }, [enabled, container, className])
  return holder
}

/**
 * 把内容挂到页面最外层：在 body（或 container）末尾放一个飞书的 div.ud__portal，内容渲染在它里面。
 * 弹窗、抽屉这类盖住整页的东西用它。这一层自己没有样式，宽是一整行、高是 0。
 * 挂上页面之后才挂出去：服务端和浏览器第一次渲染都是空的，水合对得上。inline 时原地渲染（服务端也一样，pnpm structure 比骨架走这条）。
 */
export function Portal({ children, container, inline = false }: PortalProps) {
  const holder = useMountPoint(!inline, container, 'lark-portal')
  if (inline) return <div className="lark-portal">{children}</div>
  return holder ? createPortal(children, holder) : null
}
