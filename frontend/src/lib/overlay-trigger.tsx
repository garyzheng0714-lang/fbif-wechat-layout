import type { ReactElement } from 'react'
import { Trash2 } from 'lucide-react'
import { Button, Popconfirm, Tooltip } from 'lark-design'

// 带提示的弹层按钮：直接放进二次确认、下拉、气泡里当触发元素。
// 弹层在外、提示在里：弹层开着时组件库自己收起提示，不盖住弹层（真用检查 2026-12-10）；
// 提示在顶栏放不下会翻到按钮下面，不收就盖住第一项。tests/tooltip-nesting.test.ts 守着。
export function overlayTrigger(anchor: string, tip: string, button: ReactElement) {
  return (
    <span className={anchor}>
      <Tooltip title={tip}>{button}</Tooltip>
    </span>
  )
}

// 小号删除图标，点了先二次确认
export function ConfirmIconButton({ title, label, anchor = 'admin-tip-anchor', onConfirm }: { title: string; label: string; anchor?: string; onConfirm: () => void | Promise<unknown> }) {
  return (
    <Popconfirm title={title} okType="danger" okText="删除" onConfirm={onConfirm}>
      {overlayTrigger(anchor, '删除', <Button variant="icon" size="sm" icon={<Trash2 />} aria-label={label} />)}
    </Popconfirm>
  )
}
