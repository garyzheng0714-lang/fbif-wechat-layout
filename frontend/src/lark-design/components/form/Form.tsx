import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useCallback,
  useMemo,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type FormHTMLAttributes,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react'
import { fieldSubscriptions, useFieldSnapshot } from './fieldSubscriptions'
import { cx } from '../../cx'
import { Col } from '../col/Col'
import { Row } from '../row/Row'

type Values = Record<string, unknown>
/** 校验一项：有问题返回要显示的出错提示，没问题什么都不返回。 */
type Check = (value: unknown, values: Values) => ReactNode | undefined
type Field = { check: Check; id: string }

interface FormState {
  layout: 'vertical' | 'horizontal' | 'inline'
  labelWidth?: number | string
  store: ReturnType<typeof createFields>
  /** 第几轮：每重置一次加一，控件跟着重新挂，自己记着的状态一起清掉。 */
  round: number
  change: (name: string, value: unknown) => void
  register: (name: string, field: RefObject<Field>) => () => void
}
const FormContext = createContext<FormState | null>(null)

type FieldSnapshot = { value: unknown; error?: ReactNode }
const EMPTY: FieldSnapshot = { value: undefined }

function createFields(initial: Values) {
  let values = initial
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
    values = next
    for (const name of new Set([...snapshots.keys(), ...Object.keys(next)])) update(name)
  }
  reset(initial)
  return {
    subscriptions,
    read: (name: string) => snapshots.get(name) ?? EMPTY,
    values: () => values,
    change(name: string, value: unknown, field?: Field) {
      values = { ...values, [name]: value }
      const next = values
      update(name, field?.check(value, next) ?? undefined)
      return next
    },
    validate(fields: Map<string, RefObject<Field>>) {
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
  /** 竖排（标签在上，默认）、横排（标签在左）、一行排开。 */
  layout?: 'vertical' | 'horizontal' | 'inline'
  /** 里面控件的高度档位，和输入框的尺寸对应。 */
  size?: 'sm' | 'md' | 'lg'
  /** 横排时标签那一列的宽度，不写就跟着字走。 */
  labelWidth?: number | string
  /** 不显示必填的红星（校验照样做）。 */
  hideRequiredMark?: boolean
  initialValues?: Partial<V>
  /** 点提交、每一项都校验通过后调用，拿到全部的值。 */
  onFinish?: (values: V) => void
  /** 任何一项的值变了就调用。 */
  onValuesChange?: (changed: Partial<V>, values: V) => void
}

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === false || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)

/**
 * 表单。里面放 FormItem；表单项写了 name，值和校验就由表单管，控件不用自己接 value 和 onChange。
 * 提交用 type="submit" 的按钮，重置用 type="reset" 的按钮。
 */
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
  // 各项登记的校验，按挂上去的先后排，提交时第一个出错的就是页面上最靠前的
  const fields = useRef(new Map<string, RefObject<Field>>())
  const register = useRef((name: string, field: RefObject<Field>) => {
    fields.current.set(name, field)
    return () => {
      if (fields.current.get(name) === field) fields.current.delete(name)
    }
  }).current

  const change = useCallback((name: string, value: unknown) => {
    const next = store.change(name, value, fields.current.get(name)?.current)
    onValuesChange?.({ [name]: value } as Partial<V>, next as V)
  }, [store, onValuesChange])
  const context = useMemo(() => ({ layout, labelWidth, store, round, change, register }), [layout, labelWidth, store, round, change, register])

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const first = store.validate(fields.current)
    if (first !== undefined) document.getElementById(first)?.focus()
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
      <FormContext.Provider value={context}>{children}</FormContext.Provider>
    </form>
  )
}

export interface FormItemProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  label?: ReactNode
  /** 字段名。写了就由表单管这一项：里面的控件自动接上值和改动，校验出错时自动标红。 */
  name?: string
  /** 必填：标签带红星，空着提交会报错。写成文字就是自己定的出错提示。 */
  required?: boolean | string
  /** 自己的校验规则，有问题返回出错提示。 */
  validate?: Check
  /** 控件下面的灰字说明，出错时换成红字的出错提示。 */
  help?: ReactNode
  /** 再下面一行的灰字补充。 */
  extra?: ReactNode
  /** 控件的值放在哪个属性上，勾选框、开关写 'checked'。 */
  valuePropName?: string
  hidden?: boolean
  /** 一个控件，写了 name 时由表单接上值。 */
  children?: ReactNode
}

/** 控件改动时可能给值也可能给事件（原生输入框），统一取出值。 */
const valueOf = (arg: unknown, prop: string) =>
  arg && typeof arg === 'object' && 'nativeEvent' in arg && 'target' in arg ? (arg.target as unknown as Record<string, unknown>)[prop] : arg

/** 表单的一项：标签、控件、下面的说明或出错提示。本身是栅格的一行，标签和控件各是一列。 */
export function FormItem({ label, name, required, validate, help, extra, valuePropName = 'value', hidden, className, children, ...rest }: FormItemProps) {
  const form = useContext(FormContext)
  const generatedId = useId()
  const child = isValidElement<Record<string, unknown>>(children) ? (children as ReactElement<Record<string, unknown>>) : null
  const id = (child?.props.id as string | undefined) ?? generatedId
  const bound = form != null && name != null

  const field = useRef<Field>({ check: () => undefined, id })
  field.current = {
    id,
    check: (value, values) => {
      if (required && isEmpty(value)) return typeof required === 'string' ? required : `${typeof label === 'string' ? label : '这一项'}不能为空`
      return validate?.(value, values)
    },
  }
  const register = form?.register
  useEffect(() => (register && name != null ? register(name, field) : undefined), [register, name])

  const snapshot = useFieldSnapshot(form?.store.subscriptions, name, () => bound ? form.store.read(name) : EMPTY)
  const { error } = snapshot
  const explain = error ?? help
  // 标签点了要聚焦到控件、提交出错要跳到控件，都靠控件的 id；纯展示的内容不碰
  const linked = child != null && (bound || label != null)
  let control = children
  if (child) {
    const props: Record<string, unknown> = linked ? { id } : {}
    if (bound) {
      // 还没有值时：我们的控件不传值、让它自己从空开始记，重置时靠换 key 重新挂回空的；
      // 原生的输入框不能一会儿受控一会儿不受控，给它空字符串或不勾
      const current = snapshot.value
      props[valuePropName] = current === undefined && typeof child.type === 'string' ? (valuePropName === 'checked' ? false : '') : current
      props.key = form.round
      props.onChange = (...args: unknown[]) => {
        form.change(name, valueOf(args[0], valuePropName))
        ;(child.props.onChange as ((...a: unknown[]) => void) | undefined)?.(...args)
      }
    }
    // 出错时让控件自己也标红；原生标签不认这个属性，不给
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
