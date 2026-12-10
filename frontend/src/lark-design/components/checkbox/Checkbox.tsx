import { createContext, useContext, useMemo, useCallback, useEffect, useRef, type ChangeEvent, type InputHTMLAttributes, type ReactNode } from 'react'
import { useFieldSnapshot, useGroupSelection } from '../form/fieldSubscriptions'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'

type GroupContext = { selection: ReturnType<typeof useGroupSelection>; toggle: (value: string, checked: boolean) => void; disabled?: boolean }
const Group = createContext<GroupContext | null>(null)

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'type' | 'size' | 'value'> {
  checked?: boolean
  defaultChecked?: boolean
  /** 半选：比如表头“全选”只选了一部分时。 */
  indeterminate?: boolean
  error?: boolean
  /** 放在勾选组里时用来区分是哪一项。 */
  value?: string
  onChange?: (checked: boolean, event: ChangeEvent<HTMLInputElement>) => void
  children?: ReactNode
}

export function Checkbox({ checked, defaultChecked = false, indeterminate = false, error, disabled, value, onChange, children, className, style, ...rest }: CheckboxProps) {
  const group = useContext(Group)
  const inGroup = group && value !== undefined
  const [own, setOwn] = useControlled(checked, defaultChecked)
  const isChecked = useFieldSnapshot(group?.selection.subscriptions, value, () => inGroup ? group.selection.checked.has(value) : own)
  const isDisabled = disabled ?? group?.disabled ?? false
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate
  }, [indeterminate])

  return (
    <label className={cx('lark-checkbox__wrapper', className)} style={style}>
      <span className={cx('lark-checkbox', isDisabled && 'lark-checkbox--disabled', error && 'lark-checkbox--error')}>
        <input
          {...rest}
          ref={input}
          type="checkbox"
          role="checkbox"
          aria-checked={indeterminate ? 'mixed' : isChecked}
          className={cx('lark-checkbox__input', isDisabled && 'lark-checkbox__input-disabled')}
          checked={isChecked}
          disabled={isDisabled}
          onChange={(event) => {
            if (inGroup) group.toggle(value, event.target.checked)
            else setOwn(event.target.checked)
            onChange?.(event.target.checked, event)
          }}
        />
        <span className="lark-checkbox__wallpaper">
          {indeterminate ? (
            <svg className="lark-checkbox__indeterminate-svg" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.5 6h7" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          ) : isChecked ? (
            <svg className="lark-checkbox__checked-svg" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M2.4 6.3 4.9 8.7 9.6 3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : null}
        </span>
      </span>
      {children != null && <span className={cx('lark-checkbox__label-content', isDisabled && 'lark-checkbox__label-content-disabled')}>{children}</span>}
    </label>
  )
}

export interface CheckboxGroupProps {
  value?: string[]
  defaultValue?: string[]
  onChange?: (value: string[]) => void
  disabled?: boolean
  className?: string
  children?: ReactNode
}

/** 一组勾选框，选中的项用数组进出。 */
export function CheckboxGroup({ value, defaultValue = [], onChange, disabled, className, children }: CheckboxGroupProps) {
  const [current, setCurrent] = useControlled(value, defaultValue, onChange)
  const selection = useGroupSelection(current)
  const toggle = useCallback((item: string, checked: boolean) => {
    const old = selection.values
    setCurrent(checked ? [...old, item] : old.filter(v => v !== item))
  }, [selection, setCurrent])
  const context = useMemo(() => ({ selection, toggle, disabled }), [selection, toggle, disabled])
  return (
    <div className={cx('lark-checkbox-group', className)}>
      <Group.Provider value={context}>{children}</Group.Provider>
    </div>
  )
}
