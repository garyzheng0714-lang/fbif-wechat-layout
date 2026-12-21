import { ArrowUpRight, Check } from '../../icons'
import { useEffect, useId, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useControlled } from '../../useControlled'
import { iconNode } from '../icon/icon'

export interface RadioCardLink {
  label: ReactNode
  href: string
  prefix?: ReactNode
  target?: string
  rel?: string
  ariaLabel?: string
}

export interface RadioCardOption<T extends string = string> {
  value: T
  title: ReactNode
  description?: ReactNode
  descriptionLink?: RadioCardLink
  icon?: ReactNode
  badge?: ReactNode
  disabled?: boolean
}

export interface RadioCardGroupProps<T extends string = string, Multiple extends boolean = boolean> {
  multiple?: Multiple
  value?: T | T[]
  defaultValue?: T | T[]
  onChange?(value: Multiple extends true ? T[] : T): void
  options: RadioCardOption<T>[]
  columns?: 1 | 2 | 3 | 4
  disabled?: boolean
  className?: string
  style?: CSSProperties
}

export function RadioCardGroup<T extends string = string>(props: RadioCardGroupProps<T, false>): ReactElement
export function RadioCardGroup<T extends string = string>(props: RadioCardGroupProps<T, true> & { multiple: true }): ReactElement
export function RadioCardGroup<T extends string = string>(props: RadioCardGroupProps<T>): ReactElement
export function RadioCardGroup<T extends string = string>(props: RadioCardGroupProps<T>) {
  const { options, multiple, value, defaultValue, onChange, columns = 3, disabled = false, className, style } = props
  const groupId = useId()
  const groupRef = useRef<HTMLDivElement | null>(null)
  const radioRefs = useRef<(HTMLButtonElement | null)[]>([])
  const linkRefs = useRef<(HTMLAnchorElement | null)[]>([])
  const pointerDownRef = useRef(false)
  const pointerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [focusedCard, setFocusedCard] = useState<T | null>(null)
  const [current, setCurrent] = useControlled<T | T[] | undefined>(value, defaultValue)
  const isSelected = (v: T) => (multiple ? Array.isArray(current) && current.includes(v) : current === v)

  useEffect(
    () => () => {
      if (pointerTimerRef.current != null) clearTimeout(pointerTimerRef.current)
    },
    [],
  )

  const toggle = (v: T) => {
    if (multiple) {
      const list = Array.isArray(current) ? current : []
      const next = list.includes(v) ? list.filter((x) => x !== v) : [...list, v]
      setCurrent(next)
      onChange?.(next)
    } else {
      setCurrent(v)
      onChange?.(v)
    }
  }

  const tabStop = !disabled
    ? (options.find((opt) => !opt.disabled && isSelected(opt.value)) ?? options.find((opt) => !opt.disabled))
    : undefined
  const tabStopIndex = tabStop ? options.indexOf(tabStop) : -1
  const enabledLinkIndices: number[] = []
  if (!disabled) {
    options.forEach((opt, i) => {
      if (!opt.disabled && opt.descriptionLink) enabledLinkIndices.push(i)
    })
  }
  const focusedOpt = !multiple && !disabled && focusedCard != null ? options.find((opt) => !opt.disabled && opt.value === focusedCard) : undefined
  const activeRadioOpt = focusedOpt ?? tabStop
  const activeRadioIndex = activeRadioOpt ? options.indexOf(activeRadioOpt) : -1
  const activeLinkIndex = enabledLinkIndices.find((i) => i >= activeRadioIndex) ?? enabledLinkIndices[0] ?? -1
  const linkPrecedesRadio = !multiple && activeLinkIndex >= 0 && activeLinkIndex < activeRadioIndex

  const markPointerDown = () => {
    pointerDownRef.current = true
    if (pointerTimerRef.current != null) clearTimeout(pointerTimerRef.current)
    pointerTimerRef.current = setTimeout(() => {
      pointerDownRef.current = false
      pointerTimerRef.current = null
    }, 0)
  }

  const handleRadioFocus = (event: FocusEvent<HTMLButtonElement>, opt: RadioCardOption<T>) => {
    const fromPointer = pointerDownRef.current
    pointerDownRef.current = false
    if (multiple || disabled || opt.disabled) return
    if (
      linkPrecedesRadio &&
      !fromPointer &&
      event.relatedTarget instanceof Node &&
      groupRef.current &&
      !groupRef.current.contains(event.relatedTarget) &&
      (groupRef.current.compareDocumentPosition(event.relatedTarget) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ) {
      linkRefs.current[activeLinkIndex]?.focus()
      return
    }
    setFocusedCard(opt.value)
  }

  const handleCardBlur = (opt: RadioCardOption<T>) => {
    if (!multiple) setFocusedCard((prev) => (prev === opt.value ? null : prev))
  }

  const handleRadioKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (multiple || disabled || event.altKey || event.ctrlKey || event.metaKey) return
    if (linkPrecedesRadio && event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault()
      linkRefs.current[activeLinkIndex]?.focus()
      return
    }
    const dir = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
    if (!dir) return
    event.preventDefault()
    for (let step = 1; step <= options.length; step++) {
      const next = (index + dir * step + options.length) % options.length
      if (options[next].disabled) continue
      if (options[next].value !== current) toggle(options[next].value)
      radioRefs.current[next]?.focus()
      break
    }
  }

  const handleLinkKeyDown = (event: KeyboardEvent<HTMLAnchorElement>, index: number) => {
    if (disabled || options[index]?.disabled || event.altKey || event.ctrlKey || event.metaKey) return
    if (!multiple && event.key === 'Tab' && event.shiftKey && index !== tabStopIndex && tabStopIndex >= 0) {
      event.preventDefault()
      radioRefs.current[tabStopIndex]?.focus()
      return
    }
    if (event.shiftKey) return
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      radioRefs.current[index]?.focus()
      return
    }
    if (multiple || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || enabledLinkIndices.length < 2) return
    event.preventDefault()
    const dir = event.key === 'ArrowRight' ? 1 : -1
    const next = (enabledLinkIndices.indexOf(index) + dir + enabledLinkIndices.length) % enabledLinkIndices.length
    linkRefs.current[enabledLinkIndices[next]]?.focus()
  }

  const renderHead = (opt: RadioCardOption<T>) => (
    <div className="lark-choice-card__top">
      {opt.icon != null && <span className="lark-choice-card__icon">{iconNode(opt.icon)}</span>}
      <span className="lark-choice-card__title">{opt.title}</span>
      {opt.badge != null && <span className="lark-choice-card__badge">{opt.badge}</span>}
      <span
        className={cx('lark-choice-card__indicator', multiple ? 'lark-choice-card__indicator--checkbox' : 'lark-choice-card__indicator--radio')}
        aria-hidden="true"
      >
        <span className="lark-choice-card__check">{multiple ? iconNode(<Check />) : <span className="lark-choice-card__dot" />}</span>
      </span>
    </div>
  )

  return (
    <div
      ref={groupRef}
      className={cx('lark-choice-cards', `lark-choice-cards--cols-${columns}`, multiple && 'lark-choice-cards--multiple', className)}
      style={style}
      role={multiple ? 'group' : 'radiogroup'}
      onPointerDownCapture={markPointerDown}
      onMouseDownCapture={markPointerDown}
    >
      {options.map((opt, i) => {
        const active = isSelected(opt.value)
        const off = disabled || opt.disabled
        const link = opt.descriptionLink
        const radioTabIndex = multiple ? undefined : opt === activeRadioOpt ? 0 : -1
        if (!link) {
          return (
            <button
              key={opt.value}
              ref={(el) => {
                radioRefs.current[i] = el
                linkRefs.current[i] = null
              }}
              type="button"
              role={multiple ? 'checkbox' : 'radio'}
              aria-checked={active}
              disabled={off}
              tabIndex={radioTabIndex}
              onFocus={(event) => handleRadioFocus(event, opt)}
              onBlur={() => handleCardBlur(opt)}
              onKeyDown={(event) => handleRadioKeyDown(event, i)}
              className={cx('lark-choice-card', active && 'lark-choice-card--active', off && 'lark-choice-card--disabled')}
              onClick={() => !off && toggle(opt.value)}
            >
              {renderHead(opt)}
              {opt.description != null && <div className="lark-choice-card__desc">{opt.description}</div>}
            </button>
          )
        }
        const descId = `${groupId}-desc-${i}`
        const rel = link.rel ?? (link.target === '_blank' ? 'noopener noreferrer' : undefined)
        const linkTabIndex = off || multiple ? undefined : !linkPrecedesRadio && i === activeLinkIndex ? 0 : -1
        return (
          <div
            key={opt.value}
            className={cx('lark-choice-card', 'lark-choice-card--linked', active && 'lark-choice-card--active', off && 'lark-choice-card--disabled')}
          >
            <button
              ref={(el) => {
                radioRefs.current[i] = el
              }}
              type="button"
              role={multiple ? 'checkbox' : 'radio'}
              aria-checked={active}
              aria-describedby={descId}
              disabled={off}
              tabIndex={radioTabIndex}
              onFocus={(event) => handleRadioFocus(event, opt)}
              onBlur={() => handleCardBlur(opt)}
              onKeyDown={(event) => handleRadioKeyDown(event, i)}
              className="lark-choice-card__trigger"
              onClick={() => !off && toggle(opt.value)}
            >
              {renderHead(opt)}
              {opt.description != null && <div className="lark-choice-card__desc">{opt.description}</div>}
            </button>
            <div id={descId} className="lark-choice-card__desc lark-choice-card__desc--linked">
              {link.prefix != null && <span className="lark-choice-card__link-prefix">{link.prefix}</span>}
              <a
                ref={(el) => {
                  linkRefs.current[i] = el
                }}
                className="lark-choice-card__link"
                href={off ? undefined : link.href}
                target={link.target}
                rel={rel}
                tabIndex={linkTabIndex}
                aria-label={link.ariaLabel}
                aria-disabled={off || undefined}
                aria-keyshortcuts={!multiple && !off && enabledLinkIndices.length > 1 ? 'ArrowLeft ArrowRight' : undefined}
                onFocus={() => {
                  if (!multiple && !off) setFocusedCard(opt.value)
                }}
                onBlur={() => handleCardBlur(opt)}
                onKeyDown={(event) => handleLinkKeyDown(event, i)}
                onClick={(event) => {
                  if (off) event.preventDefault()
                }}
              >
                {link.label}
                {link.target === '_blank' && iconNode(<ArrowUpRight aria-hidden="true" />, 'lark-choice-card__link-icon')}
              </a>
            </div>
          </div>
        )
      })}
    </div>
  )
}
