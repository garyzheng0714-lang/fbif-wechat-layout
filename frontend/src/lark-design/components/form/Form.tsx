import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useCallback,
  useMemo,
  useLayoutEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type FormHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react'
import { fieldSubscriptions, useFieldSnapshot } from './fieldSubscriptions'
import { FieldSizeContext, type FieldSize } from './sizeContext'
import { cx } from '../../cx'
import { Col } from '../col/Col'
import { Row } from '../row/Row'

type Values = Record<string, unknown>
type Check = (value: unknown, values: Values) => ReactNode | undefined
type Field = { check: Check; id: string; fallback?: unknown }

interface FormState {
  layout: 'vertical' | 'horizontal' | 'inline'
  size: FieldSize
  labelWidth?: number | string
  store: ReturnType<typeof createFields>
  round: number
  change: (name: string, value: unknown) => void
}
const FormContext = createContext<FormState | null>(null)

type FieldSnapshot = { value: unknown; error?: ReactNode }
const EMPTY: FieldSnapshot = { value: undefined }

function createFields(initial: Values) {
  let values = initial
  const fields = new Map<string, RefObject<Field>>()
  const snapshots = new Map<string, FieldSnapshot>()
  const subscriptions = fieldSubscriptions()
  const update = (name: string, error?: ReactNode) => {
    const old = snapshots.get(name) ?? EMPTY
    const value = values[name]
    if (Object.is(old.value, value) && Object.is(old.error, error)) return
    if (value === undefined && error === undefined) snapshots.delete(name)
    else snapshots.set(name, { value, error })
    subscriptions.notify(name)
  }
  const reset = (next: Values) => {
    values = { ...next }
    for (const [name, field] of fields) {
      if (values[name] === undefined && field.current.fallback !== undefined) values[name] = field.current.fallback
    }
    for (const name of new Set([...snapshots.keys(), ...Object.keys(values)])) update(name)
  }
  reset(initial)
  return {
    register(name: string, field: RefObject<Field>) {
      fields.set(name, field)
      if (values[name] === undefined && field.current.fallback !== undefined) {
        values = { ...values, [name]: field.current.fallback }
        update(name)
      }
      return () => {
        if (fields.get(name) === field) fields.delete(name)
      }
    },
    subscriptions,
    read: (name: string) => snapshots.get(name) ?? EMPTY,
    values: () => values,
    change(name: string, value: unknown) {
      values = { ...values, [name]: value }
      const next = values
      update(name, fields.get(name)?.current.check(value, next) ?? undefined)
      return next
    },
    validate() {
      let first: string | undefined
      const checked = new Map<string, ReactNode>()
      for (const [name, field] of fields) {
        const error = field.current.check(values[name], values)
        if (error != null) {
          checked.set(name, error)
          first ??= field.current.id
        }
      }
      for (const name of new Set([...snapshots.keys(), ...checked.keys()])) update(name, checked.get(name))
      return first
    },
    reset,
  }
}

export interface FormProps<V extends Values = Values> extends Omit<FormHTMLAttributes<HTMLFormElement>, 'onSubmit' | 'onReset'> {
  layout?: 'vertical' | 'horizontal' | 'inline'
  size?: 'sm' | 'md' | 'lg'
  labelWidth?: number | string
  hideRequiredMark?: boolean
  initialValues?: Partial<V>
  onFinish?: (values: V) => void
  onValuesChange?: (changed: Partial<V>, values: V) => void
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === false || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)

export function Form<V extends Values = Values>({
  layout = 'vertical',
  size = 'md',
  labelWidth,
  hideRequiredMark,
  initialValues,
  onFinish,
  onValuesChange,
  className,
  children,
  ...rest
}: FormProps<V>) {
  const [store] = useState(() => createFields(initialValues ?? {}))
  const [round, setRound] = useState(0)

  const change = useCallback((name: string, value: unknown) => {
    const next = store.change(name, value)
    onValuesChange?.({ [name]: value } as Partial<V>, next as V)
  }, [store, onValuesChange])
  const context = useMemo(() => ({ layout, size, labelWidth, store, round, change }), [layout, size, labelWidth, store, round, change])

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const first = store.validate()
    if (first !== undefined) event.currentTarget.ownerDocument.getElementById(first)?.focus()
    else onFinish?.(store.values() as V)
  }

  return (
    <form
      {...rest}
      noValidate
      className={cx('lark-form', `lark-form-${layout}`, `lark-form-${size}`, hideRequiredMark && 'lark-form-hide-required-mark', className)}
      onSubmit={submit}
      onReset={() => {
        store.reset(initialValues ?? {})
        setRound((r) => r + 1)
      }}
    >
      <FieldSizeContext.Provider value={size}>
        <FormContext.Provider value={context}>{children}</FormContext.Provider>
      </FieldSizeContext.Provider>
    </form>
  )
}

export interface FormItemProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  label?: ReactNode
  name?: string
  required?: boolean | string
  validate?: Check
  help?: ReactNode
  error?: ReactNode
  extra?: ReactNode
  valuePropName?: string
  hidden?: boolean
  children?: ReactNode
}

const valueOf = (arg: unknown, prop: string) =>
  arg && typeof arg === 'object' && 'nativeEvent' in arg && 'target' in arg ? (arg.target as unknown as Record<string, unknown>)[prop] : arg

export function FormItem({ label, name, required, validate, help, error: outerError, extra, valuePropName = 'value', hidden, className, children, ...rest }: FormItemProps) {
  const form = useContext(FormContext)
  const generatedId = useId()
  const child = isValidElement<Record<string, unknown>>(children) ? children : null
  const id = (child?.props.id as string | undefined) ?? generatedId
  const bound = form != null && name != null

  const defaultProp = valuePropName === 'checked' ? 'defaultChecked' : valuePropName === 'value' ? 'defaultValue' : undefined
  const fallback = defaultProp && child?.props[defaultProp]
  const field = useRef<Field>({ check: () => undefined, id })
  field.current = {
    id, fallback,
    check: (value, values) => {
      if (required && isEmpty(value)) return typeof required === 'string' ? required : `${typeof label === 'string' ? label : '这一项'}不能为空`
      return validate?.(value, values)
    },
  }
  const register = form?.store.register
  useLayoutEffect(() => (register && name != null ? register(name, field) : undefined), [register, name])

  const snapshot = useFieldSnapshot(form?.store.subscriptions, name, () => bound ? form.store.read(name) : EMPTY)
  const error = outerError ?? snapshot.error
  const explain = error ?? help
  const linked = child != null && (bound || label != null)
  let control = children
  if (child) {
    const props: Record<string, unknown> = linked ? { id } : {}
    if (bound) {
      const current = Object.hasOwn(form.store.values(), name) ? snapshot.value : fallback
      if (defaultProp) props[defaultProp] = undefined
      props[valuePropName] = current === undefined && typeof child.type === 'string' ? (valuePropName === 'checked' ? false : '') : current
      props.key = form.round
      props.onChange = (...args: unknown[]) => {
        form.change(name, valueOf(args[0], valuePropName))
        ;(child.props.onChange as ((...a: unknown[]) => void) | undefined)?.(...args)
      }
    }
    if (error != null && typeof child.type !== 'string') props.error = true
    control = cloneElement(child, props)
  }

  const horizontal = form?.layout === 'horizontal'
  return (
    <Row {...rest} className={cx('lark-form__item', explain != null && 'lark-form__item-with-help', hidden && 'lark-form__item-hidden', className)}>
      {label != null && (
        <Col className="lark-form__item__label" style={horizontal && form.labelWidth != null ? { width: form.labelWidth } : undefined}>
          <label htmlFor={linked ? id : undefined} className={cx(required && 'lark-form__item-required')}>
            {label}
            {required && <span className="lark-form__item__required-mark">*</span>}
          </label>
        </Col>
      )}
      <Col className="lark-form__item__control">
        <div className="lark-form__item__control__input">
          <div className="lark-form__item__control__input__content">{control}</div>
        </div>
        {explain != null && (
          <div className={cx('lark-form__item__control__explain', error != null && 'lark-form__item__control__explain-error')} role={error != null ? 'alert' : undefined}>
            {explain}
          </div>
        )}
        {extra != null && <div className="lark-form__item__control__extra">{extra}</div>}
      </Col>
    </Row>
  )
}
