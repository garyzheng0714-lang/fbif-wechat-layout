import { isImeEvent } from '../../useInputWidth'
import { Search as SearchIcon } from 'lucide-react'
import { cx } from '../../cx'
import { Input, type InputProps } from '../input/Input'

const searchIcon = <SearchIcon />

export interface SearchProps extends Omit<InputProps, 'prefix' | 'allowClear'> {
  shape?: 'square' | 'round'
  onSearch?: (value: string) => void
}

export function Search({ shape = 'square', size = 'md', error, onSearch, onChange, onKeyDown, className, ...rest }: SearchProps) {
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
