import { Search as SearchIcon } from 'lucide-react'
import { cx } from '../../cx'
import { Input, type InputProps } from '../input/Input'

const searchIcon = <SearchIcon />

export interface SearchProps extends Omit<InputProps, 'prefix' | 'allowClear'> {
  /** 方角（默认）或两头圆的胶囊形。 */
  shape?: 'square' | 'round'
  /** 按回车时、框被清空时调用，拿到框里的字。 */
  onSearch?: (value: string) => void
}

/**
 * 搜索框。飞书的搜索框就是输入框外层多了搜索框的类名，前面固定一个放大镜、带清空按钮，里面结构和输入框一模一样，
 * 所以直接用 Input 长出来，不另做一份。
 */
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
        // 清空了（点叉或者删光）就当搜一次空的，列表回到全部
        if (!value) onSearch?.('')
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        // 中文输入法选字时按的回车不算
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) onSearch?.(event.currentTarget.value)
      }}
    />
  )
}
