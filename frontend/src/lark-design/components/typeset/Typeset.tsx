import type { HTMLAttributes, Ref } from 'react'
import { cx } from '../../cx'

export interface TypesetProps extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>
}

export function Typeset({ className, ...rest }: TypesetProps) {
  return <div {...rest} className={cx('lark-typeset', className)} />
}
