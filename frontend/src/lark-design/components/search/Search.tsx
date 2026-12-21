import { isImeEvent } from '../../useInputWidth'
import { Search as SearchIcon } from '../../icons'
import { cx } from '../../cx'
import { useFieldSize } from '../form/sizeContext'
import { Input, type InputProps } from '../input/Input'

const searchIcon = <SearchIcon />

export interface SearchProps extends Omit<InputProps, 'prefix' | 'allowClear'> {
  shape?: 'square' | 'round'
  onSearch?: (value: string) => void
}

export function Search({ shape = 'square', size: sizeProp, error, onSearch, onChange, onKeyDown, className, ...rest }: SearchProps) {
  const size = useFieldSize(sizeProp)
  return (
    <Input
      {...rest}
      size={size}
      error={error}
      className={cx('lark-search', `lark-search--size-${size}`, `lark-search--shape-${shape}`, error && 'lark-search--error', className)}
      prefix={searchIcon}
      allowClear
      onChange={(value, event) => {
        onChange?.(value, event)
        if (!value) onSearch?.('')
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (!event.defaultPrevented && event.key === 'Enter' && !isImeEvent(event)) onSearch?.(event.currentTarget.value)
      }}
    />
  )
}
