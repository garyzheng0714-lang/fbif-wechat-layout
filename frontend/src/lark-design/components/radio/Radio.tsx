import { createContext, useContext, useMemo, useId, type ChangeEvent, type InputHTMLAttributes, type ReactNode } from 'react'
import { useFieldSnapshot, useGroupSelection } from '../form/fieldSubscriptions'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'

type GroupContext = { selection: ReturnType<typeof useGroupSelection>; select: (value: string) => void; name: string; disabled?: boolean; type: 'radio' | 'button' }
const Group = createContext<GroupContext | null>(null)

export interface RadioProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'type' | 'size' | 'value'> {
  checked?: boolean
  defaultChecked?: boolean
  error?: boolean
  value?: string
  onChange?: (checked: boolean, event: ChangeEvent<HTMLInputElement>) => void
  children?: ReactNode
}

export function Radio({ checked, defaultChecked = false, error, disabled, value, onChange, children, className, style, ...rest }: RadioProps) {
  const group = useContext(Group)
  const inGroup = group && value !== undefined
  const [own, setOwn] = useControlled(checked, defaultChecked)
  const isChecked = useFieldSnapshot(group?.selection.subscriptions, value, () => inGroup ? group.selection.checked.has(value) : own)
  const isDisabled = disabled ?? group?.disabled ?? false
  const block = inGroup && group.type === 'button' ? 'lark-radio-button' : 'lark-radio'

  return (
    <label className={cx(`${block}__wrapper`, isChecked && `${block}__wrapper--checked`, isDisabled && `${block}__wrapper--disable`, className)} style={style}>
      <span className={cx(block, error && `${block}--error`)}>
        <input
          {...rest}
          type="radio"
          value={value}
          role="radio"
          aria-checked={isChecked}
          className={`${block}__input`}
          name={inGroup ? group.name : rest.name}
          checked={isChecked}
          disabled={isDisabled}
          onChange={(event) => {
            if (inGroup) group.select(value)
            else setOwn(event.target.checked)
            onChange?.(event.target.checked, event)
          }}
        />
        <span className={`${block}__wallpaper`} />
        {isChecked && <span className={`${block}__checked-ink`} />}
      </span>
      {children != null && <span className={cx(`${block}__label-content`, isDisabled && `${block}__label-content-disabled`)}>{children}</span>}
    </label>
  )
}

export interface RadioGroupProps {
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  type?: 'radio' | 'button'
  direction?: 'horizontal' | 'vertical'
  disabled?: boolean
  name?: string
  className?: string
  children?: ReactNode
}

export function RadioGroup({ value, defaultValue, onChange, type = 'radio', direction = 'horizontal', disabled, name, className, children }: RadioGroupProps) {
  const [current, setCurrent] = useControlled<string | undefined>(value, defaultValue, onChange as (next: string | undefined) => void)
  const autoName = useId()
  const values = useMemo(() => current === undefined ? [] : [current], [current])
  const selection = useGroupSelection(values)
  const context = useMemo(() => ({ selection, select: setCurrent, name: name ?? autoName, disabled, type }),
    [selection, setCurrent, name, autoName, disabled, type])
  return (
    <div
      className={cx('lark-radio-group', type === 'button' && 'lark-radio-group-button', 'lark-radio-group--mode-solid', `lark-radio-group--direction-${direction}`, 'lark-radio-group--size-md', className)}
    >
      <Group.Provider value={context}>{children}</Group.Provider>
    </div>
  )
}
