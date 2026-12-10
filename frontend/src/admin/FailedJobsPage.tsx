import { useCallback, useEffect, useState } from 'react'
import { Button, Popconfirm, Space, Table, Tag, openToast } from 'lark-design'
import { AdminShellPage } from './AdminShellPage'
import { ExternalLink, RotateCcw, RotateCw, X } from 'lucide-react'
import { api } from '../lib/api'
import { EmptyState, PageState, errorText } from './common'

// 失败任务：停在 failed 的发布任务，能不能重试、能不能放弃由服务端判定，这里只照着给按钮。

interface FailedJob {
  id: number
  title?: string
  source_url?: string
  failed_stage?: string
  created_at?: string
  error?: string
  retryable?: boolean
  abandonable?: boolean
}

const STAGE_LABELS: Record<string, string> = {
  created: '建单',
  fetching: '抓原文',
  rendering: '排版',
  mirroring: '搬图',
  enriching: '预填摘要标签',
  assessing: '风险检查',
  assessing_review: '风险检查',
  staging: '存进 FoodTalks',
  publicizing: '公开发布',
  unpublishing: '下线',
  republishing: '重新发布',
}

export function failedStageLabel(stage?: string) {
  const step = (stage && STAGE_LABELS[stage]) || stage || '处理'
  return /[A-Za-z0-9]$/.test(step) ? `${step} 失败` : `${step}失败`
}

const timeFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })

function formatTime(value?: string) {
  const date = new Date(value || '')
  if (Number.isNaN(date.getTime())) return ''
  const parts = Object.fromEntries(timeFormat.formatToParts(date).map(part => [part.type, part.value]))
  return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

const FORBIDDEN = '当前账号没有发布管理权限'

export function FailedJobsPage() {
  const [jobs, setJobs] = useState<FailedJob[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pendingID, setPendingID] = useState(0)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const payload = await api<{ jobs?: FailedJob[] }>('api/publish/failed-jobs', { cache: 'no-store' })
      setJobs(Array.isArray(payload?.jobs) ? payload.jobs : [])
      setError('')
    } catch (e) {
      setError(errorText(e, FORBIDDEN))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const act = async (job: FailedJob, action: 'retry' | 'abandon') => {
    setPendingID(job.id)
    try {
      await api(`api/publish/jobs/${job.id}/${action}`, { method: 'POST', json: action === 'abandon' ? { reason: '在管理后台放弃' } : {} })
      openToast(action === 'retry' ? `#${job.id} 已重新开始处理` : `#${job.id} 已放弃`, { type: 'success' })
    } catch (e) {
      openToast(`#${job.id} ${action === 'retry' ? '重试' : '放弃'}没成功：${errorText(e, FORBIDDEN)}`, { type: 'error' })
    } finally {
      setPendingID(0)
      void load()
    }
  }

  return (
    <AdminShellPage
      extra={
        <Space size={8} align="center">
          {jobs.length > 0 && <Tag color="error">{jobs.length} 篇</Tag>}
          <Button icon={<RotateCw />} loading={loading && jobs.length > 0} onClick={() => void load()}>
            刷新
          </Button>
        </Space>
      }
    >
      <PageState loading={loading && !jobs.length} error={error} onRetry={() => void load()}>
        {jobs.length ? (
          <Table<FailedJob>
            rowKey="id"
            data={jobs}
            columns={[
              { key: 'id', title: '编号', width: 80, render: (_, job) => <span className="admin-muted">#{job.id}</span> },
              // 只给字：表格自己在截断的格子上挂全文提示
              { key: 'title', title: '文章', ellipsis: true, render: (_, job) => job.title || job.source_url || '暂无标题' },
              { key: 'stage', title: '卡在', width: 180, render: (_, job) => <Tag color="error">{failedStageLabel(job.failed_stage)}</Tag> },
              {
                key: 'error',
                title: '原因',
                ellipsis: true,
                // 只给字：表格自己在截断的格子上挂全文提示
                render: (_, job) => job.error || '',
              },
              { key: 'created', title: '进来时间', width: 120, render: (_, job) => <span className="admin-muted">{formatTime(job.created_at)}</span> },
              {
                key: 'actions',
                title: '',
                width: 240,
                align: 'right',
                render: (_, job) => (
                  <span className="admin-row-actions">
                    {job.source_url && (
                      <Button size="sm" icon={<ExternalLink />} href={job.source_url} target="_blank" rel="noopener noreferrer">
                        原文
                      </Button>
                    )}
                    {job.abandonable && (
                      <Popconfirm
                        title={`放弃 #${job.id}？`}
                        description="放弃后这篇不再处理，也不会发布。"
                        okText="放弃"
                        okType="danger"
                        cancelText="留着"
                        onConfirm={() => act(job, 'abandon')}
                      >
                        <Button size="sm" color="danger" icon={<X />} disabled={pendingID !== 0}>
                          放弃
                        </Button>
                      </Popconfirm>
                    )}
                    {job.retryable && (
                      <Button size="sm" variant="filled" color="primary" icon={<RotateCcw />} loading={pendingID === job.id} disabled={pendingID !== 0 && pendingID !== job.id} onClick={() => void act(job, 'retry')}>
                        重试
                      </Button>
                    )}
                  </span>
                ),
              },
            ]}
          />
        ) : (
          <EmptyState description="没有失败的任务" />
        )}
      </PageState>
    </AdminShellPage>
  )
}
