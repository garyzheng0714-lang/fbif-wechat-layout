import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export interface PortalProps {
  children?: ReactNode
  container?: HTMLElement
  inline?: boolean
}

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

export function Portal({ children, container, inline = false }: PortalProps) {
  const holder = useMountPoint(!inline, container, 'lark-portal')
  if (inline) return <div className="lark-portal">{children}</div>
  return holder ? createPortal(children, holder) : null
}
