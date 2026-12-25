import { useEffect, useState, type ReactNode } from 'react'
import { Button, Drawer, Icons, Modal, Notice, Popover, SpinIcon, Timeline, type TimelineItem } from 'lark-design'
import type { SitePublishController } from './site-publish'
import type { PublishProgress } from './publish-progress'
import type { SiteStrategy } from './site'

const checks = {
  risk: '检查正文风险',
  permission: '核对转载授权',
  duplicates: '查找重复稿件',
  tags: '匹配 FoodTalks 标签',
}

// 与 api/editorial/risk_prompt.md 和 api/internal/riskcheck 实际行为对齐，行内说明简短、不与顶行复用说明重复；详细范围放进说明弹窗。
const RISK_SCOPE_SUMMARY = '检查数字、名称、错字、新闻用语和合规风险'

function RiskScopeInfo() {
  return (
    <Popover
      trigger="click"
      placement="bottomLeft"
      title="正文风险检查范围"
      content={
        <div className="ed-pub-risk-scope">
          <ul className="ed-pub-risk-scope-list">
            <li>
              <strong>数字与口径</strong>：算术自洽、单位与币种、口径混用及前后数字矛盾
            </li>
            <li>
              <strong>名称与常识</strong>：主体与法规名称错写或不一致、公认常识及未决写成定论
            </li>
            <li>
              <strong>成稿与新闻用语</strong>：错别字、叠字、残句、编辑痕迹，及新华社新闻用语措辞建议（仅提示，不阻断）
            </li>
            <li>
              <strong>合规红线</strong>：违禁功效宣称、绝对化广告用语、无出处贬损与侵权风险（命中阻断发布）
            </li>
          </ul>
          <div className="ed-pub-risk-scope-note">
            仅通读当前标题与正文文字，不联网查证、不看图片内容；会随时间变化的信息仅作待核提示，不替代人工核对。
          </div>
        </div>
      }
    >
      <Button
        variant="icon"
        size="xs"
        tooltip={false}
        icon={<Icons.Info />}
        className="ed-pub-step-info"
        aria-label="查看正文风险检查范围"
      />
    </Popover>
  )
}

function isStepFailed(steps: string[], key: string): boolean {
  return steps.includes(`${key}_failed`) || steps.includes(`${key}_incomplete`)
}

function progressRows(progress: PublishProgress, publishing: boolean, reprint: boolean, strategy: SiteStrategy) {
  const { steps } = progress
  const latest = steps.at(-1)
  const riskFailed = isStepFailed(steps, 'risk')
  const row = (
    key: string,
    title: string,
    started: boolean,
    finished: boolean,
    opts?: { failed?: boolean; extra?: ReactNode; description?: ReactNode },
  ): TimelineItem => {
    const failed = !!opts?.failed
    const done = !failed && finished
    const active = started && !done && !failed
    return {
      key,
      status: failed ? 'warning' : done ? 'success' : active ? 'default' : 'pending',
      dot: failed ? (
        <Icons.AlertCircle />
      ) : done ? (
        <Icons.CircleCheck />
      ) : active ? (
        <SpinIcon className="ed-pub-progress-spin" />
      ) : (
        <Icons.Clock />
      ),
      title: (
        <div className="ed-pub-step">
          <span>{title}</span>
          {opts?.extra}
          <span className={failed ? 'ed-pub-step-state ed-pub-step-state--warn' : 'ed-pub-step-state'}>
            {failed ? '未完成' : done ? '已完成' : active ? '进行中' : '等待中'}
          </span>
        </div>
      ),
      description: opts?.description,
    }
  }
  if (!publishing) {
    const keys = (Object.keys(checks) as (keyof typeof checks)[]).filter(
      key => key !== 'permission' || reprint || strategy === 'repost' || steps.includes(key),
    )
    return [
      row('prepare', '核对稿件信息', true, steps.length > 1),
      ...keys.map(key => {
        const failed = isStepFailed(steps, key)
        const finished = !failed && steps.includes(`${key}_done`)
        const started = steps.includes(key) || finished || failed
        return row(key, checks[key], started, finished, {
          failed,
          extra: key === 'risk' ? <RiskScopeInfo /> : undefined,
          description: key === 'risk' ? <div className="ed-pub-step-desc">{RISK_SCOPE_SUMMARY}</div> : undefined,
        })
      }),
    ]
  }

  const stages: [string, string][] = [
    ['prepare', latest === 'risk' || riskFailed ? '复核正文风险' : latest === 'media' ? '处理图片和正文' : '准备发布稿'],
    ['checks', reprint || strategy === 'repost' ? '复查授权和重复稿件' : '复查重复稿件'],
    ['draft', '保存 FoodTalks 草稿'],
    ['release', '公开文章'],
    ['verify', '核实发布结果'],
  ]
  const current = stages.reduce((index, [key], i) => (steps.includes(key) ? i : index), 0)
  return stages.map(([key, title], i) =>
    row(key, title, i <= current, i < current, {
      failed: key === 'prepare' && riskFailed,
      extra: key === 'prepare' && (latest === 'risk' || riskFailed) ? <RiskScopeInfo /> : undefined,
      description:
        key === 'prepare' && (latest === 'risk' || riskFailed) ? (
          <div className="ed-pub-step-desc">{RISK_SCOPE_SUMMARY}</div>
        ) : undefined,
    }),
  )
}

function ProgressNote({ progress, publishing, reprint }: { progress: PublishProgress; publishing: boolean; reprint: boolean }) {
  const { start, steps } = progress
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  const riskFailed = isStepFailed(steps, 'risk')
  const reading = publishing ? steps.at(-1) === 'risk' : steps.includes('risk') && !steps.includes('risk_done') && !riskFailed
  let note = reprint ? '已审过的稿件，改了标题或正文才重查' : '检查完成后，由你确认发布'
  if (publishing) {
    note = '收起后会继续发布，请勿刷新页面'
  } else if (riskFailed) {
    note = '正文风险没查完，确认页可人工核对或重新检查'
  } else if (reading && seconds >= 60) {
    note = '正文风险还在查，返回编辑后，25 秒内重开可接着等'
  } else if (reading && seconds >= 5) {
    note = '正在查正文风险，返回编辑后，25 秒内重开可接着等'
  }
  return (
    <div className="ed-pub-progress-note">
      <span>{note}</span>
      <span className="ed-pub-elapsed">
        已用 {seconds >= 60 ? Math.floor(seconds / 60) + ' 分 ' : ''}
        {seconds % 60} 秒
      </span>
    </div>
  )
}

export function PublishProgressPanel({
  publish,
  progress,
  mobile,
  strategy,
}: {
  publish: SitePublishController
  progress: PublishProgress
  mobile: boolean
  strategy: SiteStrategy
}) {
  const { publishing, closePublishConfirm } = publish
  const title = progress.error ? '发布前检查未完成' : publishing ? '正在发布到 FoodTalks' : '发布前检查'
  const btnSize = mobile ? 'lg' : 'md'
  const body = progress.error ? (
    <Notice type="error" title={progress.error} />
  ) : (
    <div className="ed-pub-progress">
      <ProgressNote progress={progress} publishing={publishing} reprint={publish.isReprintMode} />
      <Timeline aria-live="polite" aria-label={title} items={progressRows(progress, publishing, publish.isReprintMode, strategy)} />
    </div>
  )
  const footer = progress.error ? (
    <div className="ed-modal-foot">
      <Button size={btnSize} variant="outlined" onClick={closePublishConfirm}>
        返回编辑
      </Button>
      <Button size={btnSize} variant="filled" color="primary" onClick={() => void publish.openPublishConfirm(true)}>
        重新检查
      </Button>
    </div>
  ) : !publishing ? (
    <div className="ed-modal-foot">
      <Button size={btnSize} variant="outlined" onClick={closePublishConfirm}>
        返回编辑
      </Button>
    </div>
  ) : null
  if (mobile) {
    return (
      <Drawer
        open
        mask
        placement="bottom"
        className="ed-m-drawer ed-pub-confirm-drawer"
        style={{ height: 'auto', maxHeight: '86dvh' }}
        title={title}
        onClose={closePublishConfirm}
        footer={footer}
      >
        {body}
      </Drawer>
    )
  }
  return (
    <Modal open width={440} className="ed-pub-progress-modal" title={title} onClose={closePublishConfirm} footer={footer}>
      {body}
    </Modal>
  )
}
