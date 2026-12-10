import { ChevronDown } from 'lucide-react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { Button, type ButtonProps } from '../button/Button'
import { iconNode } from '../icon/icon'

export interface ExpandButtonProps extends Omit<ButtonProps, 'variant' | 'color' | 'size' | 'shape' | 'icon' | 'iconPosition' | 'loading' | 'selected' | 'block' | 'autoWidth' | 'children'> {
  expanded?: boolean
  defaultExpanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
  /** 样子：expandDown 是表格分组标题前那个 10 像素的小箭头，down 是 16 像素的箭头。 */
  variant?: 'expandDown' | 'down'
  /** 悬停、按下都不出底色，用在整行都能点的地方（比如表格分组标题）。 */
  readonly?: boolean
}

/** 收起展开的小按钮：展开时箭头朝下，收起时转成朝右。 */
export function ExpandButton({ expanded, defaultExpanded = false, onExpandedChange, variant = 'expandDown', readonly, className, onClick, ...rest }: ExpandButtonProps) {
  const [open, setOpen] = useControlled(expanded, defaultExpanded, onExpandedChange)
  // 转的角度写在图标上，飞书样式表给它配了 0.2 秒的过渡
  const turn = open ? undefined : { transform: 'rotate(-90deg)' }
  return (
    <Button
      {...rest}
      variant="icon"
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
