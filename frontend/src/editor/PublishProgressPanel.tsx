import { useEffect, useState } from 'react'
import { Button, Drawer, Icons, Modal, Notice, SpinIcon, Timeline, type TimelineItem } from 'lark-design'
import type { SitePublishController } from './site-publish'
import type { PublishProgress } from './publish-progress'
import type { SiteStrategy } from './site'

const checks = {
  risk: '检查正文风险',
  permission: '核对转载授权',
  duplicates: '查找重复稿件',
  tags: '匹配 FoodTalks 标签',
}

function progressRows(progress: PublishProgress, publishing: boolean, reprint: boolean, strategy: SiteStrategy) {
  const { steps } = progress
  const latest = steps.at(-1)
  const row = (key: string, title: string, started: boolean, finished: boolean): TimelineItem => {
    const active = started && !finished
    return {
      key,
      status: finished ? 'success' : active ? 'default' : 'pending',
      dot: finished ? <Icons.CircleCheck /> : active ? <SpinIcon className="ed-pub-progress-spin" /> : <Icons.Clock />,
      title: <div className="ed-pub-step">
        <span>{title}</span><span className="ed-pub-step-state">{finished ? '已完成' : active ? '进行中' : '等待中'}</span>
      </div>,
    }
  }
  if (!publishing) {
    const keys = (Object.keys(checks) as (keyof typeof checks)[]).filter(key =>
      key !== 'permission' || reprint || strategy === 'repost' || steps.includes(key))
    return [
      row('prepare', '核对稿件信息', true, steps.length > 1),
      ...keys.map(key => row(key, checks[key], steps.includes(key), steps.includes(key + '_done'))),
    ]
  }

  const stages = [
    ['prepare', latest === 'risk' ? '复核正文风险' : latest === 'media' ? '处理图片和正文' : '准备发布稿'],
    ['checks', reprint || strategy === 'repost' ? '复查授权和重复稿件' : '复查重复稿件'],
    ['draft', '保存 FoodTalks 草稿'],
    ['release', '公开文章'],
    ['verify', '核实发布结果'],
  ]
  const current = stages.reduce((index, [key], i) => steps.includes(key) ? i : index, 0)
  return stages.map(([key, title], i) => row(key, title, i <= current, i < current))
}

function ProgressNote({ progress, publishing }: { progress: PublishProgress; publishing: boolean }) {
  const { start, steps } = progress
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  const reading = publishing ? steps.at(-1) === 'risk' : steps.includes('risk') && !steps.includes('risk_done')
  const note = reading && seconds >= 5
    ? 'AI 正在通读全文，长稿可能需要几分钟'
    : publishing ? '收起后会继续发布，请勿刷新页面' : '检查完成后，由你确认发布'
  return <div className="ed-pub-progress-note">
    <span>{note}</span>
    <span className="ed-pub-elapsed">已用 {seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' : ''}{seconds % 60} 秒</span>
  </div>
}

export function PublishProgressPanel({ publish, progress, mobile, strategy }: {
  publish: SitePublishController
  progress: PublishProgress
  mobile: boolean
  strategy: SiteStrategy
}) {
  const { publishing, closePublishConfirm } = publish
  const title = progress.error ? '发布前检查未完成' : publishing ? '正在发布到 FoodTalks' : '发布前检查'
  const body = progress.error ? <Notice type="error" title={progress.error} /> : (
    <div className="ed-pub-progress">
      <ProgressNote progress={progress} publishing={publishing} />
      <Timeline aria-live="polite" aria-label={title} items={progressRows(progress, publishing, publish.isReprintMode, strategy)} />
    </div>
  )
  const footer = progress.error ? (
    <div className="ed-modal-foot">
      <Button onClick={closePublishConfirm}>返回编辑</Button>
      <Button variant="filled" color="primary" onClick={() => void publish.openPublishConfirm()}>重新检查</Button>
    </div>
  ) : null
  if (mobile) {
    return <Drawer open mask placement="bottom" className="ed-m-drawer ed-pub-confirm-drawer" style={{ height: 'auto', maxHeight: '86dvh' }}
      title={title} onClose={closePublishConfirm} footer={footer}>{body}</Drawer>
  }
  return <Modal open width={440} title={title} onClose={closePublishConfirm} footer={footer}>{body}</Modal>
}
