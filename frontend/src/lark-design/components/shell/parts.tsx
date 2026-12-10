import { cx } from '../../cx'
import { Avatar } from '../avatar/Avatar'
import { Breadcrumb } from '../breadcrumb/Breadcrumb'
import { Dropdown, type DropdownProps } from '../dropdown/Dropdown'
import { iconNode } from '../icon/icon'
import type { PopupPlacement } from '../popup/usePopup'
import { Tooltip } from '../tooltip/Tooltip'
import type { ShellAccount, ShellAction, ShellPageProps } from './Shell'

// 几种布局共用的小块：图标按钮和头像（飞书项目式、站点式、云文档式），面包屑接标题的页面（飞书项目式、老组件库式）。
// 类名前缀 cls 是各布局自己的（比如 lark-shell-docs），样式各写各的。

interface Where {
  /** 类名前缀，按钮是 <cls>__action / <cls>__account。 */
  cls: string
  /** 有菜单时菜单从哪边弹出。 */
  menuAt: DropdownProps['placement']
  /** 没菜单时提示从哪边弹出。 */
  tipAt: PopupPlacement
}

const wrap = (button: DropdownProps['children'], menu: ShellAccount['menu'], tip: string | undefined, { menuAt, tipAt }: Where) =>
  menu ? (
    <Dropdown menu={menu} trigger="click" placement={menuAt}>
      {button}
    </Dropdown>
  ) : tip ? (
    <Tooltip title={tip} placement={tipAt}>
      {button}
    </Tooltip>
  ) : (
    button
  )

/** 图标按钮：带菜单的点开菜单，不带的鼠标移上去提示名字；dot 是右上角的红点。 */
export function IconAction({ action, ...where }: Where & { action: Exclude<ShellAction, 'divider'> }) {
  const button = (
    <button type="button" className={`${where.cls}__action`} aria-label={action.label} onClick={action.onClick}>
      {iconNode(action.icon, `${where.cls}__action-icon`)}
      {action.dot && <span className={`${where.cls}__action-dot`} />}
    </button>
  )
  return wrap(button, action.menu, action.label, where)
}

/** 只有头像的账号按钮：名字是读屏读的和鼠标移上去的提示，没给头像图片时取第一个字。 */
export function AccountButton({ account, size, shape, ...where }: Where & { account: ShellAccount; size: number; shape: 'circle' | 'square' }) {
  const name = typeof account.name === 'string' ? account.name : undefined
  const button = (
    <button type="button" className={`${where.cls}__account`} aria-label={name}>
      <Avatar size={size} shape={shape} src={account.avatar}>
        {name?.slice(0, 1)}
      </Avatar>
    </button>
  )
  return wrap(button, account.menu, name, where)
}

/** 页头一行（面包屑接标题、右边的按钮），下面是正文：面包屑排到当前页，最后一层换成标题。不传 title/extra/breadcrumb 时省略页头。 */
export function CrumbPage({ cls, breadcrumb, title, extra, children, className, style }: ShellPageProps & { cls: string }) {
  const heading = title != null ? <h1 className={`${cls}__page-title`}>{title}</h1> : null
  const trail = breadcrumb?.slice(0, -1) ?? []
  const hasHead = heading != null || trail.length > 0 || extra != null
  return (
    <div className={cx(`${cls}__page`, className)} style={style}>
      {hasHead && (
        <div className={`${cls}__page-header`}>
          <div className={`${cls}__page-heading`}>
            {trail.length ? <Breadcrumb items={heading ? [...trail, { title: heading }] : trail} /> : heading}
          </div>
          {extra != null && <div className={`${cls}__page-extra`}>{extra}</div>}
        </div>
      )}
      <div className={`${cls}__page-body`}>{children}</div>
    </div>
  )
}
