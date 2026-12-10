import { ChevronDown } from 'lucide-react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { Button, type ButtonProps } from '../button/Button'
import { iconNode } from '../icon/icon'

export interface ExpandButtonProps extends Omit<ButtonProps, 'variant' | 'color' | 'size' | 'shape' | 'icon' | 'iconPosition' | 'loading' | 'selected' | 'block' | 'autoWidth' | 'children'> {
  expanded?: boolean
  defaultExpanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
  variant?: 'expandDown' | 'down'
  readonly?: boolean
}

export function ExpandButton({ expanded, defaultExpanded = false, onExpandedChange, variant = 'expandDown', readonly, className, onClick, tooltip, 'aria-label': label, ...rest }: ExpandButtonProps) {
  const [open, setOpen] = useControlled(expanded, defaultExpanded, onExpandedChange)
  const turn = open ? undefined : { transform: 'rotate(-90deg)' }
  const name = label ?? (open ? '收起' : '展开')
  return (
    <Button
      {...rest}
      variant="icon"
      aria-label={name}
      tooltip={tooltip ?? name}
      className={cx('lark-expandButton', `lark-expandButton-${variant}`, readonly && 'lark-expandButton-readonly', className)}
      onClick={(event) => {
        setOpen(!open)
        onClick?.(event)
      }}
    >
      {iconNode(<ChevronDown />, 'lark-expandButton__icon', { style: turn })}
    </Button>
  )
}
