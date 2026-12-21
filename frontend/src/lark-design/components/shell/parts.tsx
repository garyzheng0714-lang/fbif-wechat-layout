import { ArrowLeft, ChevronRight } from '../../icons'
import { type ComponentProps, Fragment, type ReactNode, useMemo } from 'react'
import { cx } from '../../cx'
import { Avatar } from '../avatar/Avatar'
import { Breadcrumb } from '../breadcrumb/Breadcrumb'
import { Button } from '../button/Button'
import { Dropdown, type DropdownProps } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import type { PopupPlacement } from '../popup/usePopup'
import { Tabs } from '../tabs/Tabs'
import { Tooltip } from '../tooltip/Tooltip'
import { renderNavRows } from './nav'
import type { ShellAccount, ShellAction, ShellBrand as ShellBrandData, ShellNav, ShellPageProps } from './types'

interface Where {
  cls: string
  menuAt: DropdownProps['placement']
  tipAt: PopupPlacement
}

const withMenu = (button: DropdownProps['children'], menu: ShellAccount['menu'], menuAt: DropdownProps['placement']) =>
  menu ? (
    <Dropdown menu={menu} trigger="click" placement={menuAt}>
      {button}
    </Dropdown>
  ) : (
    button
  )

export function ShellBrand({ cls, brand }: { cls: string; brand: ShellBrandData }) {
  const content = (
    <>
      {brand.logo != null && <span className={`${cls}__logo`}>{brand.logo}</span>}
      {brand.name != null && <span className={`${cls}__name`}>{brand.name}</span>}
    </>
  )
  return brand.href ? (
    <a className={`${cls}__brand`} href={brand.href}>
      {content}
    </a>
  ) : (
    <div className={`${cls}__brand`}>{content}</div>
  )
}

export function useStandardTreeRows(cls: string, rowProps: ShellNav['row'], arrowSuffix = '__arrow') {
  return useMemo(
    () =>
      renderNavRows((node, render) => {
        const { item, level, hasKids, open } = node
        const arrowCls = `${cls}${arrowSuffix}`
        const el = (
          <div {...rowProps(node)} className={cx(`${cls}__item`, `${cls}__item--level-${level}`, node.lit && `${cls}__item--selected`)}>
            {item.icon != null && iconNode(item.icon, `${cls}__item-icon`)}
            <span className={`${cls}__label`}>{item.label}</span>
            {hasKids && iconNode(<ChevronRight />, cx(arrowCls, open && `${arrowCls}--open`))}
          </div>
        )
        if (!hasKids) return <Fragment key={item.key}>{el}</Fragment>
        return (
          <div key={item.key} className={`${cls}__group`} role="none">
            {el}
            {open && (
              <div role="group" className={`${cls}__children`}>
                {node.kids.map(render)}
              </div>
            )}
          </div>
        )
      }),
    [cls, rowProps, arrowSuffix],
  )
}

export function TipButton({ label, tooltip, tipAt, ...rest }: Omit<ComponentProps<'button'>, 'type' | 'aria-label'> & { label?: string; tooltip?: ReactNode; tipAt?: PopupPlacement }) {
  const button = <button {...rest} type="button" aria-label={label} />
  const tip = tooltip ?? label
  return tip ? (
    <Tooltip title={tip} placement={tipAt}>
      {button}
    </Tooltip>
  ) : (
    button
  )
}

export function IconAction({ action, ...where }: Where & { action: Exclude<ShellAction, 'divider'> }) {
  const button = (
    <TipButton className={`${where.cls}__action`} label={action.label} tooltip={action.tooltip} tipAt={where.tipAt} disabled={action.disabled} onClick={action.onClick}>
      {iconNode(action.icon, `${where.cls}__action-icon`)}
      {action.dot && <span className={`${where.cls}__action-dot`} />}
    </TipButton>
  )
  return withMenu(button, action.menu, where.menuAt)
}

export function AccountButton({ account, size, shape, ...where }: Where & { account: ShellAccount; size: number; shape: 'circle' | 'square' }) {
  const name = typeof account.name === 'string' ? account.name : undefined
  const button = (
    <TipButton className={`${where.cls}__account`} label={name} tipAt={where.tipAt}>
      <Avatar size={size} shape={shape} src={account.avatar}>
        {name?.slice(0, 1)}
      </Avatar>
    </TipButton>
  )
  return withMenu(button, account.menu, where.menuAt)
}

export function ShellPageFrame({
  cls,
  defaultSurface = 'card',
  breadcrumb,
  back,
  title,
  description,
  extra,
  tabs,
  activeTab,
  defaultActiveTab,
  onTabChange,
  surface = defaultSurface,
  children,
  className,
  style,
}: ShellPageProps & { cls: string; defaultSurface?: 'card' | 'canvas' }) {
  const hasRow = back != null || title != null || description != null || extra != null
  const hasHead = hasRow || !!tabs?.length
  const altSurface = defaultSurface === 'card' ? 'canvas' : 'card'
  return (
    <div className={cx(`${cls}__page`, surface === altSurface && `${cls}__page--${altSurface}`, className)} style={style}>
      {breadcrumb?.length ? (
        <div className={`${cls}__breadcrumb`}>
          <Breadcrumb items={breadcrumb} />
        </div>
      ) : null}
      {hasHead && (
        <div className={`${cls}__page-head`}>
          {hasRow && (
            <div className={`${cls}__page-head-row`}>
              <div className={`${cls}__page-head-main`}>
                <div className={`${cls}__page-title-row`}>
                  {back && (
                    <Button variant="icon" icon={<ArrowLeft />} aria-label={typeof back.label === 'string' ? back.label : '返回'} onClick={back.onClick} />
                  )}
                  {title != null && <h1 className={`${cls}__page-title`}>{title}</h1>}
                </div>
                {description != null && <div className={`${cls}__page-desc`}>{description}</div>}
              </div>
              {extra != null && <div className={`${cls}__page-extra`}>{extra}</div>}
            </div>
          )}
          {tabs?.length ? <Tabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} /> : null}
        </div>
      )}
      <div className={`${cls}__page-body`}>{children}</div>
    </div>
  )
}

export function CrumbPage({
  cls,
  breadcrumb,
  back,
  title,
  extra,
  tabs,
  activeTab,
  defaultActiveTab,
  onTabChange,
  children,
  className,
  style,
}: ShellPageProps & { cls: string }) {
  const heading = title != null ? <h1 className={`${cls}__page-title`}>{title}</h1> : null
  const trail = breadcrumb?.slice(0, -1) ?? []
  const hasHead = back != null || heading != null || trail.length > 0 || extra != null
  return (
    <div className={cx(`${cls}__page`, className)} style={style}>
      {hasHead && (
        <div className={`${cls}__page-header`}>
          {back && (
            <Button
              variant="icon"
              icon={<ArrowLeft />}
              aria-label={typeof back.label === 'string' ? back.label : '返回'}
              className={`${cls}__page-back`}
              onClick={back.onClick}
            />
          )}
          <div className={`${cls}__page-heading`}>
            {trail.length ? <Breadcrumb items={heading ? [...trail, { title: heading }] : trail} /> : heading}
          </div>
          {extra != null && <div className={`${cls}__page-extra`}>{extra}</div>}
        </div>
      )}
      {tabs?.length ? (
        <div className={`${cls}__page-tabs`}>
          <Tabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} />
        </div>
      ) : null}
      <div className={`${cls}__page-body`}>{children}</div>
    </div>
  )
}

export function SimplePage({
  cls,
  back,
  title,
  extra,
  tabs,
  activeTab,
  defaultActiveTab,
  onTabChange,
  children,
  className,
  style,
}: ShellPageProps & { cls: string }) {
  const hasHeader = back != null || title != null || extra != null
  return (
    <div className={cx(`${cls}__page`, className)} style={style}>
      {hasHeader && (
        <div className={`${cls}__page-header`}>
          {back && (
            <Button
              variant="icon"
              icon={<ArrowLeft />}
              aria-label={typeof back.label === 'string' ? back.label : '返回'}
              className={`${cls}__page-back`}
              onClick={back.onClick}
            />
          )}
          {title != null && <h1 className={`${cls}__page-title`}>{title}</h1>}
          {extra != null && <div className={`${cls}__page-extra`}>{extra}</div>}
        </div>
      )}
      {tabs?.length ? (
        <div className={`${cls}__page-tabs`}>
          <Tabs items={tabs} activeKey={activeTab} defaultActiveKey={defaultActiveTab} onChange={onTabChange} />
        </div>
      ) : null}
      <div className={`${cls}__page-body`}>{children}</div>
    </div>
  )
}
