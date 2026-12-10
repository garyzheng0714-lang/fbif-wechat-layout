import { Check } from 'lucide-react'
import { useId, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../cx'
import { useGlide } from '../../useGlide'
import { useListNav } from '../../useListNav'
import { useMediaQuery } from '../../useMediaQuery'
import { Button } from '../button/Button'
import { iconNode } from '../icon/icon'
import { Steps, type StepProps } from '../steps/Steps'

export interface StepFlowItem extends StepProps {
  key: string
}

export interface StepFlowProps {
  steps: StepFlowItem[]
  /** 当前步骤下标（从 0 起算）。 */
  current: number
  /** 点击步骤条切换或点上/下一步回调。 */
  onChange?: (next: number) => void
  /** 布局方向：vertical（照飞书 .auc__drawer-step-form-container，左步骤轨 + 居中 680px 白纸表单 + 64px 粘性底栏）；horizontal（照飞书新建审批 56px 编号步条顶栏 + 居中白纸或全宽画布）。 */
  direction?: 'vertical' | 'horizontal'
  /** 主内容是否包在居中 680px 白卡里，默认 true。 */
  framed?: boolean
  /** 底部左侧补充说明或辅助按钮。 */
  footerExtra?: ReactNode
  /** 自定义底栏（不传时默认显示「上一步 / 下一步 / 完成」；传 null 隐藏底栏）。 */
  footer?: ReactNode
  prevText?: ReactNode
  nextText?: ReactNode
  finishText?: ReactNode
  onFinish?: () => void
  finishLoading?: boolean
  nextDisabled?: boolean
  children?: ReactNode
  className?: string
  style?: CSSProperties
}

const MOBILE = '(max-width: 767.98px)'

/** 飞书 1:1 分步向导布局（支持竖排权限向导、横排审批搭建器与手机紧凑步条三种形态）。 */
export function StepFlow({
  steps,
  current,
  onChange,
  direction = 'vertical',
  framed = true,
  footerExtra,
  footer,
  prevText = '上一步',
  nextText = '下一步',
  finishText = '完成',
  onFinish,
  finishLoading = false,
  nextDisabled = false,
  children,
  className,
  style,
}: StepFlowProps) {
  const mobile = useMediaQuery(MOBILE)
  const id = useId()
  const nav = useListNav({ items: steps, orientation: 'horizontal' })
  const tabGlide = useGlide({ cls: 'lark-pl-wizard__glide', tag: 'span' })
  const safeCurrent = Math.max(0, Math.min(steps.length - 1, current))
  const isFirst = safeCurrent <= 0
  const isLast = safeCurrent >= steps.length - 1
  const activeStep = steps[safeCurrent]
  const hasTopNav = steps.length > 0 && (mobile || direction === 'horizontal')
  const entry = activeStep?.disabled ? steps.find((step) => !step.disabled)?.key : activeStep?.key
  const showFooter = footer !== null && (steps.length > 0 || footer !== undefined || footerExtra != null)
  const tabProps = (step: StepFlowItem, index: number) => ({
    ref: nav.ref(step.key),
    id: `${id}-tab-${index}`,
    'aria-controls': id,
    tabIndex: step.key === entry ? 0 : -1,
  })

  const renderHorizontalNav = () => (
    <div className="lark-pl-wizard__top" role="tablist" aria-label="向导步骤" onKeyDown={nav.onKeyDown}>
      <div ref={tabGlide.ref} className="lark-pl-wizard__top-track">
        {tabGlide.layer}
        {steps.map((step, idx) => {
          const done = idx < safeCurrent
          const active = idx === safeCurrent
          const clickable = !!onChange && !step.disabled
          return (
            <button
              key={step.key}
              {...tabProps(step, idx)}
              type="button"
              role="tab"
              data-glide={clickable ? (active ? 'selected' : '') : undefined}
              aria-selected={active}
              disabled={!clickable}
              className={cx(
                'lark-pl-wizard__tab',
                active && 'lark-pl-wizard__tab--active',
                done && 'lark-pl-wizard__tab--done',
                step.disabled && 'lark-pl-wizard__tab--disabled',
              )}
              onClick={() => clickable && !active && onChange(idx)}
            >
              <span className="lark-pl-wizard__tab-num" aria-hidden="true">
                {done ? iconNode(<Check />) : idx + 1}
              </span>
              <span className="lark-pl-wizard__tab-title">{step.title}</span>
            </button>
          )
        })}
      </div>
    </div>
  )

  const renderMobileHeader = () => (
    <div className="lark-pl-wizard__mobile-head">
      <div className="lark-pl-wizard__mobile-meta">
        <span className="lark-pl-wizard__mobile-count">
          第 {safeCurrent + 1} / {steps.length} 步
        </span>
        <span className="lark-pl-wizard__mobile-title">{activeStep?.title}</span>
      </div>
      <div className="lark-pl-wizard__mobile-dots" role="tablist" aria-label="向导步骤" onKeyDown={nav.onKeyDown}>
        {steps.map((step, idx) => {
          const done = idx < safeCurrent
          const active = idx === safeCurrent
          const clickable = !!onChange && !step.disabled
          return (
            <button
              key={step.key}
              {...tabProps(step, idx)}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={`第 ${idx + 1} 步：${typeof step.title === 'string' ? step.title : step.key}`}
              disabled={!clickable}
              className={cx(
                'lark-pl-wizard__mobile-bar',
                active && 'lark-pl-wizard__mobile-bar--active',
                done && 'lark-pl-wizard__mobile-bar--done',
              )}
              onClick={() => clickable && !active && onChange(idx)}
            >
              <span className="lark-pl-wizard__mobile-bar-fill" aria-hidden="true" />
            </button>
          )
        })}
      </div>
    </div>
  )

  return (
    <div className={cx('lark-pl-wizard', `lark-pl-wizard--${direction}`, mobile && 'lark-pl-wizard--mobile', className)} style={style}>
      {hasTopNav && (mobile ? renderMobileHeader() : renderHorizontalNav())}

      <div className="lark-pl-wizard__body">
        {!mobile && direction === 'vertical' && (
          <aside className="lark-pl-wizard__rail" aria-label="向导步骤">
            <Steps items={steps} current={safeCurrent} direction="vertical" onChange={onChange} />
          </aside>
        )}
        <div
          className={cx('lark-pl-wizard__content', framed && 'lark-pl-wizard__content--framed')}
          id={hasTopNav ? id : undefined}
          role={hasTopNav ? 'tabpanel' : undefined}
          aria-labelledby={hasTopNav ? `${id}-tab-${safeCurrent}` : undefined}
        >
          {framed ? <div className="lark-pl-wizard__card">{children}</div> : children}
        </div>
        {!mobile && direction === 'vertical' && <div className="lark-pl-wizard__spacer" aria-hidden="true" />}
      </div>

      {showFooter && (
        <footer className="lark-pl-wizard__footer">
          <div className={cx('lark-pl-wizard__footer-inner', framed && 'lark-pl-wizard__footer-inner--framed')}>
            {footer !== undefined ? (
              footer
            ) : (
              <>
                {footerExtra != null && <div className="lark-pl-wizard__footer-left">{footerExtra}</div>}
                <div className="lark-pl-wizard__footer-right">
                  {!isFirst && onChange && (
                    <Button variant="outlined" onClick={() => onChange(safeCurrent - 1)}>
                      {prevText}
                    </Button>
                  )}
                  {!isLast && onChange && (
                    <Button variant="filled" color="primary" disabled={nextDisabled} onClick={() => onChange(safeCurrent + 1)}>
                      {nextText}
                    </Button>
                  )}
                  {activeStep && isLast && (
                    <Button variant="filled" color="primary" loading={finishLoading} disabled={nextDisabled} onClick={onFinish}>
                      {finishText}
                    </Button>
                  )}
                </div>
              </>
            )}
          </div>
        </footer>
      )}
    </div>
  )
}
